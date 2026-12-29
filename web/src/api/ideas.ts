import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Analysis } from '@contract'
import { ApiError, get, post } from './client'
import { keys } from './queries'
import type { Idea, Research, Strategy, StrategyBundle, StrategyList } from './types'
import type { IdeaReplay } from '@/lib/ideas'
import { newId } from '@/lib/format'

/** An idea as `GET /api/ideas/{id}` returns it: with the strategies the server links to it. */
export interface IdeaDetail extends Idea { strategies?: Strategy[] }

export interface IdeaResearch extends Research { analysis?: Analysis | null }

const retry = (count: number, error: Error) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

/**
 * One saved idea with its answers, its open question and its strategies. Creating an idea puts it
 * under the same key, so its page opens at once and the first request is skipped while that copy is fresh.
 */
export const useIdea = (id: string) =>
  useQuery({ queryKey: keys.idea(id), queryFn: () => get<IdeaDetail>(`/api/ideas/${id}`), staleTime: 5_000, retry })

/** Saves one answer. The server validates it on its own and refuses with a message when it cannot be used. */
export function useAnswerIdea(id: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { field: string; answer: string }) => post<Idea>(`/api/ideas/${id}/answers`, { request_id: newId(), ...input }),
    onSuccess: (idea) => {
      // The answer response is the idea without its strategies: the ones already known stay.
      client.setQueryData<IdeaDetail>(keys.idea(id), (old) => ({ ...idea, strategies: old?.strategies }))
      void client.invalidateQueries({ queryKey: keys.home })
    },
  })
}

/** What can be traded for this idea and which prices exist. Stored per idea on the server; asking again is safe. */
export const useIdeaResearch = (id: string, inputs: string, enabled: boolean) =>
  useQuery({
    queryKey: ['idea-research', id, inputs] as const,
    enabled,
    retry,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    queryFn: () => post<IdeaResearch>(`/api/ideas/${id}/research`, { request_id: newId() }),
  })

/**
 * The strategies proposed for an idea. `requestId` is stable for the idea, its answers and the
 * investor, and the server returns the strategies it already wrote for an id it has seen, so
 * asking again never writes a second set. null means: do not ask.
 */
export function useProposals(id: string, requestId: string | null) {
  const client = useQueryClient()
  return useQuery({
    queryKey: ['idea-proposals', id, requestId] as const,
    enabled: requestId !== null,
    retry,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const list = await post<StrategyList>(`/api/ideas/${id}/strategies`, { request_id: requestId })
      void client.invalidateQueries({ queryKey: keys.home })
      void client.invalidateQueries({ queryKey: keys.idea(id), exact: true })
      return list.strategies
    },
  })
}

export interface ComparedStrategy { strategy_id: string; version: number }

/**
 * The same 30 completed UTC days replayed for every candidate. Without `strategies` the server
 * compares the provisional candidates for the answers given so far and saves nothing; with them it
 * compares those written strategies as they stand. Neither is the replay needed to start a strategy.
 * While new figures load the previous ones stay on screen, so a figure moves to its new value.
 */
export const useIdeaComparison = (id: string, of: { inputs: string; strategies?: ComparedStrategy[] }, enabled: boolean) =>
  useQuery({
    queryKey: ['idea-comparison', id, of.inputs, (of.strategies ?? []).map((s) => `${s.strategy_id}:${s.version}`).join(',')] as const,
    enabled,
    retry,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    queryFn: () =>
      post<IdeaReplay>(`/api/ideas/${id}/comparison`, {
        request_id: newId(),
        ...(of.strategies?.length ? { strategy_ids: of.strategies.map((s) => s.strategy_id) } : {}),
      }),
  })

/** The strategy as its own page will ask for it, so that page can draw at once when a proposal is opened. */
export const strategyQuery = (id: string) => ({
  queryKey: keys.strategy(id),
  queryFn: () => get<StrategyBundle>(`/api/strategies/${id}`),
  staleTime: 2_000,
})
