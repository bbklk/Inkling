/**
 * The three "challenge this strategy" endpoints. Each takes a strategy version and
 * answers with a replay or a hypothetical, never a trade. The reasoning, the alternatives
 * and the suggested changes all come from the server; this page only renders them.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type * as C from '@contract'
import { ApiError, post } from './client'
import { keys, saveVersion } from './queries'
import { newId } from '@/lib/format'

export type { Analysis, CouncilResponse, CouncilView, Improvement, PlanPatch, StressScenario, SuggestedPatch } from '@contract'

export interface LabRef { strategy_id: string; version: number }

/**
 * One rule replayed over the same window inside the same test account, with the patch that
 * would turn the current plan into it.
 */
export type Comparison = C.VariantReplay

/** The map keeps the server's order: the current plan first, then its alternatives. */
export type CompareResponse = C.CompareResponse

/** The reader's own test portfolio as the server summarises it, when a stress answer carries one. */
export type PortfolioContext = C.PortfolioContext

export interface StressResponse extends C.StressResponse { portfolio_context?: PortfolioContext | null }

type Kind = 'compare' | 'stress' | 'council'

export const labKeys = {
  all: (id: string) => ['lab', id] as const,
  one: (kind: Kind, ref: LabRef) => ['lab', ref.strategy_id, kind, ref.version] as const,
}

const retry = (count: number, error: unknown) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

function useLab<T extends C.VersionRequest>(kind: Kind, ref: LabRef, enabled: boolean) {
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
export const useCouncil = (ref: LabRef, enabled = true) => useLab<C.CouncilResponse>('council', ref, enabled)

/**
 * Saves a change the server suggested as the next version of a draft. The patch goes out exactly
 * as the server sent it. The caller decides where to go afterwards.
 */
export function useTryChange(strategyId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { version: number; patch: C.PlanPatch }) =>
      saveVersion({ strategy_id: strategyId, version: input.version, patch: input.patch, request_id: newId() }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: keys.strategy(strategyId) })
      void client.invalidateQueries({ queryKey: keys.home })
    },
  })
}
