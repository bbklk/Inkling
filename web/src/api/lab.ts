/**
 * The three "challenge this strategy" endpoints. Each takes a strategy version and
 * answers with a replay or a hypothetical, never a trade.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, post } from './client'
import { keys, saveVersion } from './queries'
import type { Money, Plan, UTC } from './types'
import { newId } from '@/lib/format'

export interface LabRef { strategy_id: string; version: number }
interface Echo extends LabRef { request_id: string }

export interface EquityPoint { time: UTC; as_of: UTC; price: number; equity: Money; benchmark: Money }

/** One rule replayed over the last 30 days inside the same test account. */
export interface Comparison {
  /** Points of the whole test account, not of the amount the rule puts in. */
  total_return_pct: number
  profit_loss: Money
  /** Largest fall from a high, in points of the whole test account. */
  max_drawdown_pct: number
  trade_count: number
  data_version: string
  curve: EquityPoint[]
}

/** The map keeps the server's order: the current plan first, then its alternatives. */
export interface CompareResponse extends Echo { comparisons: Record<string, Comparison> }

export interface StressScenario { change_pct: number; profit_loss: Money; half_allocation: Money }
export interface StressResponse extends Echo { label: string; scenarios: StressScenario[] }

export interface CouncilView {
  investor: string
  lens: string
  question: string
  review: string
  suggested_patch: Partial<Plan>
  /** How the text was produced, as the contract's `Analysis.source` names it. Newer servers only. */
  source?: string
  /** What this lens would look into next. Newer servers only. */
  checks?: string[]
  /** The weak spot of the lens itself. Newer servers only. */
  counterargument?: string
  /** Public material the lens is drawn from. Newer servers only. */
  sources?: { title: string; url: string }[]
}
export interface CouncilResponse extends Echo { label: string; views: CouncilView[] }

type Kind = 'compare' | 'stress' | 'council'

export const labKeys = {
  all: (id: string) => ['lab', id] as const,
  one: (kind: Kind, ref: LabRef) => ['lab', ref.strategy_id, kind, ref.version] as const,
}

const retry = (count: number, error: unknown) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

function useLab<T extends Echo>(kind: Kind, ref: LabRef, enabled: boolean) {
  const client = useQueryClient()
  return useQuery({
    queryKey: labKeys.one(kind, ref),
    enabled,
    retry,
    // The answer for one version only changes when the replay window rolls over at midnight UTC.
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const request_id = newId()
      try {
        const answer = await post<T>(`/api/strategies/${ref.strategy_id}/${kind}`, { request_id, ...ref }, { signal })
        if (answer.request_id !== request_id || answer.version !== ref.version) {
          throw new ApiError(409, null, 'This answer belongs to another version of the plan.')
        }
        return answer
      } catch (error) {
        // The version moved somewhere else: fetch the latest, which re-keys every question on this page.
        if (error instanceof ApiError && error.status === 409) void client.invalidateQueries({ queryKey: keys.strategy(ref.strategy_id) })
        throw error
      }
    },
  })
}

export const useCompare = (ref: LabRef, enabled = true) => useLab<CompareResponse>('compare', ref, enabled)
export const useStress = (ref: LabRef, enabled = true) => useLab<StressResponse>('stress', ref, enabled)
export const useCouncil = (ref: LabRef, enabled = true) => useLab<CouncilResponse>('council', ref, enabled)

/** Saves a suggested change as the next version of a draft. The caller decides where to go afterwards. */
export function useTryChange(strategyId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { version: number; patch: Partial<Plan> }) =>
      saveVersion({ strategy_id: strategyId, version: input.version, patch: input.patch, request_id: newId() }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: keys.strategy(strategyId) })
      void client.invalidateQueries({ queryKey: keys.home })
    },
  })
}
