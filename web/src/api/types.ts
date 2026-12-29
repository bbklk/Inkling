/**
 * Browser-side view of the contract.
 *
 * `contracts/index.ts` is owned by the API. The interfaces below add fields the
 * live API already returns on top of it. Every addition is optional, so a server
 * that only implements the published type file still satisfies these types and
 * each screen has to cope with the field being absent.
 */
import type * as C from '@contract'

export type { Activity, Bar, Condition, Credentials, Health, Mode, Money, Plan, Portfolio, Preview, Readiness, Session, User, UTC } from '@contract'

export interface Idea extends C.Idea {
  answers?: Record<string, string>
  quote?: C.Money
  created_at?: C.UTC
}

export interface Strategy extends C.Strategy {
  created_at?: C.UTC
  cloid?: string
  last_check?: LastCheck | null
  diff?: Partial<Record<keyof C.Plan, [unknown, unknown]>>
  /** On a version that was just saved: what turned the request into this plan. */
  edit_source?: 'Agno' | 'Rules' | 'Restore' | 'Patch'
}

export interface LastCheck { time: C.UTC; price: C.Money; market_time?: C.UTC; reference: C.Money }

export interface Backtest extends C.Backtest {
  symbol?: string
  interval?: string
  days?: number
  sample_size?: number
  initial_capital?: C.Money
  final_value?: C.Money
  trade_count?: number
  trading_costs?: C.Money
  time_in_market_pct?: number
  benchmark_return_pct?: number
  win_rate_pct?: number | null
  best_trade?: C.Money | null
  worst_trade?: C.Money | null
  day_index?: Record<string, number>
  /** Exact UTC opens per day. Requested from the API; estimated from the curve until it ships. */
  day_open?: Record<string, number>
  best_day?: string
  worst_day?: string
  drawdown_time?: C.UTC
}

export interface Proposal {
  title: string
  rationale: string
  plan: C.Plan
  market_listed?: boolean
  testnet_enabled?: boolean
  coverage?: [C.UTC, C.UTC]
  source?: string
}

export interface NewsItem { title?: string; source?: string; url?: string; published_at?: C.UTC; summary?: string }

export interface Research {
  request_id: string
  assets: Proposal[]
  news: NewsItem[]
  /** Absent on older servers; 'unavailable' means the news could not be read, not that there is none. */
  news_status?: 'available' | 'unavailable'
  holdings: unknown[]
  analysis?: C.Analysis | null
  portfolio_context?: C.PortfolioContext | null
}

export interface StrategyList { request_id: string; strategies: Strategy[] }

export interface StrategyBundle { strategy: Strategy; versions: Strategy[]; backtest: Backtest | null }

export interface Fill {
  oid: string
  trade_id?: string
  cloid?: string
  time: C.UTC
  price: C.Money
  quantity: string
  fee: C.Money
  strategy_id: string
  version: number
  symbol: string
  mode: C.Mode
  side: 'buy' | 'sell'
}

export interface Order {
  cloid: string
  strategy_id: string
  version: number
  mode: C.Mode
  side: 'buy' | 'sell'
  symbol: string
  amount: C.Money
  quantity: string | null
  expiry: C.UTC | null
  reduce_only: boolean
  status: string
  time: C.UTC
  reason: string
  /** Present while an order whose outcome was unknown is being checked against the venue. */
  reconciliation_started_at?: C.UTC | null
  last_checked_at?: C.UTC | null
  reconciliation_alerted_at?: C.UTC | null
  reconciliation_resolved_at?: C.UTC | null
  manual_review_requested_at?: C.UTC | null
  reconciliation_reason?: string | null
  reconciliation_source?: string | null
  reconciliation_checks?: Record<string, string> | null
}

export interface Position {
  open: boolean
  strategy_id: string
  version: number
  mode: C.Mode
  side: 'buy' | 'sell'
  symbol: string
  quantity: string
  price: C.Money
  opened_at: C.UTC
  mark?: C.Money
  unrealized?: C.Money
  market_time?: C.UTC
}

export interface Account { mode: C.Mode; cash: C.Money; fees: C.Money; realized: C.Money }

export interface PortfolioView { accounts: Account[]; positions: Position[]; fills: Fill[]; orders: Order[] }

export interface Home extends C.Session {
  profile: Record<string, unknown>
  portfolio: PortfolioView
  ideas: Idea[]
  strategies: Strategy[]
  since_last_visit: C.Activity[]
  /** The newest event included above; acknowledging it marks them as seen. */
  since_last_visit_cursor?: number
}

export interface Explanation {
  request_id: string
  strategy_id: string
  version: number
  status: string
  reason: string
  entry: C.Condition
  last_check: LastCheck | null
  events: C.Activity[]
  fills: Fill[]
  analysis?: C.Analysis | null
  /** What the answer rests on: the rule, the version, the replay window and what has actually happened. */
  evidence?: C.WhyEvidence | null
  summary: string
}

export interface ActivityPage { events: C.Activity[] }
