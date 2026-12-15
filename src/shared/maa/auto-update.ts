import { resolve } from 'node:path'
import { isSealed } from '@auto-mas/plugin-sdk/server/adapters'
import type { RunOptions } from '@auto-mas/plugin-sdk/server/run-lifecycle'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import { readManagedProject } from './managed-project-path.ts'

/**
 * Update before a run, like the original's Update.AutoUpdateMode. The work is done by the `maafw.projects` service
 * of the MaaFramework project manager plugin. Without that plugin or a managed copy, the step is skipped.
 */
export type MaaProjectsService = {
  update(projectPath: string, options: { source: 'github' | 'mirrorchyan'; channel?: 'stable' | 'beta'; packageMode?: 'full' | 'incremental';
    cdk?: string; proxy?: string; onProgress?: (progress: { message: string; current?: number; total?: number }) => void; signal?: AbortSignal }): Promise<{
    updated: boolean; from?: string; to?: string; reason?: string; cdkProblem?: string; packageType?: string }>
}

/** Set by the plugin entry when the service appears. */
export const maaServices: { projects?: MaaProjectsService } = {}

const visible = { key: 'autoUpdate', equals: 'BeforeRun' }

export function maaUpdateFields(): Field[] {
  return [
    { key: 'autoUpdate', label: '运行前更新项目', kind: 'select', default: 'BeforeRun', options: [{ label: '不更新', value: 'Off' }, { label: '每次运行前更新', value: 'BeforeRun' }],
      hint: '只对 MaaFramework 项目管理里的托管副本生效，需要安装项目管理插件。更新失败时沿用当前版本。' },
    { key: 'updateSource', label: '更新源', kind: 'select', default: 'github', visibleWhen: visible, options: [{ label: 'GitHub', value: 'github' }, { label: 'Mirror酱（需要 CDK）', value: 'mirrorchyan' }] },
    { key: 'updateChannel', label: '更新通道', kind: 'select', default: 'stable', visibleWhen: visible, options: [{ label: '稳定版', value: 'stable' }, { label: '测试版', value: 'beta' }] },
    { key: 'updatePackageMode', label: '更新方式', kind: 'select', default: 'full', visibleWhen: visible, options: [{ label: '完整包', value: 'full' }, { label: '增量包（不可用时自动改用完整包）', value: 'incremental' }] },
    { key: 'mirrorCdk', label: 'Mirror酱 CDK', kind: 'password', visibleWhen: { and: [visible, { key: 'updateSource', equals: 'mirrorchyan' }] }, hint: '已保存的内容不会回显，留空表示保持不变。' },
    { key: 'updateProxy', label: '更新代理地址（可选）', visibleWhen: visible, maxLength: 2048,
      pattern: String.raw`\s*[hH][tT][tT][pP][sS]?://[^\s/]+(?::\d+)?/?\s*`, patternHint: '形如 http://127.0.0.1:7890', hint: '形如 http://127.0.0.1:7890，仅用于更新请求。' },
  ]
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, label: string): T => {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw new Error(`${label}无效`)
  return value as T
}

/** Validates the update fields. The host seals the CDK before this runs, so only its sealed value passes through. */
export function prepareMaaUpdate(input: Input): Input {
  const proxy = typeof input.updateProxy === 'string' ? input.updateProxy.trim() : ''
  if (proxy && !/^https?:\/\/[^\s/]+(?::\d+)?\/?$/iu.test(proxy)) throw new Error('更新代理地址应形如 http://127.0.0.1:7890')
  return {
    autoUpdate: pick(input.autoUpdate, ['Off', 'BeforeRun'] as const, 'BeforeRun', '更新时机'),
    updateSource: pick(input.updateSource, ['github', 'mirrorchyan'] as const, 'github', '更新源'),
    updateChannel: pick(input.updateChannel, ['stable', 'beta'] as const, 'stable', '更新通道'),
    updatePackageMode: pick(input.updatePackageMode, ['full', 'incremental'] as const, 'full', '更新方式'),
    updateProxy: proxy || undefined, mirrorCdk: isSealed(input.mirrorCdk) ? input.mirrorCdk : undefined,
  }
}

/** The CDK comes from the run's credentials, which also mask it in everything the run logs. */
export async function updateBeforeRun(config: Input, options: Pick<RunOptions, 'log' | 'signal' | 'credentials'>) {
  const { log, signal, credentials } = options
  if (config.autoUpdate === 'Off') return
  const service = maaServices.projects
  const projectPath = typeof config.projectPath === 'string' ? config.projectPath.trim() : ''
  if (!service || !projectPath) return
  let managed = false
  try { managed = !!await readManagedProject(resolve(projectPath)) } catch { return }
  if (!managed) return
  let cdk: string | undefined
  if (isSealed(config.mirrorCdk)) {
    if (!credentials) throw new Error('当前 AUTO-MAS 版本过旧，无法读取已保存的 Mirror酱 CDK，请先更新 AUTO-MAS')
    cdk = await credentials.reveal('mirrorCdk').catch(() => {
      log('无法读取已保存的 Mirror酱 CDK，请重新填写')
      return undefined
    })
  }
  try {
    const source = pick(config.updateSource, ['github', 'mirrorchyan'] as const, 'github', '更新源')
    const result = await service.update(resolve(projectPath), { source, channel: pick(config.updateChannel, ['stable', 'beta'] as const, 'stable', '更新通道'),
      packageMode: pick(config.updatePackageMode, ['full', 'incremental'] as const, 'full', '更新方式'), cdk,
      proxy: typeof config.updateProxy === 'string' && config.updateProxy ? config.updateProxy : undefined, signal })
    if (result.updated) log(`项目已更新：${result.from ?? '未知版本'} -> ${result.to ?? '最新'}${result.packageType ? `（${result.packageType === 'incremental' ? '增量包' : '完整包'}）` : ''}`)
    else log(`项目无需更新${result.reason ? `：${result.reason}` : ''}`)
    if (result.cdkProblem) log(`Mirror酱 CDK 问题：${result.cdkProblem}`)
  } catch (error) {
    signal.throwIfAborted()
    log(`项目更新失败，沿用当前版本：${error instanceof Error ? error.message : String(error)}`.slice(0, 500))
  }
}
