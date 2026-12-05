import type { Context } from 'cordis'
import { text, ui } from '@auto-mas/plugin-sdk/server/features'
import type { SchemaNode } from '@auto-mas/plugin-sdk/server/schema'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { inspectProject } from './project.ts'

type ChoiceKind = 'controllers' | 'resources' | 'tasks' | 'presets'
type ProjectPreview = Awaited<ReturnType<typeof inspectProject>>

function selected(project: ProjectPreview, input: Input, allowWin32Only: boolean) {
  const controllers = project.controllers.filter(item => item.supported && (!allowWin32Only || item.type === 'Win32'))
  const controller = typeof input.controller === 'string' && input.controller ? controllers.find(item => item.name === input.controller) : controllers[0]
  const resources = controller ? project.resources.filter(item => !item.controllers || item.controllers.includes(controller.name)) : []
  const resource = typeof input.resource === 'string' && input.resource ? resources.find(item => item.name === input.resource) : resources[0]
  return { controllers, controller, resources, resource }
}

export async function maaChoices(input: Input, kind: ChoiceKind, allowWin32Only = false, supportsTask?: (entry: string) => boolean) {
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

export async function maaOptionSchema(input: Input, allowWin32Only = false): Promise<SchemaNode> {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controller, resource } = selected(project, input, allowWin32Only)
  const dict: Record<string, SchemaNode> = Object.create(null)
  for (const option of project.options) {
    if (!safeKey(option.name) || option.controllers && (!controller || !option.controllers.includes(controller.name)) ||
      option.resources && (!resource || !option.resources.includes(resource.name))) continue
    if (option.type === 'input') {
      const entries: [string, SchemaNode][] = option.inputs.filter(item => !item.password && safeKey(item.name)).map(item => [item.name,
        { type: 'string', meta: { title: item.label, default: item.default } }])
      if (entries.length) dict[option.name] = { type: 'object', dict: Object.fromEntries(entries), meta: { title: option.label } }
      continue
    }
    if (!['select', 'switch', 'checkbox'].includes(option.type) || !option.cases.length) continue
    const cases: SchemaNode = { type: 'union', list: option.cases.map(item => ({ type: 'const', value: item.name, meta: { description: item.label } })) }
    const meta = { title: option.label, default: option.defaultCase }
    dict[option.name] = option.type === 'checkbox' ? { type: 'array', inner: cases, meta } : { ...cases, meta }
  }
  return { type: 'object', dict }
}

export function registerMaaChoices(ctx: Context, id: string, supportsAccountTask?: (entry: string) => boolean) {
  const kinds: ChoiceKind[] = ['controllers', 'resources', 'tasks', 'presets']
  ctx.inject(['mas.ui'], scope => {
    ui(scope).scope(scope, undefined, {
      ...Object.fromEntries(kinds.map(kind => [`${id}.${kind}`, (input: Input) => maaChoices(input, kind, id === 'mss')])),
      [`${id}.options`]: input => maaOptionSchema(input, id === 'mss'),
    })
  })
  ctx.inject(['mas.ui', 'mas.scripts'], scope => {
    const scripts = scope.get('mas.scripts') as ScriptManager
    const accountInput = (input: Input) => {
      const script = scripts.get(text(input, 'scriptId', '托管 ID'))
      if (!script || script.adapter !== id) throw new Error('未找到对应的 MaaFramework 托管')
      const saved = { ...script, ...(script.adapterConfig as Input | undefined) }
      return {
        ...saved,
        controller: typeof input.controller === 'string' && input.controller ? input.controller : saved.controller,
        resource: typeof input.resource === 'string' && input.resource ? input.resource : saved.resource,
      }
    }
    ui(scope).scope(scope, undefined, {
      ...Object.fromEntries(kinds.map(kind => [`${id}.account.${kind}`, (input: Input) => maaChoices(accountInput(input), kind, id === 'mss', supportsAccountTask)])),
      [`${id}.account.options`]: input => maaOptionSchema(accountInput(input), id === 'mss'),
      ...(id === 'mss' && { 'mss.account.tribulation-stages': input => maaTribulationStages(accountInput(input)) }),
    })
  })
}

async function maaTribulationStages(input: Input) {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controller, resource } = selected(project, input, true)
  if (!controller || !resource) return []
  const applicable = (item: { controllers?: string[]; resources?: string[] }) =>
    (!item.controllers || item.controllers.includes(controller.name)) && (!item.resources || item.resources.includes(resource.name))
  if (!project.tasks.some(task => task.entry === '战斗_入口' && task.options?.includes('悬赏试炼关卡') && applicable(task))) return []
  const option = project.options.find(item => item.name === '悬赏试炼关卡' && item.type === 'select' && applicable(item))
  return option?.cases.map(item => ({ label: item.label, value: item.name })) ?? []
}
