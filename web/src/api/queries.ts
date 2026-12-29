import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ApiError, get, post, put, setCsrf } from './client'
import type {
  ActivityPage, Backtest, Credentials, Explanation, Health, Home, Idea, Plan, PortfolioView, Preview, Research,
  Session, Strategy, StrategyBundle, StrategyList,
} from './types'
import type { InvestorOverview, PersonaResponse } from '@contract'
import { newId } from '@/lib/format'
import { useSession } from '@/state/session'
import { adoptCatalogue } from '@/lib/persona'

export const keys = {
  health: ['health'] as const,
  preview: ['preview'] as const,
  home: ['home'] as const,
  portfolio: ['portfolio'] as const,
  activity: ['activity'] as const,
  strategy: (id: string) => ['strategy', id] as const,
  idea: (id: string) => ['idea', id] as const,
  investors: ['investors'] as const,
  persona: ['persona'] as const,
}

const retry = (count: number, error: unknown) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

export const useHealth = () => useQuery({ queryKey: keys.health, queryFn: () => get<Health>('/api/health'), staleTime: 60_000, retry })

/** Public prices for the welcome page. Without `days` the API returns the rolling last 24 hours. */
export const usePreview = (symbol: 'ETH' | 'BTC' = 'ETH', days?: number) =>
  useQuery({
    queryKey: [...keys.preview, symbol, days ?? 0],
    queryFn: () => get<Preview>(`/api/preview?symbol=${symbol}${days ? `&days=${days}` : ''}`),
    staleTime: 30_000,
    refetchInterval: days ? false : 60_000,
    placeholderData: keepPreviousData,
    retry,
  })

/** Doubles as the session check: 200 means signed in, 401 means guest. */
export function useHome(enabled = true) {
  return useQuery({
    queryKey: keys.home,
    enabled,
    retry,
    staleTime: 5_000,
    queryFn: async () => {
      try {
        const home = await get<Home>('/api/me/home', { quiet401: true })
        const session = useSession.getState()
        session.signIn(home.user)
        const last = home.since_last_visit.reduce((m, e) => Math.max(m, e.cursor ?? 0), 0)
        if (last) session.seedCursor(last)
        return home
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          useSession.getState().signOut()
          return null
        }
        throw error
      }
    },
  })
}

function enter(client: QueryClient, session: Session) {
  setCsrf(session.csrf_token)
  useSession.getState().signIn(session.user)
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'preview' && q.queryKey[0] !== 'health' })
}

export function useRegister() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (credentials: Credentials) => post<Session>('/api/auth/register', credentials, { quiet401: true }),
    onSuccess: (session) => enter(client, session),
  })
}

export function useLogin() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (credentials: Credentials) => post<Session>('/api/auth/login', credentials, { quiet401: true }),
    onSuccess: (session) => enter(client, session),
  })
}

export function useLogout() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => post<unknown>('/api/auth/logout', {}, { quiet401: true }),
    onSettled: () => {
      setCsrf(null)
      useSession.getState().signOut()
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'preview' && q.queryKey[0] !== 'health' })
    },
  })
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (body: { current_password: string; new_password: string }) => post<unknown>('/api/auth/change-password', body),
  })
}

export function useSaveProfile() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (profile: Record<string, unknown>) => put<unknown>('/api/me/profile', profile),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.persona })
      return client.invalidateQueries({ queryKey: keys.home })
    },
  })
}

/** The public catalogue of investor methods: stable id, full name, persona name (lens), question and sources. */
export const useInvestors = () =>
  useQuery({
    queryKey: keys.investors,
    // Wherever the catalogue is first read, the name lookups used by portraits and sayings learn its ids.
    queryFn: async () => {
      const list = await get<InvestorOverview[]>('/api/investors')
      adoptCatalogue(list)
      return list
    },
    staleTime: 3_600_000,
    retry,
  })

/** What the server derives from the stored profile: the chosen investor, a risk label, a first idea and why. */
export const usePersona = (enabled = true) =>
  useQuery({ queryKey: keys.persona, enabled, queryFn: () => get<PersonaResponse>('/api/me/persona'), staleTime: 30_000, retry })

/** Tells the server the reader has seen everything up to this event, so the next visit starts after it. */
export const acknowledgeVisit = (cursor: number) => post<{ cursor: number }>('/api/me/visit', { cursor })

// ── Ideas ───────────────────────────────────────────────────────────────────

export function useCreateIdea() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (text: string) => post<Idea>('/api/ideas', { text, request_id: newId() }),
    onSuccess: (idea) => {
      client.setQueryData(keys.idea(idea.idea_id), idea)
      void client.invalidateQueries({ queryKey: keys.home })
    },
  })
}

export function useAnswer(ideaId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { field: string; answer: string }) =>
      post<Idea>(`/api/ideas/${ideaId}/answers`, { request_id: newId(), ...input }),
    onSuccess: (idea) => {
      client.setQueryData(keys.idea(ideaId), idea)
      void client.invalidateQueries({ queryKey: keys.home })
    },
  })
}

export const useResearch = (ideaId: string) =>
  useMutation({ mutationFn: () => post<Research>(`/api/ideas/${ideaId}/research`, { request_id: newId() }) })

export function useProposeStrategies(ideaId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => post<StrategyList>(`/api/ideas/${ideaId}/strategies`, { request_id: newId() }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.home }),
  })
}

// ── Strategies ──────────────────────────────────────────────────────────────

export const useStrategy = (id: string) =>
  useQuery({ queryKey: keys.strategy(id), queryFn: () => get<StrategyBundle>(`/api/strategies/${id}`), retry, staleTime: 2_000 })

/** `request_id` is echoed back, so a caller can drop a response that a newer request has overtaken. */
type Ref = { strategy_id: string; version: number; request_id?: string }
const ref = (r: Ref) => ({ request_id: r.request_id ?? newId(), strategy_id: r.strategy_id, version: r.version })

export interface EditInput extends Ref { patch?: Partial<Plan>; instruction?: string; restore_version?: number }

export const saveVersion = (input: EditInput, signal?: AbortSignal) =>
  post<Strategy>(`/api/strategies/${input.strategy_id}/versions`, {
    ...ref(input),
    ...(input.patch ? { patch: input.patch } : {}),
    ...(input.instruction ? { instruction: input.instruction } : {}),
    ...(input.restore_version ? { restore_version: input.restore_version } : {}),
  }, { signal })

export const runBacktest = (input: Ref & { days?: number }, signal?: AbortSignal) =>
  post<Backtest>(`/api/strategies/${input.strategy_id}/backtest`, { ...ref(input), days: input.days ?? 30 }, { signal })

export interface ActivateInput extends Ref { idempotency_key: string }

export function useActivate() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: ActivateInput) =>
      post<Strategy>(`/api/strategies/${input.strategy_id}/activate`, {
        ...ref(input),
        confirmed_version: input.version,
        idempotency_key: input.idempotency_key,
      }),
    onSettled: (_d, _e, input) => {
      void client.invalidateQueries({ queryKey: keys.strategy(input.strategy_id) })
      void client.invalidateQueries({ queryKey: keys.home })
      void client.invalidateQueries({ queryKey: keys.portfolio })
    },
  })
}

export type StrategyAction = 'pause' | 'resume' | 'cancel' | 'close'

export function useStrategyAction() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: Ref & { action: StrategyAction }) =>
      post<Strategy>(`/api/strategies/${input.strategy_id}/${input.action}`, ref(input)),
    onSettled: (_d, _e, input) => {
      void client.invalidateQueries({ queryKey: keys.strategy(input.strategy_id) })
      void client.invalidateQueries({ queryKey: keys.home })
      void client.invalidateQueries({ queryKey: keys.portfolio })
    },
  })
}

export const useExplain = () =>
  useMutation({ mutationFn: (input: Ref) => post<Explanation>(`/api/strategies/${input.strategy_id}/explain`, ref(input)) })

// ── Portfolio and activity ──────────────────────────────────────────────────

export const usePortfolio = () =>
  useQuery({ queryKey: keys.portfolio, queryFn: () => get<PortfolioView>('/api/portfolio'), retry, staleTime: 3_000, refetchInterval: 20_000 })

export const useActivity = () =>
  useQuery({ queryKey: keys.activity, queryFn: () => get<ActivityPage>('/api/activity?after=0'), retry, staleTime: 3_000 })
