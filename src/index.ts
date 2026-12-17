import { adapterFeature, createMaaAdapter } from './shared/adapters.ts'
import type { Feature, FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { registerMaaTaskQueue } from './shared/maa/form-options.ts'

export default function createFeature({ files }: FeatureRuntime, id: string): Feature {
  if (id !== 'maafw') throw new Error(`Unknown runtime adapter: ${id}`)
  return adapterFeature(createMaaAdapter(files.forPlugin(id)), { icon: new URL('./assets/maafw.png', import.meta.url), apply(ctx) { registerMaaTaskQueue(ctx, id) } })
}
