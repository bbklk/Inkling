import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { WelcomeReplay as ContractReplay } from '@contract'
import { ApiError, get } from './client'
import { keys } from './queries'

/**
 * The public replay: the product's own rule, run by the server's simulator on real bars.
 * The contract has no staleness flag for it yet; these two are read if the server ever sends them.
 */
export interface WelcomeReplay extends ContractReplay {
  stale?: boolean | null
  fallback_reason?: string | null
}

export interface WelcomeQuery { symbol: 'ETH' | 'BTC'; days: number; dropPct: number; exitMinutes: number }

const retry = (count: number, error: unknown) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

/**
 * One request per settled rule. The key starts with the preview key so the picture survives
 * signing in and out. While a new rule loads, the previous answer stays on screen; an answer
 * to an older rule only fills its own cache entry and is never shown as the current one.
 */
export const useWelcomeReplay = ({ symbol, days, dropPct, exitMinutes }: WelcomeQuery) =>
  useQuery({
    queryKey: [...keys.preview, 'replay', symbol, days, dropPct, exitMinutes] as const,
    queryFn: ({ signal }) =>
      get<WelcomeReplay>(`/api/preview/replay?symbol=${symbol}&days=${days}&drop_pct=${dropPct}&exit_minutes=${exitMinutes}`, { signal }),
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    retry,
  })
