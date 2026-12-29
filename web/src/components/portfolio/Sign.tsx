import { useMemo } from 'react'
import type { Backtest, Strategy } from '@/api/types'
import { Signature } from '@/components/Signature'
import { signFor } from '@/lib/portfolio'

/** A strategy as the page knows it: its latest state, and its replay once that has been read. */
export interface Known {
  strategy: Strategy
  /** Undefined until the strategy's own record has been read; null when it has no replay. */
  backtest: Backtest | null | undefined
}

/**
 * A strategy's signature beside its name: the emblem made from its rule and its replay, the same
 * stroke its own page carries. It is in ink because every strategy listed here was confirmed.
 * It is an emblem, not price data, and says nothing a screen reader needs: the name is next to it.
 * The place is kept while the strategy's record is on its way, so nothing shifts when it arrives.
 */
export function Sign({ known }: { known: Known | undefined }) {
  const strategy = known?.strategy
  const backtest = known?.backtest
  const spec = useMemo(
    () => (strategy && backtest !== undefined ? signFor(strategy, backtest) : null),
    // The plan a version was confirmed with never changes, so the stroke is made once per version and replay.
    [strategy?.strategy_id, strategy?.version, strategy?.confirmation?.confirmed_at, backtest], // eslint-disable-line react-hooks/exhaustive-deps
  )
  return <span className="pf-sign" aria-hidden="true">{spec && <Signature spec={spec} matter="ink" />}</span>
}
