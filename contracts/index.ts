export type Money = string
export type UTC = number
export type Mode = 'Simulation' | 'Testnet' | 'Watch'
export interface Health { status: 'ok'; version: string; contract: string; time: UTC }
export interface Bar { time: UTC; open: number; high: number; low: number; close: number; volume: number }
export interface PreviewQuery {symbol?: 'ETH' | 'BTC'; days?: number}
export interface Preview {
  symbol: 'ETH' | 'BTC'
  days: number
  start: UTC
  end: UTC
  price: Money
  as_of: UTC
  source: string
  stale: boolean
  fallback_reason: string | null
  interval: '15m' | '1h'
  bars: Bar[]
}
export interface Credentials {username: string; password: string}
export interface User {id: string; username: string}
export interface Session {user: User; csrf_token: string}
export type InvestorName = 'Warren Buffett' | 'Charlie Munger' | 'Ray Dalio' | 'George Soros' | 'Peter Lynch' | 'Jim Simons' | 'Cathie Wood' | 'Custom'
export interface InvestorSource {title: string; url: string}
export interface Investor {investor: InvestorName; description: string; question: string; indicators: string[]; horizon: string; sources: InvestorSource[]}
export interface Analysis extends Omit<Investor, 'description'> {
  source: 'Rules' | 'Agno'
  lens: string
  summary: string
  checks: string[]
  counterargument: string
}
export interface InvestorProfile extends Record<string, unknown> {investor?: InvestorName | null; philosophy?: string | null}
export interface IdeaInput {text: string; request_id: string}
export interface Question {field: string; question: string; options: string[]}
export interface Idea {analysis?: Analysis | null; idea_id: string; request_id: string; text: string; intent: string; understood: Record<string,unknown>; question: Question | null; answers?: Record<string,string>; quote?: Money|null; created_at?: UTC}
export interface VersionRequest {request_id: string; strategy_id: string; version: number}
export interface Activation extends VersionRequest {confirmed_version: number; idempotency_key: string}
export interface Readiness {ready: boolean; reason_code: 'READY'|'CONFIG_PENDING'|'AUTH_INVALID'|'LEVERAGE_PENDING'|'INSUFFICIENT_MARGIN'|'VENUE_UNAVAILABLE'; leverage: number|null; checked_at: UTC}
export interface Activity {cursor: number; time: UTC; type: string; strategy_id?: string; version?: number; [field: string]: unknown}
export interface Account { mode: Mode; cash: Money; fees: Money; realized: Money }
export interface Execution {
  strategy_id: string
  version: number
  mode: Mode
  side: 'buy' | 'sell'
  symbol: string
}
export interface Position extends Execution {
  open: boolean
  quantity: string
  price: Money
  opened_at: UTC
  mark?: Money
  unrealized?: Money
  market_time?: UTC
}
export interface Fill extends Execution {
  oid: string
  trade_id: string
  cloid: string
  time: UTC
  price: Money
  quantity: string
  fee: Money
}
export interface Order extends Execution {
  cloid: string
  amount: Money
  quantity: string | null
  expiry: UTC | null
  reduce_only: boolean
  status: string
  time: UTC
  reason: string
}
export interface Portfolio {accounts: Account[]; positions: Position[]; fills: Fill[]; orders: Order[]}
export interface Home extends Session {profile: InvestorProfile; portfolio: Portfolio; ideas: Idea[]; strategies: unknown[]; since_last_visit: Activity[]}
export interface Plan {symbol:string; side:'buy'|'sell'; amount:Money; mode:Mode; entry:Condition; basis:'utc_open'|'instruction'; reference:Money|null; reference_time:UTC|null; expires_at:UTC|null; exit_minutes:number; stop_pct:number|null; take_pct:number|null; installments:number; interval_days:number}
export interface Condition {op:'now'|'drop'|'below'|'above'|'rsi_below'|'rsi_recovery'|'bounce'|'above_sma'|'volume'|'breakout'|'friday'|'all'|'any'|'not'; value?:number; period?:number; children?:Condition[]}
export interface LastCheck {
  time: UTC
  price: Money
  market_time?: UTC
  reference: Money
  target?: Money
  distance_pct?: number
}
export interface Strategy extends VersionRequest {
  analysis?: Analysis | null
  original_idea: string
  thesis: string
  status: string
  plan: Plan
  assumptions: string[]
  data_sources: string[]
  confirmation: Activation | null
  execution_readiness: Readiness | null
  created_at?: UTC
  last_check?: LastCheck | null
  cloid?: string
  diff?: Partial<Record<keyof Plan, [unknown, unknown]>>
}
export interface DailyRange {date: string; open: number; low: number}
export interface Backtest extends VersionRequest {
  analysis?: Analysis | null
  label: string
  start: UTC
  end: UTC
  source: string
  data_version: string
  trigger_days: number
  trigger_dates: string[]
  daily_first_hits: {date: string; signal_time: UTC; reference: Money}[]
  replay_reference: {price: Money; time: UTC; proxy: boolean} | null
  curve: {time: UTC; as_of: UTC; price: number; equity: Money; benchmark: Money}[]
  trades: {time: UTC; signal_time: UTC; side: string; price: Money; quantity: string; fee: Money; reason: string}[]
  max_drawdown_pct: number
  total_return_pct: number
  profit_loss: Money
  assumptions: string[]
  execution_readiness: Readiness | null
  symbol?: string
  interval?: string
  days?: number
  sample_size?: number
  initial_capital?: Money
  final_value?: Money
  trade_count?: number
  trading_costs?: Money
  time_in_market_pct?: number
  benchmark_return_pct?: number
  win_rate_pct?: number | null
  best_trade?: Money | null
  worst_trade?: Money | null
  day_index?: Record<string,number>
  day_open?: Record<string,number>
  daily_ranges?: DailyRange[]
  best_day?: string
  worst_day?: string
  drawdown_time?: UTC
}
export interface Headline {title:string;source:string;url:string;published_at:UTC;topic:string}
export interface Post {id:string;creator:string;title:string;thesis?:string;version:number;fee_pct:string;plan:Plan;demo:boolean;created_at:UTC}
export interface Subscription {post_id:string;strategy_id:string;amount:Money;fee_pct:string;started_at:UTC;mode:'Simulation';activation_required:true}

export interface ComparisonRow {
  title: string
  rationale: string
  strategy_id: string | null
  version: number | null
  symbol: string
  mode: Mode
  amount: Money
  side: 'buy' | 'sell'
  entry: Condition
  error: string | null
  trigger_days?: number
  trade_count?: number
  total_return_pct?: number
  max_drawdown_pct?: number
  sample_size?: number
  source?: string
  data_version?: string
  profit_loss?: Money
  trading_costs?: Money
}
export interface IdeaComparison {
  request_id: string
  start: UTC
  end: UTC
  days: number
  rows: ComparisonRow[]
  analysis: Analysis | null
  exposure: {
    basis: string
    positions: number
    amount: Money
    scenarios: {drop_pct: number; loss: Money; half_loss: Money}[]
  } | null
}
