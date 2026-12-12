import { resolve } from 'node:path'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import { readManagedProject } from './managed-project-path.ts'
import { isSecretToken, redact, revealValue, sealValue } from './secrets.ts'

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
    { key: 'mirrorCdk', label: 'Mirror酱 CDK', kind: 'password', visibleWhen: visible, hint: '已保存的内容不会回显，留空表示保持不变。' },
    { key: 'clearMirrorCdk', label: '清除已保存的 Mirror酱 CDK', kind: 'boolean', visibleWhen: visible },
    { key: 'updateProxy', label: '更新代理地址（可选）', visibleWhen: visible, hint: '形如 http://127.0.0.1:7890，仅用于更新请求。' },
  ]
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, label: string): T => {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw new Error(`${label}无效`)
  return value as T
}

/** Validates the update fields and keeps the CDK sealed. Plain text never reaches the saved configuration. */
export async function prepareMaaUpdate(files: PluginFiles | undefined, input: Input, previous?: Input): Promise<Input> {
  const proxy = typeof input.updateProxy === 'string' ? input.updateProxy.trim() : ''
  if (proxy && !/^https?:\/\/[^\s/]+(?::\d+)?\/?$/iu.test(proxy)) throw new Error('更新代理地址应形如 http://127.0.0.1:7890')
  const raw = typeof input.mirrorCdk === 'string' ? input.mirrorCdk.trim() : ''
  if (raw && (raw.length > 256 || /[\s\u0000-\u001f]/u.test(raw))) throw new Error('Mirror酱 CDK 格式无效')
  let secret: string | undefined = isSecretToken(previous?.mirrorCdkSecret) ? previous.mirrorCdkSecret : isSecretToken(input.mirrorCdkSecret) ? input.mirrorCdkSecret : undefined
  if (input.clearMirrorCdk === true) secret = undefined
  else if (raw) {
    if (!files) throw new Error('无法保存 Mirror酱 CDK')
    secret = await sealValue(files, raw)
  }
  return {
    autoUpdate: pick(input.autoUpdate, ['Off', 'BeforeRun'] as const, 'BeforeRun', '更新时机'),
    updateSource: pick(input.updateSource, ['github', 'mirrorchyan'] as const, 'github', '更新源'),
    updateChannel: pick(input.updateChannel, ['stable', 'beta'] as const, 'stable', '更新通道'),
    updatePackageMode: pick(input.updatePackageMode, ['full', 'incremental'] as const, 'full', '更新方式'),
    updateProxy: proxy || undefined, mirrorCdkSecret: secret,
  }
}

export async function updateBeforeRun(files: PluginFiles, config: Input, log: (line: string) => void, signal: AbortSignal) {
  if (config.autoUpdate === 'Off') return
  const service = maaServices.projects
  const projectPath = typeof config.projectPath === 'string' ? config.projectPath.trim() : ''
  if (!service || !projectPath) return
  let managed = false
  try { managed = !!await readManagedProject(resolve(projectPath)) } catch { return }
  if (!managed) return
  const cdk = await revealValue(files, config.mirrorCdkSecret).catch(() => undefined)
  const secrets = new Set(cdk ? [cdk] : [])
  const say = (line: string) => log(redact(line, secrets))
  try {
    const source = pick(config.updateSource, ['github', 'mirrorchyan'] as const, 'github', '更新源')
    const result = await service.update(resolve(projectPath), { source, channel: pick(config.updateChannel, ['stable', 'beta'] as const, 'stable', '更新通道'),
      packageMode: pick(config.updatePackageMode, ['full', 'incremental'] as const, 'full', '更新方式'), cdk,
      proxy: typeof config.updateProxy === 'string' && config.updateProxy ? config.updateProxy : undefined, signal })
    if (result.updated) say(`项目已更新：${result.from ?? '未知版本'} -> ${result.to ?? '最新'}${result.packageType ? `（${result.packageType === 'incremental' ? '增量包' : '完整包'}）` : ''}`)
    else say(`项目无需更新${result.reason ? `：${result.reason}` : ''}`)
    if (result.cdkProblem) say(`Mirror酱 CDK 问题：${result.cdkProblem}`)
  } catch (error) {
    signal.throwIfAborted()
    say(`项目更新失败，沿用当前版本：${error instanceof Error ? error.message : String(error)}`.slice(0, 500))
  }
}
