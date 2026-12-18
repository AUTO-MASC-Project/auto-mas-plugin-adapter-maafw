import type { PlanBody, PlanSlot } from '@auto-mas/plugin-sdk/server/plans'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import type { MaaRunInput } from './project.ts'
import { readPeriodTasks, type PeriodTasks } from './period.ts'
import type { MaaTaskQueueItem } from './task-queue.ts'

/** The original run limits: attempts and idle time live on the host runner (`runDefaults`); the task limit lives here. */
export const maaRunDefaults = { attempts: 3, idleMinutes: 120 } as const
const defaultTaskLimit = 45

const win32Capture = ['GDI', 'FramePool', 'DXGI_DesktopDup', 'DXGI_DesktopDup_Window', 'PrintWindow', 'ScreenDC']
const win32Input = ['Seize', 'SendMessage', 'PostMessage', 'LegacyEvent', 'PostThreadMessage', 'SendMessageWithCursorPos',
  'PostMessageWithCursorPos', 'SendMessageWithWindowPos', 'PostMessageWithWindowPos']
const methodOptions = (names: string[]) => [{ label: '沿用项目声明', value: '' }, ...names.map(name => ({ label: name, value: name }))]

/** Fields beyond the project, controller and queue ones. `tasks` are the options of the task catalog. */
export function maaPolicyFields(adapter: string): Field[] {
  const tasks = (key: string, label: string, hint: string): Field => ({ key, label, kind: 'multiselect', source: `${adapter}.tasks`, sourceBy: 'installationId',
    sourceInputs: ['controller', 'resource'], hint })
  return [
    { key: 'taskTimeLimit', label: '单任务时限（分钟）', kind: 'number', default: defaultTaskLimit, min: 0, max: 9999, step: 1, hint: '0 表示不限。某个任务卡住时到点只停它并记为失败，随后继续后面的任务；第一个任务超时则结束本轮。' },
    { key: 'taskTimeLimits', label: '按任务名覆盖时限（可选）', kind: 'textarea', hint: '每行一项，格式“任务名=分钟”。0 表示该任务不限时。' },
    tasks('dailyOnceTasks', '每天只跑一次的任务（可选）', '这些任务正常完成后，当天（按游戏日换日）剩余时间跳过。完成记录按账号保存。'),
    tasks('weeklyOnceTasks', '每周只跑一次的任务（可选）', '正常完成后，本周剩余时间跳过。'),
    tasks('monthlyOnceTasks', '每月只跑一次的任务（可选）', '正常完成后，本月剩余时间跳过。'),
    { key: 'adbScreencapMethods', label: 'ADB 截图方式（可选）', kind: 'number', step: 1, hint: '留空沿用自动发现的设备设置。填写位掩码整数（原版默认 -57）可强制指定，例如雷电、MuMu 的增强截图。' },
    { key: 'adbInputMethods', label: 'ADB 输入方式（可选）', kind: 'number', step: 1, hint: '留空沿用自动发现的设备设置。填写位掩码整数（原版默认 -1）可强制指定。' },
    { key: 'win32ScreencapMethod', label: 'Win32 截图方式（仅 Windows）', kind: 'select', options: methodOptions(win32Capture), hint: '可用“|”组合。留空时沿用项目声明，项目未声明则使用后台截图。' },
    { key: 'win32MouseMethod', label: 'Win32 鼠标方式（仅 Windows）', kind: 'select', options: methodOptions(win32Input) },
    { key: 'win32KeyboardMethod', label: 'Win32 键盘方式（仅 Windows）', kind: 'select', options: methodOptions(win32Input) },
  ]
}

function wholeNumber(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) ? number : undefined
}

export function parseTaskLimits(value: unknown): Record<string, number> | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const result: Record<string, number> = Object.create(null)
  if (typeof value === 'object' && !Array.isArray(value)) {
    for (const [name, minutes] of Object.entries(value)) {
      const number = wholeNumber(minutes)
      if (number === undefined || number < 0 || number > 9999) throw new Error(`任务「${name}」的时限必须是 0 到 9999 的整数分钟`)
      result[name] = number
    }
  } else if (typeof value === 'string') {
    for (const line of value.split(/\r?\n/u)) {
      if (!line.trim()) continue
      const split = line.lastIndexOf('=')
      const name = split > 0 ? line.slice(0, split).trim() : ''
      const number = split > 0 ? wholeNumber(line.slice(split + 1)) : undefined
      if (!name || number === undefined || number < 0 || number > 9999) throw new Error(`任务时限格式应为“任务名=分钟”：${line.trim().slice(0, 40)}`)
      result[name] = number
    }
  } else throw new Error('任务时限格式无效')
  return Object.keys(result).length ? Object.fromEntries(Object.entries(result)) : undefined
}

function optionalMask(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const number = wholeNumber(value)
  if (number === undefined) throw new Error(`${label}必须是整数`)
  return number
}

function methodName(value: unknown, allowed: string[], label: string, combine: boolean): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const names = (combine ? value.split(/[|,]/u) : [value]).map(item => item.trim())
  if (names.some(name => !allowed.includes(name))) throw new Error(`${label}无效：${value}`)
  return names.join('|')
}

/** Reads the policy fields into the run input and the period limits. Throws a clear message for bad values. */
export function readMaaPolicy(config: Input): Pick<MaaRunInput, 'taskTimeLimit' | 'taskTimeLimits' | 'adbScreencap' | 'adbInput' | 'win32Screencap' | 'win32Mouse' | 'win32Keyboard'> & { periodTasks: PeriodTasks } {
  const limit = config.taskTimeLimit === undefined || config.taskTimeLimit === '' ? undefined : wholeNumber(config.taskTimeLimit)
  if (config.taskTimeLimit !== undefined && config.taskTimeLimit !== '' && (limit === undefined || limit < 0 || limit > 9999)) throw new Error('单任务时限必须是 0 到 9999 的整数分钟')
  return {
    taskTimeLimit: limit, taskTimeLimits: parseTaskLimits(config.taskTimeLimits),
    adbScreencap: optionalMask(config.adbScreencapMethods, 'ADB 截图方式'), adbInput: optionalMask(config.adbInputMethods, 'ADB 输入方式'),
    win32Screencap: methodName(config.win32ScreencapMethod, win32Capture, 'Win32 截图方式', true),
    win32Mouse: methodName(config.win32MouseMethod, win32Input, 'Win32 鼠标方式', false),
    win32Keyboard: methodName(config.win32KeyboardMethod, win32Input, 'Win32 键盘方式', false),
    periodTasks: readPeriodTasks({ daily: config.dailyOnceTasks, weekly: config.weeklyOnceTasks, monthly: config.monthlyOnceTasks }),
  }
}

/** The values saved with a script so a run does not read the raw form again. */
export function savedMaaPolicy(config: Input) {
  const policy = readMaaPolicy(config)
  const tasks = (list: string[]) => list.length ? list : undefined
  return {
    taskTimeLimit: policy.taskTimeLimit, taskTimeLimits: config.taskTimeLimits === undefined || config.taskTimeLimits === '' ? undefined : config.taskTimeLimits,
    dailyOnceTasks: tasks(policy.periodTasks.daily), weeklyOnceTasks: tasks(policy.periodTasks.weekly), monthlyOnceTasks: tasks(policy.periodTasks.monthly),
    adbScreencapMethods: policy.adbScreencap, adbInputMethods: policy.adbInput,
    win32ScreencapMethod: policy.win32Screencap, win32MouseMethod: policy.win32Mouse, win32KeyboardMethod: policy.win32Keyboard,
  }
}

// ---- Migrated configuration ------------------------------------------------------------------------------------

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return undefined }
}

function names(value: unknown): string[] | undefined {
  const list = parsed(value)
  const items = Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && !!item.trim()) : []
  return items.length ? items : undefined
}

const present = <T extends Input>(value: T): Input => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== ''))

/**
 * Maps the original MaaFW, M9A and MSS configuration to this adapter's script or account values. Only values
 * that mean the same thing here are mapped. The project path, passwords and webhooks are not.
 */
export function maaFromLegacy(legacy: { config: Input }, scope: 'script' | 'account'): Input {
  const data = legacy.config
  if (scope === 'account') return maaAccountFromLegacy(data)
  const info = record(data.Info) ?? {}
  const device = record(data.Device) ?? {}
  const run = record(data.Run) ?? {}
  const selection = record(data.Selection) ?? {}
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined
  const mask = (value: unknown, unset: number) => typeof value === 'number' && Number.isSafeInteger(value) && value !== unset ? value : undefined
  const limits = parsed(run.TaskTimeLimitOverrides)
  const overrides = record(limits) && Object.keys(limits as object).length
    ? Object.entries(limits as Record<string, unknown>).filter(([, minutes]) => typeof minutes === 'number').map(([name, minutes]) => `${name}=${minutes}`).join('\n') : undefined
  return present({
    controller: text(info.Controller) ?? text(selection.Controller), resource: text(info.Resource) ?? text(selection.Resource),
    tasks: names(selection.Tasks),
    adbScreencapMethods: mask(device.AdbScreencapMethods, -57), adbInputMethods: mask(device.AdbInputMethods, -1),
    taskTimeLimit: typeof run.TaskTimeLimit === 'number' && run.TaskTimeLimit !== defaultTaskLimit ? run.TaskTimeLimit : undefined,
    taskTimeLimits: overrides,
    dailyOnceTasks: names(run.DailyOnceTasks), weeklyOnceTasks: names(run.WeeklyOnceTasks), monthlyOnceTasks: names(run.MonthlyOnceTasks),
  })
}

type LegacyQueue = { queue: MaaTaskQueueItem[]; days: number[][]; globals?: Record<string, unknown> }

/** The original task snapshot: the instance queue, and the weekdays (0 = Sunday) each instance was limited to. */
function legacyQueue(data: Input): LegacyQueue | undefined {
  const snapshot = record(parsed(record(data.Task)?.TaskSnapshot))
  const order = Array.isArray(snapshot?.taskOrder) ? snapshot.taskOrder.filter((item): item is string => typeof item === 'string') : []
  if (!snapshot || !order.length || order.length > 250) return undefined
  const checked = record(snapshot.taskChecked) ?? {}
  const taskOptions = record(snapshot.taskOptions) ?? {}
  const schedules = record(snapshot.taskSchedules) ?? {}
  const labels = record(snapshot.taskLabels) ?? {}
  const days: number[][] = []
  const queue: MaaTaskQueueItem[] = order.map(id => {
    // Duplicate instances are named "<task>__MAS_DUP__<suffix>" in the original, whose weekdays run 1 (Monday) … 7 (Sunday).
    const name = id.split('__MAS_DUP__')[0]
    const weekdays = record(schedules[id])?.weekdays
    const own = Array.isArray(weekdays) ? [...new Set(weekdays.filter((day): day is number => Number.isInteger(day) && day >= 1 && day <= 7).map(day => day % 7))] : []
    days.push(own.length && own.length < 7 ? own : [])
    const options = record(taskOptions[id])
    const label = typeof labels[id] === 'string' ? (labels[id] as string).trim().slice(0, 40) : ''
    return { name, enabled: checked[id] !== false,
      ...(options && Object.keys(options).length && { options: options as MaaTaskQueueItem['options'] }), ...(label && { label }) }
  })
  const globals = record(snapshot.globalOptions)
  return { queue, days, ...(globals && Object.keys(globals).length && { globals }) }
}

function maaAccountFromLegacy(data: Input): Input {
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined
  const output: Input = { preset: text(record(data.Task)?.SelectedPreset) }
  const legacy = legacyQueue(data)
  if (legacy) {
    output.taskQueue = JSON.stringify(legacy.queue)
    if (legacy.globals) output.projectOptions = JSON.stringify(legacy.globals)
  }
  return present(output)
}

/**
 * Original accounts limited queue instances to weekdays. That becomes a weekly plan whose days override the account's
 * instance queue with the instances of that weekday (docs/contracts/plans.md §2.9); a day without enabled instances does not run.
 */
export function maaPlanFromLegacy(legacy: { config: Input }, scope: 'plan' | 'account'): PlanBody | undefined {
  if (scope !== 'account') return undefined
  const parsedQueue = legacyQueue(legacy.config)
  if (!parsedQueue?.days.some(days => days.length)) return undefined
  const { queue, days: limits } = parsedQueue
  const days: Record<string, PlanSlot> = {}
  for (let weekday = 0; weekday < 7; weekday++) {
    const today = queue.filter((_, index) => !limits[index].length || limits[index].includes(weekday))
    if (today.length === queue.length) continue
    days[String(weekday)] = today.some(item => item.enabled !== false) ? { account: { taskQueue: JSON.stringify(today) } } : { run: false }
  }
  return { cycle: { kind: 'weekly' }, base: {}, days, dates: {}, description: '由原版任务实例的运行星期转换。' }
}
