import type { StrategyBundle } from '@/api/types'

export interface RunningProps {
  /** Latest strategy, all versions and the last replay, straight from GET /api/strategies/{id}. */
  bundle: StrategyBundle
}

export function Running(_props: RunningProps) {
  return <p className="quiet">The status view is being built.</p>
}
