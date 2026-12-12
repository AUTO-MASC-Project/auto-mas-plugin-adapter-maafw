import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { isAbsolute } from 'node:path'
import { stat } from 'node:fs/promises'
import { optionalText, textList, type AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
export { adapterFeature, optionalText, textList, type AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { applyMaaAccountSettings, maaAccountFields } from './maa/account-settings.ts'
import type { Adapter } from '@auto-mas/plugin-sdk/server/execution'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import type { MaaRunInput } from './maa/project.ts'
import { activeMaaTaskQueue, maaTaskQueueField, readMaaTaskQueue } from './maa/task-queue.ts'
import { maaFromLegacy, maaPolicyFields, maaRunDefaults, readMaaPolicy, savedMaaPolicy } from './maa/policy.ts'
import { prepareMaaUpdate, updateBeforeRun, maaUpdateFields } from './maa/auto-update.ts'
import { MaaRunReport, parseMaaTaskLog } from './maa/run-report.ts'
import { passwordInputs, sealOptions, sealQueue } from './maa/secrets.ts'

export const maaFields: Field[] = [
  { key: 'projectPath', label: '项目目录', kind: 'hostpath', directory: true, required: true, hint: '包含 interface.json 的 ProjectInterface V2 项目。' },
  { key: 'controller', label: '控制器', kind: 'select', source: 'maafw.controllers', sourceBy: 'projectPath', hint: '留空时使用项目中首个可用控制器。' },
  { key: 'resource', label: '资源', kind: 'select', source: 'maafw.resources', sourceBy: 'projectPath', sourceInputs: ['controller'], hint: '留空时使用控制器的首个可用资源。' },
  { key: 'preset', label: '项目预设', kind: 'select', source: 'maafw.presets', sourceBy: 'projectPath', sourceInputs: ['controller', 'resource'], hint: '使用上游预设的任务顺序和任务选项。下方可自选任务队列。' },
  { key: 'tasks', label: '任务队列', kind: 'multiselect', source: 'maafw.tasks', sourceBy: 'projectPath', sourceInputs: ['controller', 'resource'], hint: '留空时执行所选预设的任务，或项目默认勾选的任务。' },
  maaTaskQueueField('maafw'),
  { key: 'address', label: 'ADB 设备地址' },
  { key: 'adbPath', label: 'ADB 可执行文件', kind: 'hostpath' },
  { key: 'windowHandle', label: 'Win32 窗口句柄', kind: 'number' },
  { key: 'agentPython', label: 'Agent Python（可选）', kind: 'hostpath', hint: '使用默认 Python，或在 MaaFramework 项目管理中准备独立运行环境后选择其解释器。' },
  { key: 'agentNodeRoot', label: 'Node Agent 环境（可选）', kind: 'hostpath', directory: true, hint: '选择项目管理返回的环境目录。更新项目代码或 npm 锁文件后，请重新准备环境。' },
  { key: 'nativePython', label: '原生运行器 Python（可选）', kind: 'hostpath', hint: '选择装有与项目库同版本 maafw 绑定的 Python。两项留空时使用随包 Node SDK。' },
  { key: 'nativeLibraries', label: '项目原生库目录（可选）', kind: 'hostpath', directory: true, hint: '与上面的解释器一并设置。可在项目管理检查绑定与原生库版本。' },
  { key: 'projectOptions', label: 'ProjectInterface 选项', kind: 'json-object', source: 'maafw.options', sourceBy: 'projectPath', sourceInputs: ['controller', 'resource'] },
  ...maaPolicyFields('maafw'),
  ...maaUpdateFields(),
]

export function maaFieldsFor(adapter: string) {
  return maaFields.map(field => field.key === 'taskQueue' ? maaTaskQueueField(adapter)
    : field.source ? { ...field, source: field.source.replace(/^maafw\./u, `${adapter}.`) } : field)
}

export async function prepareMaa(input: Input, files?: PluginFiles, previous?: Input) {
  const projectPath = optionalText(input.projectPath)
  const controller = optionalText(input.controller) || undefined
  const resource = optionalText(input.resource) || undefined
  const preset = optionalText(input.preset) || undefined
  const tasks = textList(input.tasks)
  let taskQueue = readMaaTaskQueue(input.taskQueue)
  const policy = { ...savedMaaPolicy(input), ...await prepareMaaUpdate(files, input, previous) }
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
  return { ...policy, projectPath, controller, resource, preset, tasks, taskQueue: taskQueue && JSON.stringify(taskQueue), projectOptions, agentPython, agentNodeRoot, nativePython, nativeLibraries, address: optionalText(input.address) || undefined,
    adbPath: optionalText(input.adbPath) || undefined, windowHandle: input.windowHandle ? Number(input.windowHandle) : undefined }
}

export function maaRunInput(config: Input, plannedTasks?: unknown): MaaRunInput {
  const tasks = textList(plannedTasks ?? config.tasks)
  const taskQueue = readMaaTaskQueue(config.taskQueue)
  return {
    projectPath: optionalText(config.projectPath), controller: optionalText(config.controller) || undefined,
    resource: optionalText(config.resource) || undefined, preset: optionalText(config.preset) || undefined, tasks: tasks.length ? tasks : undefined, taskQueue,
    adbPath: optionalText(config.adbPath) || undefined, address: optionalText(config.address) || undefined,
    adbServerPort: typeof config.adbServerPort === 'number' ? config.adbServerPort : undefined, agentPython: optionalText(config.agentPython) || undefined,
    agentNodeRoot: optionalText(config.agentNodeRoot) || undefined,
    nativePython: optionalText(config.nativePython) || undefined, nativeLibraries: optionalText(config.nativeLibraries) || undefined,
    windowHandle: config.windowHandle as number, options: config.projectOptions as MaaRunInput['options'],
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

/** Period limits and the per account key used to keep their completion records apart. */
export function maaRunScope(script: { id?: string; accountId?: string }, config: Input) {
  return { id: script.accountId ?? script.id ?? 'default', periodTasks: readMaaPolicy(config).periodTasks }
}

export function maaObserver() {
  const report = new MaaRunReport()
  return { line: (text: string) => report.line(text), finish: (outcome: 'success' | 'error' | 'cancelled') => outcome === 'cancelled' ? undefined : report.result(outcome) }
}

export const maaRunHooks = { runDefaults: maaRunDefaults, parseTaskLog: (line: string) => parseMaaTaskLog(line) }

export function createMaaAdapter(files: PluginFiles): AdapterSpec {
  const runMaaProject: Adapter = async (script, config) => {
    const { runMaaSelected } = await import('./maa/native-runtime.ts')
    const saved = { ...script, ...script.adapterConfig as Input | undefined }
    await updateBeforeRun(files, saved, config.log, config.signal)
    const input = applyMaaAccountSettings(maaRunInput(saved), script.accountConfig as Input ?? {})
    await runMaaSelected(activeMaaTaskQueue(input), config, files, maaRunScope(script, saved))
  }

  return {
    id: 'maafw', title: 'MaaFramework', description: '通过官方 Node SDK 运行 ProjectInterface V2 项目。', group: '通用',
    scriptFields: maaFields, accountFields: maaAccountFields('maafw'), usesPlan: true, prepare: (input, previous) => prepareMaa(input, files, previous), run: runMaaProject,
    ...maaRunHooks, observeLog: () => maaObserver(), fromLegacy: maaFromLegacy,
    prepareAccount: (script, input) => sealMaaAccount(files, script, input),
    hostedScriptFields: ['projectPath', 'controller', 'resource', 'preset'],
    async validateAccount(script, account) {
      if (!Object.keys(account).length) return
      const input = applyMaaAccountSettings(maaRunInput(script), account)
      const { loadProject, planRun } = await import('./maa/project.ts')
      planRun(await loadProject(input.projectPath), input)
    },
  }
}
