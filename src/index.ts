import { adapterFeature, runtimeAdapters } from './shared/adapters.ts'
import type { Feature, FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { registerMaaChoices } from './shared/maa/form-options.ts'

export default function createFeature(_runtime: FeatureRuntime, id: string): Feature {
  const adapter = runtimeAdapters.find(adapter => adapter.id === id)
  if (!adapter) throw new Error(`Unknown runtime adapter: ${id}`)
  return adapterFeature(adapter, id === 'maafw' ? { icon: new URL('./assets/maafw.png', import.meta.url), apply(ctx) { registerMaaChoices(ctx, id) } } : undefined)
}
