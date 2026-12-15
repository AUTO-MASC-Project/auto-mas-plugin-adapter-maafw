import type { MaaOptionValue, MaaRunInput } from './project.ts'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import { maaTaskQueueField, readMaaTaskQueue } from './task-queue.ts'

export function maaAccountFields(id: string): Field[] {
  const choice = (key: string, label: string, kind: Field['kind'], source: string, sourceInputs: string[] = []): Field => ({
    key, label, kind, source: `${id}.account.${source}`, sourceBy: 'scriptId', sourceInputs,
  })
  const selection = ['controller', 'resource']
  return [
    choice('controller', '账号控制器覆盖', 'select', 'controllers'),
    { ...choice('resource', '账号资源覆盖', 'select', 'resources', ['controller']), hint: '留空时继承托管资源。切换控制器时请核对资源。' },
    { ...choice('preset', '账号项目预设覆盖', 'select', 'presets', selection), hint: '未选账号任务队列时，账号预设优先于任务计划和托管队列。' },
    { ...choice('tasks', '账号任务队列覆盖', 'multiselect', 'tasks', selection), hint: '留空时按账号预设、任务计划或托管设置执行。' },
    maaTaskQueueField(id, true),
    { key: 'address', label: '账号 ADB 设备地址覆盖（可选）', hint: '同一托管下的账号使用不同设备时填写。留空沿用托管或账号关联的设备。' },
    { key: 'windowHandle', label: '账号 Win32 窗口句柄覆盖（可选）', kind: 'number', min: 1, max: Number.MAX_SAFE_INTEGER, step: 1, hint: '同一托管下的多个账号对应不同窗口时填写。' },
    { ...choice('projectOptions', '账号 ProjectInterface 选项覆盖', 'json-object', 'options', selection), hint: '只覆盖已填写的值。专项账号字段优先于同名选项。' },
  ]
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function selection(input: Input, key: string) {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error('账号 ProjectInterface 选择必须为字符串')
  return value.trim() || undefined
}

function accountTasks(value: unknown) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) {
    throw new Error('账号任务队列必须为任务名称列表')
  }
  return value.length ? value as string[] : undefined
}

function accountOptions(value: unknown) {
  if (value === undefined || typeof value === 'string' && !value.trim()) return undefined
  let parsed: unknown
  try { parsed = typeof value === 'string' ? JSON.parse(value) : value }
  catch { throw new Error('账号 ProjectInterface 选项必须是有效的 JSON 对象') }
  if (!object(parsed)) throw new Error('账号 ProjectInterface 选项必须是有效的 JSON 对象')
  for (const [key, option] of Object.entries(parsed)) {
    if (typeof option === 'string' || typeof option === 'boolean') continue
    if (Array.isArray(option) && option.every(item => typeof item === 'string')) continue
    if (object(option) && Object.values(option).every(item => typeof item === 'string')) continue
    throw new Error(`账号 ProjectInterface 选项格式无效：${key}`)
  }
  return parsed as NonNullable<MaaRunInput['options']>
}

export function applyMaaAccountSettings(input: MaaRunInput, account: Input): MaaRunInput {
  const preset = selection(account, 'preset')
  const tasks = accountTasks(account.tasks)
  const taskQueue = readMaaTaskQueue(account.taskQueue) ?? (preset || tasks ? undefined : input.taskQueue)
  const overrides = accountOptions(account.projectOptions)
  const address = typeof account.address === 'string' && account.address.trim() ? account.address.trim() : undefined
  const handle = account.windowHandle === undefined || account.windowHandle === '' || account.windowHandle === null ? undefined : Number(account.windowHandle)
  if (handle !== undefined && (!Number.isSafeInteger(handle) || handle <= 0)) throw new Error('账号窗口句柄必须是正整数')
  const options = new Map(Object.entries(input.options ?? {}))
  for (const [key, value] of Object.entries(overrides ?? {})) {
    const inherited = options.get(key)
    options.set(key, object(value) && object(inherited) ? { ...inherited, ...value } as MaaOptionValue : value)
  }
  return {
    ...input,
    address: address ?? input.address,
    windowHandle: handle ?? input.windowHandle,
    controller: selection(account, 'controller') ?? input.controller,
    resource: selection(account, 'resource') ?? input.resource,
    preset: preset ?? input.preset,
    tasks: tasks ?? (preset ? undefined : input.tasks),
    taskQueue,
    options: options.size ? Object.fromEntries(options) : undefined,
    requiredOptions: Object.keys(overrides ?? {}),
  }
}
