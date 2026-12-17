import type { Context } from 'cordis'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { text, ui } from '@auto-mas/plugin-sdk/server/features'
import type { FieldOption } from '@auto-mas/plugin-sdk/server/fields'
import type { OptionSourceSpec } from '@auto-mas/plugin-sdk/server/option-sources'
import type { SchemaNode } from '@auto-mas/plugin-sdk/server/schema'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { maaServices, type MaaProjectsService } from './auto-update.ts'
import { inspectProject, interfaceFiles } from './project.ts'

type ChoiceKind = 'controllers' | 'resources' | 'tasks' | 'presets'
type ProjectPreview = Awaited<ReturnType<typeof inspectProject>>

function selected(project: ProjectPreview, input: Input, allowWin32Only: boolean) {
  const controllers = project.controllers.filter(item => item.supported && (!allowWin32Only || item.type === 'Win32'))
  const controller = typeof input.controller === 'string' && input.controller ? controllers.find(item => item.name === input.controller) : controllers[0]
  const resources = controller ? project.resources.filter(item => !item.controllers || item.controllers.includes(controller.name)) : []
  const resource = typeof input.resource === 'string' && input.resource ? resources.find(item => item.name === input.resource) : resources[0]
  return { controllers, controller, resources, resource }
}

export async function maaChoices(input: Input, kind: ChoiceKind, allowWin32Only = false, supportsTask?: (entry: string) => boolean): Promise<FieldOption[]> {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controllers, controller, resources, resource } = selected(project, input, allowWin32Only)
  if (kind === 'controllers') return controllers.map(item => ({ label: `${item.label} · ${item.type}`, value: item.name }))
  if (kind === 'resources') return resources.map(item => ({ label: item.label, value: item.name }))
  if (!controller || !resource) return []
  const choices = kind === 'tasks' && supportsTask ? project.tasks.filter(task => supportsTask(task.entry)) : project[kind]
  return choices.filter(item => (!item.controllers || item.controllers.includes(controller.name)) && (!item.resources || item.resources.includes(resource.name)))
    .map(item => ({ label: item.label, value: item.name }))
}

const safeKey = (name: string) => !['__proto__', 'constructor', 'prototype'].includes(name)

function applicable(item: { controllers?: string[]; resources?: string[] }, controller: string, resource: string) {
  return (!item.controllers || item.controllers.includes(controller)) && (!item.resources || item.resources.includes(resource))
}

export async function maaTaskCatalog(input: Input, allowWin32Only: boolean, supportsTask?: (entry: string) => boolean) {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controller, resource } = selected(project, input, allowWin32Only)
  if (!controller || !resource) return { tasks: [], options: [], presets: [] }
  const allowed = (item: { controllers?: string[]; resources?: string[] }) => applicable(item, controller.name, resource.name)
  return {
    tasks: project.tasks.filter(item => allowed(item) && (!supportsTask || supportsTask(item.entry)))
      .map(({ name, label, defaultCheck, repeatCount, options }) => ({ name, label, defaultCheck, repeatCount, options })),
    options: project.options.filter(item => allowed(item) && safeKey(item.name)).map(item => ({
      ...item, inputs: item.inputs.filter(field => safeKey(field.name)),
    })),
    presets: project.presets.filter(allowed),
    preset: input.preset,
  }
}

export async function maaOptionSchema(input: Input, allowWin32Only = false): Promise<SchemaNode> {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controller, resource } = selected(project, input, allowWin32Only)
  const dict: Record<string, SchemaNode> = Object.create(null)
  for (const option of project.options) {
    if (!safeKey(option.name) || option.controllers && (!controller || !option.controllers.includes(controller.name)) ||
      option.resources && (!resource || !option.resources.includes(resource.name))) continue
    if (option.type === 'input') {
      const entries: [string, SchemaNode][] = option.inputs.filter(item => safeKey(item.name)).map(item => [item.name,
        { type: 'string', meta: { title: item.label, default: item.default } }])
      if (entries.length) dict[option.name] = { type: 'object', dict: Object.fromEntries(entries), meta: { title: option.label } }
      continue
    }
    if (option.type === 'hotkey') {
      const keys = option.hotkeys.filter(item => safeKey(item.name)).map(item => [item.name, { type: 'string', meta: { title: item.label, default: item.default } }] as [string, SchemaNode])
      if (keys.length) dict[option.name] = { type: 'object', dict: Object.fromEntries(keys), meta: { title: option.label } }
      continue
    }
    if (!['select', 'switch', 'checkbox', 'scan_select'].includes(option.type) || !option.cases.length) continue
    const cases: SchemaNode = { type: 'union', list: option.cases.map(item => ({ type: 'const', value: item.name, meta: { description: item.label } })) }
    const meta = { title: option.label, default: option.defaultCase }
    dict[option.name] = option.type === 'checkbox' ? { type: 'array', inner: cases, meta } : { ...cases, meta }
  }
  return { type: 'object', dict }
}

type ReadOptions = (config: Input) => Promise<FieldOption[] | SchemaNode>

function selection(config: Input, key: string) {
  return typeof config[key] === 'string' ? config[key].trim() : ''
}

function isEmpty(value: unknown) {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)
}

/** The files the project is read from; on errors only interface.json, so the read itself reports the problem. */
async function watchedFiles(projectPath: string) {
  if (!projectPath) return []
  return interfaceFiles(projectPath).catch(() => [join(resolve(projectPath), 'interface.json')])
}

/**
 * An option source read from the project's interface.json (docs/contracts/options.md §3.2). Script forms query by
 * `projectPath`, account forms by `scriptId` with the account's controller and resource overlaid by the host.
 */
export function maaOptionSource(read: ReadOptions, spec: Partial<OptionSourceSpec> = {}): OptionSourceSpec {
  return {
    ...spec,
    cache: {
      key: context => JSON.stringify([resolve(selection(context.config, 'projectPath')), selection(context.config, 'controller'),
        selection(context.config, 'resource')]),
      watch: context => watchedFiles(selection(context.config, 'projectPath')),
    },
    resolve: context => read(context.config),
  }
}

/**
 * The option sources of a MaaFramework adapter, for AdapterSpec.optionSources. `supportsTask` limits the task lists to what
 * the adapter can run unattended, as the task queue catalog does.
 */
export function maaOptionSources(id: string, supportsTask?: (entry: string) => boolean): Record<string, OptionSourceSpec> {
  const win32Only = id === 'mss'
  return {
    ...Object.fromEntries((['controllers', 'resources', 'presets', 'tasks'] as const)
      .map(kind => [`${id}.${kind}`, maaOptionSource(config => maaChoices(config, kind, win32Only, supportsTask))])),
    [`${id}.options`]: maaOptionSource(config => maaOptionSchema(config, win32Only), { output: 'schema' }),
  }
}

/** The task queue editor and its catalog query. */
export function registerMaaTaskQueue(ctx: Context, id: string, supportsTask?: (entry: string) => boolean) {
  // The project manager plugin offers update-before-run through this service. Without it the step is skipped.
  const inject = ctx.inject as unknown as (names: string[], callback: (scope: Context) => void) => void
  inject.call(ctx, ['maafw.projects'], scope => {
    maaServices.projects = (scope as unknown as { get(name: string): unknown }).get('maafw.projects') as MaaProjectsService
    scope.on('dispose', () => { maaServices.projects = undefined })
  })
  ctx.inject(['mas.ui', 'mas.scripts'], scope => {
    const registry = ui(scope)
    const scripts = scope.get('mas.scripts') as ScriptManager
    registry.fieldEditor(scope, `${id}-task-queue`, {
      root: fileURLToPath(new URL('../../client/', import.meta.url)), entry: 'task-queue.js',
      access: { capability: 'workspace.manage' },
    })
    // Same resolution as OptionContext.config: the saved script configuration with the submitted non-empty values on top.
    const catalogInput = (input: Input): Input => {
      const overlay = Object.fromEntries(Object.entries(input).filter(([key, value]) => key !== 'scriptId' && key !== 'accountId' && !isEmpty(value)))
      if (isEmpty(input.scriptId)) return overlay
      const script = typeof input.scriptId === 'string' ? scripts.get(input.scriptId) : undefined
      if (!script || script.adapter !== id) throw new Error('未找到对应托管')
      return { ...script.adapterConfig as Input | undefined, ...overlay }
    }
    registry.scope(scope, undefined, {
      [`${id}.task-queue.catalog`]: input => maaTaskCatalog(catalogInput(input), id === 'mss', supportsTask),
    }, {}, { capability: 'workspace.manage' })
  })
}

/**
 * The cases of MSS's own「悬赏试炼关卡」option, offered only when the bounty task can use it. mss registers it as
 * `mss.tribulation-stages` with its `option.local-format` exception.
 */
export async function maaTribulationStages(input: Input): Promise<FieldOption[]> {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controller, resource } = selected(project, input, true)
  if (!controller || !resource) return []
  const applicable = (item: { controllers?: string[]; resources?: string[] }) =>
    (!item.controllers || item.controllers.includes(controller.name)) && (!item.resources || item.resources.includes(resource.name))
  if (!project.tasks.some(task => task.entry === '战斗_入口' && task.options?.includes('悬赏试炼关卡') && applicable(task))) return []
  const option = project.options.find(item => item.name === '悬赏试炼关卡' && item.type === 'select' && applicable(item))
  return option?.cases.map(item => ({ label: item.label, value: item.name })) ?? []
}
