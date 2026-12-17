import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { isAbsolute } from 'node:path'
import { stat } from 'node:fs/promises'
import { optionalText, textList, type AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
export { adapterFeature, optionalText, textList, type AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { applyMaaAccountSettings, maaAccountFields } from './maa/account-settings.ts'
import type { Adapter, Script } from '@auto-mas/plugin-sdk/server/execution'
import type { RunTarget } from '@auto-mas/plugin-sdk/server/run-lifecycle'
import type { Field, FormSection, Input } from '@auto-mas/plugin-sdk/server/ui'
import { clockFromDayReset, dayResetField, type GameDay } from '@auto-mas/plugin-sdk/server/game-clock'
import type { MaaRunInput } from './maa/project.ts'
import { activeMaaTaskQueue, maaTaskQueueField, readMaaTaskQueue, staleWeekdayWarning } from './maa/task-queue.ts'
import { maaFromLegacy, maaPlanFromLegacy, maaPolicyFields, maaRunDefaults, readMaaPolicy, savedMaaPolicy } from './maa/policy.ts'
import { prepareMaaUpdate, updateBeforeRun, maaUpdateFields } from './maa/auto-update.ts'
import { MaaRunReport, parseMaaTaskLog } from './maa/run-report.ts'
import { maaOptionSources } from './maa/form-options.ts'
import { passwordInputs, sealOptions, sealQueue } from './maa/secrets.ts'

const projectSection = '项目与任务'
const limitSection = '任务时限'
const updateSection = '自动更新'
const advancedSection = '高级设置'
const accountOptionsSection = '项目选项覆盖'
const inSection = (section: string, fields: Field[]): Field[] => fields.map(field => ({ ...field, section }))
const methodField = (field: Field) => /^(adb|win32)/u.test(field.key)

export const maaFields: Field[] = [
  ...inSection(projectSection, [
    { key: 'projectPath', label: '项目目录', kind: 'hostpath', directory: true, required: true, hint: '包含 interface.json 的 ProjectInterface V2 项目。' },
    { key: 'controller', label: '控制器', kind: 'select', source: 'maafw.controllers', sourceBy: 'projectPath', hint: '留空时使用项目中首个可用控制器。' },
    { key: 'resource', label: '资源', kind: 'select', source: 'maafw.resources', sourceBy: 'projectPath', sourceInputs: ['controller'], hint: '留空时使用控制器的首个可用资源。' },
    { key: 'preset', plannable: true, label: '项目预设', kind: 'select', source: 'maafw.presets', sourceBy: 'projectPath', sourceInputs: ['controller', 'resource'], hint: '使用上游预设的任务顺序和任务选项。下方可自选任务队列。' },
    { key: 'tasks', plannable: true, label: '任务队列', kind: 'multiselect', source: 'maafw.tasks', sourceBy: 'projectPath', sourceInputs: ['controller', 'resource'], hint: '留空时执行所选预设的任务，或项目默认勾选的任务。' },
    maaTaskQueueField('maafw'),
    { key: 'projectOptions', plannable: true, label: 'ProjectInterface 选项', kind: 'json-object', source: 'maafw.options', sourceBy: 'projectPath', sourceInputs: ['controller', 'resource'] },
  ]),
  ...inSection(limitSection, [dayResetField(), ...maaPolicyFields('maafw').filter(field => !methodField(field))]),
  ...inSection(advancedSection, [
    { key: 'agentPython', label: 'Agent Python（可选）', kind: 'hostpath', hint: '留空使用默认 Python，或选择项目管理中准备的独立环境解释器。' },
    { key: 'agentNodeRoot', label: 'Node Agent 环境（可选）', kind: 'hostpath', directory: true, hint: '选择项目管理返回的环境目录。更新项目代码或 npm 锁文件后需重新准备。' },
    { key: 'nativePython', label: '原生运行器 Python（可选）', kind: 'hostpath', hint: '需装有与项目库同版本的 maafw 绑定。与下一项都留空时使用随包 Node SDK。' },
    { key: 'nativeLibraries', label: '项目原生库目录（可选）', kind: 'hostpath', directory: true, hint: '与上面的解释器一并设置。可在项目管理检查绑定与原生库版本。' },
  ]),
  ...inSection(advancedSection, maaPolicyFields('maafw').filter(methodField)),
  ...inSection(updateSection, maaUpdateFields()),
]

export const maaScriptSections: FormSection[] = [
  { title: projectSection, description: '要运行的项目、控制器、资源、任务和项目选项。' },
  { title: limitSection, description: '换日时间、单任务超时，以及按天、周、月只跑一次的任务。', collapsed: true },
  { title: advancedSection, description: 'Agent 运行环境、原生运行器以及截图和输入方式，通常无需修改。', collapsed: true },
  { title: updateSection, description: '运行前更新项目管理插件托管的项目副本。', collapsed: true },
]

/** Account overrides: selections stay in「专项配置」, project options get their own section. */
export function maaAccountFieldsWithSections(id: string): Field[] {
  return maaAccountFields(id).map(field => field.key === 'projectOptions' ? { ...field, section: accountOptionsSection } : field)
}
export const maaAccountSections: FormSection[] = [
  { title: accountOptionsSection, description: '只覆盖本账号填写的 ProjectInterface 选项。', collapsed: true },
]

export function maaFieldsFor(adapter: string) {
  return maaFields.map(field => field.key === 'taskQueue' ? { ...maaTaskQueueField(adapter), section: field.section }
    : field.source ? { ...field, source: field.source.replace(/^maafw\./u, `${adapter}.`) } : field)
}

export async function prepareMaa(input: Input, files?: PluginFiles) {
  const projectPath = optionalText(input.projectPath)
  const controller = optionalText(input.controller) || undefined
  const resource = optionalText(input.resource) || undefined
  const preset = optionalText(input.preset) || undefined
  const tasks = textList(input.tasks)
  let taskQueue = readMaaTaskQueue(input.taskQueue)
  const policy = { ...savedMaaPolicy(input), ...prepareMaaUpdate(input) }
  const raw = input.projectOptions
  const agentPython = optionalText(input.agentPython) || undefined
  const agentNodeRoot = optionalText(input.agentNodeRoot) || undefined
  if (agentPython && (!isAbsolute(agentPython) || !await stat(agentPython).then(item => item.isFile(), () => false))) {
    throw new Error('请选择可用的 Agent Python 程序绝对路径')
  }
  const nativePython = optionalText(input.nativePython) || undefined
  const nativeLibraries = optionalText(input.nativeLibraries) || undefined
  if (nativePython || nativeLibraries) await (await import('./maa/native-runtime.ts')).nativeRuntimePaths(nativePython, nativeLibraries)
  let projectOptions: MaaRunInput['options'] = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : typeof raw === 'object' && raw ? raw as MaaRunInput['options'] : undefined
  if (projectOptions && Array.isArray(projectOptions)) throw new Error('PI 选项必须为 JSON 对象')
  const { inspectProject, loadProject, planRun } = await import('./maa/project.ts')
  const schema = await inspectProject(projectPath)
  if (agentNodeRoot) await (await import('./maa/node-agent-path.ts')).readNodeAgentEnvironment(agentNodeRoot, schema.projectPath)
  const passwords = passwordInputs(schema.options)
  if (passwords.size && files) {
    projectOptions = await sealOptions(files, projectOptions, passwords)
    taskQueue = await sealQueue(files, taskQueue, passwords)
  }
  if (preset || taskQueue || tasks.length || schema.tasks.some(task => task.defaultCheck) || projectOptions) {
    planRun(await loadProject(projectPath), { projectPath, controller, resource, preset, taskQueue, tasks: tasks.length ? tasks : undefined, options: projectOptions })
  }
  const dayReset = optionalText(input.dayReset) || undefined
  return { ...policy, dayReset, projectPath, controller, resource, preset, tasks, taskQueue: taskQueue && JSON.stringify(taskQueue), projectOptions, agentPython, agentNodeRoot, nativePython, nativeLibraries }
}

export function maaRunInput(config: Input): MaaRunInput {
  const tasks = textList(config.tasks)
  const taskQueue = readMaaTaskQueue(config.taskQueue)
  return {
    projectPath: optionalText(config.projectPath), controller: optionalText(config.controller) || undefined,
    resource: optionalText(config.resource) || undefined, preset: optionalText(config.preset) || undefined, tasks: tasks.length ? tasks : undefined, taskQueue,
    agentPython: optionalText(config.agentPython) || undefined,
    agentNodeRoot: optionalText(config.agentNodeRoot) || undefined,
    nativePython: optionalText(config.nativePython) || undefined, nativeLibraries: optionalText(config.nativeLibraries) || undefined,
    options: config.projectOptions as MaaRunInput['options'],
    ...(({ periodTasks: _period, ...rest }) => rest)(readMaaPolicy(config)),
  }
}

/** Seals password inputs in an account's own options and queue. Needs the script's project to know which inputs are passwords. */
export async function sealMaaAccount(files: PluginFiles, script: { adapterConfig?: unknown; projectPath?: string }, input: Input): Promise<Input> {
  const projectPath = optionalText((script.adapterConfig as Input | undefined)?.projectPath ?? script.projectPath)
  if (!projectPath || (input.projectOptions === undefined && input.taskQueue === undefined)) return input
  const passwords = passwordInputs((await (await import('./maa/project.ts')).inspectProject(projectPath)).options)
  if (!passwords.size) return input
  const result: Input = { ...input }
  const raw = input.projectOptions
  const options = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : typeof raw === 'object' && raw && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined
  if (options) result.projectOptions = await sealOptions(files, options, passwords)
  const queue = readMaaTaskQueue(input.taskQueue)
  if (queue) result.taskQueue = JSON.stringify(await sealQueue(files, queue, passwords))
  return result
}

/** Period limits, the run's game day and the per account key used to keep their completion records apart. */
export function maaRunScope(script: { id?: string; accountId?: string; day?: GameDay }, config: Input) {
  if (!script.day) throw new Error('运行快照缺少游戏日')
  return { id: script.accountId ?? script.id ?? 'default', periodTasks: readMaaPolicy(config).periodTasks, day: script.day }
}

export function maaObserver() {
  const report = new MaaRunReport()
  return { line: (text: string) => report.line(text), finish: (outcome: 'success' | 'error' | 'cancelled') => outcome === 'cancelled' ? undefined : report.result(outcome) }
}

export const maaRunHooks = { runDefaults: maaRunDefaults, parseTaskLog: (line: string) => parseMaaTaskLog(line) }

/** The device or window the host prepared for this run. */
export function maaTargetInput(target: RunTarget | undefined): Pick<MaaRunInput, 'adbPath' | 'address' | 'adbServerPort' | 'windowHandle'> {
  if (target?.kind === 'emulator') return { adbPath: target.adb.adbPath, address: target.adb.serial, adbServerPort: target.adb.serverPort }
  if (target?.kind === 'pc') return { windowHandle: target.process?.windowHandle }
  return {}
}

const record = (value: unknown): Input => value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}

/** A pc game launched by the host must show its window first when the run uses a Win32 controller. */
export async function maaNeedsWindow(script: Readonly<Script>): Promise<boolean> {
  const saved = record(script.adapterConfig)
  const projectPath = optionalText(saved.projectPath)
  if (!projectPath) return false
  const { loadProject, supportsController } = await import('./maa/project.ts')
  const project = await loadProject(projectPath)
  const name = optionalText(record(script.accountConfig).controller || saved.controller)
  const controller = name ? project.controllers.find(item => item.name === name) : project.controllers.find(item => supportsController(item.type))
  return controller?.type.toLowerCase() === 'win32'
}

export function createMaaAdapter(files: PluginFiles): AdapterSpec {
  const runMaaProject: Adapter = async (script, config) => {
    const { runMaaSelected } = await import('./maa/native-runtime.ts')
    const saved = { ...script, ...script.adapterConfig as Input | undefined }
    await updateBeforeRun(saved, config)
    const input = { ...applyMaaAccountSettings(maaRunInput(saved), script.accountConfig as Input ?? {}), ...maaTargetInput(config.target) }
    const stale = staleWeekdayWarning(record(script.adapterConfig).taskQueue, record(script.accountConfig).taskQueue)
    if (stale) config.log(stale)
    await runMaaSelected(activeMaaTaskQueue(input), config, files, maaRunScope(script, saved))
  }

  return {
    id: 'maafw', title: 'MaaFramework', description: '通过官方 Node SDK 运行 ProjectInterface V2 项目。', group: '通用',
    isolation: { mode: 'copy' },
    targets: { supports: [{ kind: 'emulator' }, { kind: 'pc' }, { kind: 'other' }], desktopSession: true, window: maaNeedsWindow },
    links: [{ label: '预览项目', href: '/plugins?plugin=maafw-projects' }],
    optionSources: maaOptionSources('maafw'),
    scriptFields: maaFields, scriptSections: maaScriptSections, accountFields: maaAccountFieldsWithSections('maafw'), accountSections: maaAccountSections, prepare: input => prepareMaa(input, files), run: runMaaProject,
    ...maaRunHooks, observeLog: () => maaObserver(), fromLegacy: maaFromLegacy,
    gameClock: ({ script }) => clockFromDayReset(script.dayReset),
    plans: { fromLegacy: maaPlanFromLegacy },
    prepareAccount: (script, input) => sealMaaAccount(files, script, input),
    hostedScriptFields: ['projectPath', 'controller', 'resource', 'preset'],
    exceptions: [{
      kind: 'ui.editor', summary: '任务实例队列由插件自带的编辑器编辑',
      reason: '同一任务可以重复添加，每一项各有启用状态、显示名和 ProjectInterface 选项，宿主的声明式字段表达不了这种嵌套列表。',
      scope: ['taskQueue'],
    }],
    async validateAccount(script, account) {
      if (!Object.keys(account).length) return
      const input = applyMaaAccountSettings(maaRunInput(script), account)
      const { loadProject, planRun } = await import('./maa/project.ts')
      planRun(await loadProject(input.projectPath), input)
    },
  }
}
