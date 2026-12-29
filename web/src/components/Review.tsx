import type { Backtest, Mode, Strategy } from '@/api/types'

export interface ReviewProps {
  /** The exact version the reader is about to agree to. */
  strategy: Strategy
  /** Latest replay for that same version, or null while it is still being computed. */
  backtest: Backtest | null
  /** True while an edit is being saved or replayed: confirming must wait for it. */
  busy: boolean
  /** Ask the server for a fresh readiness check (refetches the strategy). */
  onRecheck: () => void
  /** The reader chose to run somewhere else. This is an edit and creates a new version. */
  onChangeMode: (mode: Mode) => void
}

export function Review(_props: ReviewProps) {
  return <p className="quiet">The review step is being built.</p>
}
