import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { Analysis } from '@contract'
import { ApiError, get, post } from './client'
import { keys } from './queries'
import type { Idea, Research, Strategy, StrategyBundle, StrategyList } from './types'
import type { IdeaReplay } from '@/lib/ideas'
import { newId } from '@/lib/format'
import { supersedes } from '@/lib/ideasJourney'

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

/** What is sent for one answer. A retry sends the same body again; a different answer gets a new one. */
export interface AnswerBody { request_id: string; field: string; answer: string; expected_revision?: number }

const revisionOf = (client: QueryClient, id: string) => client.getQueryData<IdeaDetail>(keys.idea(id))?.idea_revision

/** The body for a new answer, tied to the revision of the idea the reader is looking at when the server counts revisions. */
export function answerBody(client: QueryClient, id: string, field: string, answer: string): AnswerBody {
  const revision = revisionOf(client, id)
  return { request_id: newId(), field, answer, ...(typeof revision === 'number' ? { expected_revision: revision } : {}) }
}

/** Puts an idea the server returned on screen, unless what is shown is already newer. The strategies already known stay. */
function showIdea(client: QueryClient, id: string, idea: Idea): boolean {
  let shown = false
  client.setQueryData<IdeaDetail>(keys.idea(id), (old) => {
    if (!supersedes(idea, old)) return old
    shown = true
    return { ...idea, strategies: old?.strategies }
  })
  return shown
}

/** Reads the idea again from the server, for when it turns out to have changed somewhere else. */
export const rereadIdea = (client: QueryClient, id: string) =>
  client.fetchQuery({ queryKey: keys.idea(id), queryFn: () => get<IdeaDetail>(`/api/ideas/${id}`), staleTime: 0 })

const sent = new Map<string, number>()

/**
 * Sends one answer and shows the idea the server returns. Only the reply to the latest answer sent
 * for an idea is shown, and never an older revision over a newer one, so a slow reply cannot paint
 * over a later one. Returns the server's reply, whether or not it was the one put on screen.
 */
export async function sendAnswer(client: QueryClient, id: string, body: AnswerBody): Promise<Idea> {
  const turn = (sent.get(id) ?? 0) + 1
  sent.set(id, turn)
  const idea = await post<Idea>(`/api/ideas/${id}/answers`, body)
  void client.invalidateQueries({ queryKey: keys.home })
  if (sent.get(id) === turn) showIdea(client, id, idea)
  return idea
}

/** Saves one answer. The server validates it on its own and refuses with a message when it cannot be used. */
export function useAnswerIdea(id: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { field: string; answer: string }) => post<Idea>(`/api/ideas/${id}/answers`, answerBody(client, id, input.field, input.answer)),
    onSuccess: (idea) => {
      // The answer response is the idea without its strategies: the ones already known stay.
      showIdea(client, id, idea)
      void client.invalidateQueries({ queryKey: keys.home })
    },
    // The idea changed somewhere else: what is shown is read again, and the reader answers what is really open.
    onError: (error) => { if (error instanceof ApiError && error.status === 409) void rereadIdea(client, id).catch(() => undefined) },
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
      const revision = revisionOf(client, id)
      let list: StrategyList
      try {
        list = await post<StrategyList>(`/api/ideas/${id}/strategies`, { request_id: requestId, ...(typeof revision === 'number' ? { expected_revision: revision } : {}) })
      } catch (error) {
        // The idea moved on somewhere else. It is read again, so the next attempt is made for what it is now.
        if (error instanceof ApiError && error.status === 409) void rereadIdea(client, id).catch(() => undefined)
        throw error
      }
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
