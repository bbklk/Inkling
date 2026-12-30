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
export type InvestorId = 'buffett' | 'munger' | 'dalio' | 'soros' | 'lynch' | 'simons' | 'wood' | 'custom'
export interface InvestorSource {title: string; url: string}
export interface Investor {id?: InvestorId; lens?: string; investor: InvestorName; description: string; question: string; indicators: string[]; horizon: string; sources: InvestorSource[]}
/** GET /api/investors. Profile updates still accept the full investor name. */
export interface InvestorOverview extends Investor {id: InvestorId; lens: string}
export interface Analysis extends Omit<Investor, 'description' | 'id'> {
  source: 'Rules' | 'Agno'
  lens: string
  summary: string
  checks: string[]
  counterargument: string
}
export interface InvestorProfile extends Record<string, unknown> {
  investor?: InvestorName | null
  philosophy?: string | null
  experience?: string | null
  assets?: string | null
  goal?: string | null
  reaction?: string | null
  cooldown_until?: UTC | null
}
export interface PersonaResponse {
  investor: InvestorName | null
  risk_label: string
  first_idea: string
  explanation: string
}
/** POST /api/me/visit accepts and returns this shape. */
export interface Visit {cursor: number}
export interface PasswordChange {current_password: string; new_password: string}
export interface LogoutResponse {ok: true}
export interface RequestId {request_id: string}
export interface IdeaInput {text: string; request_id: string}
export interface Question {field: string; question: string; options: string[]}
export interface PortfolioContext {
  mode: 'Simulation'
  cash: Money
  equity: Money
  net_exposure: Money
  gross_exposure: Money
  positions: number
  summary: string
}
export interface IdeaStep {
  step_id: string
  field: string
  question: Question | null
  answer: string
  revision: number
  valid: boolean
  invalidated_at_revision?: number | null
  reason?: string | null
}
export interface IdeaWrite extends RequestId {expected_revision?: number | null}
export interface Idea {idea_revision?: number; steps?: IdeaStep[]; quote_time?: UTC | null; quote_symbol?: string | null; quote_source?: string | null; portfolio_context?: PortfolioContext | null; analysis?: Analysis | null; idea_id: string; request_id: string; text: string; intent: string; understood: Record<string,unknown> & {testnet_eligible?: boolean; mode?: Mode | null}; question: Question | null; answers?: Record<string,string>; quote?: Money|null; created_at?: UTC}
export interface VersionRequest {request_id: string; strategy_id: string; version: number}
export interface Activation extends VersionRequest {confirmed_version: number; idempotency_key: string}
export interface Readiness {ready: boolean; max_order_amount?: Money | null; blocking_reason?: 'ENTRIES_PAUSED'|'WALLET_OCCUPIED'|'DAILY_LIMIT_REACHED' | null; reason_code: 'READY'|'CONFIG_PENDING'|'AUTH_INVALID'|'LEVERAGE_PENDING'|'INSUFFICIENT_MARGIN'|'VENUE_UNAVAILABLE'; leverage: number|null; checked_at: UTC}
export interface ExecutionEventFields {
  symbol?: string
  side?: 'buy' | 'sell'
  action?: string
  quantity?: Money
  price?: Money
  fee?: Money
  fill_count?: number
  reduce_only?: boolean
}
export interface Activity extends ExecutionEventFields {cursor: number; time: UTC; type: string; strategy_id?: string; version?: number; [field: string]: unknown}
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
  reconciliation_started_at?: UTC | null
  last_checked_at?: UTC | null
  reconciliation_alerted_at?: UTC | null
  reconciliation_resolved_at?: UTC | null
  manual_review_requested_at?: UTC | null
  reconciliation_reason?: string | null
  reconciliation_source?: string | null
  reconciliation_checks?: Record<string,string> | null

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
export interface ActivityResponse {events: Activity[]}
export interface Home extends Session {
  profile: InvestorProfile
  portfolio: Portfolio
  ideas: Idea[]
  strategies: unknown[]
  since_last_visit: Activity[]
  since_last_visit_cursor?: number
}
/** GET /api/me/home returns stored rows. Reading it does not acknowledge events. */
export interface HomeResponse extends Home {
  strategies: SavedStrategy[]
  since_last_visit_cursor: number
}
export interface Plan {symbol:string; side:'buy'|'sell'; amount:Money; mode:Mode; entry:Condition; basis:'utc_open'|'instruction'; reference:Money|null; reference_time:UTC|null; expires_at:UTC|null; exit_minutes:number; stop_pct:number|null; take_pct:number|null; installments:number; interval_days:number}
export interface Condition {op:'now'|'drop'|'below'|'above'|'rsi_below'|'rsi_above'|'rsi_recovery'|'bounce'|'above_sma'|'volume'|'breakout'|'friday'|'all'|'any'|'not'; value?:number; period?:number; children?:Condition[]}
export interface LastCheck {
  time: UTC
  price: Money
  market_time?: UTC
  reference: Money
  target?: Money
  distance_pct?: number
}
export interface Strategy extends VersionRequest {
  idea_revision?: number | null
  source_post_id?: string | null
  source_creator?: string | null
  source_demo?: boolean | null
  idea_id?: string
  analysis?: Analysis | null
  original_idea: string
  thesis: string
  status: string
  plan: Plan
  assumptions: string[]
  data_sources: string[]
  confirmation: (Activation & {user_id: string; confirmed_at: UTC; plan: Plan; leverage: number; replay?: {request_id: string; data_version: string; start: UTC; end: UTC; replay_version: number} | null}) | null
  execution_readiness: Readiness | null
  created_at?: UTC
  last_check?: LastCheck | null
  cloid?: string
  diff?: Partial<Record<keyof Plan, [unknown, unknown]>>
}
export interface DailyRange {date: string; open: number; low: number}
export interface ReplayCosts {
  return_scope?: 'isolated_replay' | null
  account_impact_usd?: Money | null
  account_impact_pp?: number | null
  allocation_usd?: Money | null
  portfolio_return_pct?: number | null
  entry_count?: number | null
  exit_count?: number | null
  round_trip_count?: number | null
  fill_count?: number | null
  position_status?: 'no_entry' | 'open' | 'closed' | null
  requested_hold_minutes?: number | null
  actual_hold_minutes?: number | null
  elapsed_hold_minutes?: number | null
  holding_rounded_up?: boolean | null
  holding_note?: string | null
  replay_entry_policy?: 'single_window' | 'daily_until_first_entry' | 'watch_only' | null
  no_entry_reason?: string | null
  replay_version?: number | null
  fees?: Money | null
  slippage?: Money | null
  closed_trade_count?: number | null
}
export interface ReplayMetrics extends ReplayCosts {
  profit_loss_exact?: Money | null
  allocation_return_pct?: number | null
  benchmark_price_return_pct?: number | null
}
export interface Backtest extends VersionRequest, ReplayMetrics {
  status?: string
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
  trades: {role?: 'entry' | 'exit' | null; time: UTC; signal_time: UTC; side: string; price: Money; quantity: string; fee: Money; reason: string}[]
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
export interface BriefResponse {news: Headline[]}

export interface ComparisonRow extends ReplayMetrics {
  benchmark_return_pct?: number | null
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
  trigger_days?: number | null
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
  portfolio_context?: PortfolioContext | null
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

// Public example. The daily signal uses the UTC open and the bar low.
export interface WelcomeQuery extends PreviewQuery {drop_pct?: number; exit_minutes?: 5 | 60 | 1440}
export interface WelcomeReplay extends ReplayMetrics {
  label: string
  source: string
  data_version: string
  symbol: Preview['symbol']
  days: number
  start: UTC
  end: UTC
  interval: '15m'
  sample_size: number
  mode: 'Simulation'
  execution_enabled: false
  side: 'buy'
  amount: Money
  basis: 'utc_open'
  drop_pct: number
  exit_minutes: 5 | 60 | 1440
  initial_capital: Money
  final_value: Money
  profit_loss: Money
  total_return_pct: number
  benchmark_return_pct: number
  max_drawdown_pct: number
  trading_costs: Money
  trade_count: number
  trades: Array<Backtest['trades'][number] & {side: 'buy' | 'sell'}>
  trigger_days: number
  trigger_dates: string[]
  daily_first_hits: Backtest['daily_first_hits']
  daily_ranges: DailyRange[]
  curve: Backtest['curve']
  assumptions: string[]
}

// Stored records do not carry the live request or venue readiness fields.
export type SavedStrategy = Omit<Strategy, 'request_id' | 'execution_readiness' | 'diff' | 'analysis'>
export type StrategyVersion = Omit<SavedStrategy, 'status' | 'last_check' | 'cloid'>
export interface IdeaDetailResponse extends Idea {strategies: SavedStrategy[]}
export interface AnswerInput extends IdeaWrite {field: string; answer: string}
export interface IdeaComparisonInput extends RequestId {strategy_ids?: string[]}
export interface ProposalsResponse extends RequestId {strategies: Strategy[]}
export interface ResearchAsset {
  title: string
  rationale: string
  plan: Plan
  market_listed: boolean | null
  testnet_enabled: boolean
  coverage: [UTC, UTC] | null
  source: string | null
}
export interface ResearchResponse extends RequestId {
  portfolio_context?: PortfolioContext | null
  assets: ResearchAsset[]
  news_status?: 'available' | 'unavailable'
  news: Headline[]
  holdings: Position[]
  analysis: Analysis | null
}
export type PlanPatch = Partial<Plan>
export interface EditRequest extends VersionRequest {
  patch?: PlanPatch
  instruction?: string
  restore_version?: number | null
}
export interface EditedStrategyResponse extends Strategy {edit_source?: 'Agno' | 'Rules' | 'Restore' | 'Patch'; diff: NonNullable<Strategy['diff']>}
export interface BacktestRequest extends VersionRequest {days?: number}
export interface StoredBacktest extends Omit<Backtest, 'execution_readiness' | 'analysis'> {days: number}
export interface StrategyDetailResponse {
  strategy: Strategy
  versions: StrategyVersion[]
  backtest: StoredBacktest | null
}
export interface ExplainRequest extends VersionRequest {question?: string | null}
export interface StrategyEvent extends ExecutionEventFields {
  cursor?: number
  time: UTC
  type: string
  strategy_id: string
  version?: number
  mode?: Mode
  reason?: string
  [field: string]: unknown
}
export interface WhyEvidence {
  question_kind: 'recommendation' | 'pending' | 'execution' | 'history'
  version: number
  mode: Mode
  symbol: string
  recommendation: string
  rule: string
  execution: string
  historical: {
    start: UTC
    end: UTC
    source: string
    trigger_days: number
    fill_count: number
    entry_count: number
    exit_count: number
    round_trip_count: number
    note: string
  } | null
  event_cursor: number | null
  fill_count: number
  last_check_time: UTC | null
}
export interface ExplanationResponse extends VersionRequest {
  evidence?: WhyEvidence | null
  status: string
  reason: string
  entry: Condition
  last_check: LastCheck | null
  events: StrategyEvent[]
  fills: Fill[]
  analysis: Analysis | null
  summary: string
}

// Strategy challenges. Suggested changes still require an explicit edit.
export interface SuggestedPatch {title: string; patch: PlanPatch}
export interface Improvement extends SuggestedPatch {reason: string}
export interface VariantReplay extends ReplayMetrics {
  trigger_days?: number | null
  total_return_pct: number
  profit_loss: Money
  max_drawdown_pct: number
  trade_count: number
  data_version: string
  curve: Backtest['curve']
  patch: PlanPatch
}
export interface CompareResponse extends VersionRequest {
  initial_capital: Money
  start: UTC
  end: UTC
  source: string
  comparisons: Record<string, VariantReplay>
  analysis: Analysis | null
  suggested_patches: SuggestedPatch[]
  change_my_mind: string
  improvements: Improvement[]
}
export type StrategyComparisonResponse = CompareResponse
export interface StressScenario {change_pct: number; profit_loss: Money; half_allocation: Money}
export interface StressResponse extends VersionRequest {
  label: string
  scenarios: StressScenario[]
  analysis: Analysis | null
  suggested_patches: SuggestedPatch[]
}
export interface CouncilView extends Analysis {
  review: string
  suggested_patch: PlanPatch | null
}
export interface CouncilResponse extends VersionRequest {label: string; views: CouncilView[]}

// Community
export interface ReplaySummary extends ReplayCosts {
  data_version?: string | null
  trigger_days?: number | null
  total_return_pct: number
  max_drawdown_pct: number
  source: string
  start: UTC
  end: UTC
  trade_count: number
  profit_loss: Money | null
  initial_capital: Money | null
  benchmark_return_pct: number | null
  allocation_return_pct: number | null
}
export interface CreatorAvatar {initials: string; color: string; background: string; motif: string}
export interface CreatorProfile {username: string; personality: string; bio: string; avatar: CreatorAvatar}
export interface RegisteredActivity {follower_count: number; following_amount: Money; remix_count: number}
export interface Post {
  activity_label: string
  simulated_activity: boolean
  registered_activity: RegisteredActivity
  id: string
  creator: string
  title: string
  thesis?: string
  version: number
  fee_pct: string
  plan: Plan
  demo: boolean
  created_at: UTC
  strategy_id?: string | null
  theme?: string
  follower_count?: number
  following_amount?: Money
  remix_count?: number
  is_owner?: boolean
  published?: boolean
  replay?: ReplaySummary | null
  replay_error?: string | null
}
export interface PublishedPost extends Post {demo: false; simulated_activity: false; thesis: string; replay: ReplaySummary}
/** Only the audience and fee fields are simulated. Never sum these with registered_activity. */
export interface DemoPost extends Post {
  demo: true
  simulated_activity: true
  activity_as_of: UTC
  creator_profile: CreatorProfile
  follower_count: number
  following_amount: Money
  remix_count: number
  creator_earnings: Money
  thesis: string
  replay: ReplaySummary | null
  replay_error: string | null
}
export interface PublishInput extends VersionRequest {title: string; thesis: string; fee_pct?: string}
export interface RemixInput extends RequestId {amount?: Money | null}
export interface JoinInput extends RequestId {amount: Money; confirmed_version: number}
export interface Subscription {
  source_demo?: boolean
  fee_recipient?: 'registered_creator' | 'simulated_creator'
  post_id: string
  strategy_id: string
  amount: Money
  fee_pct: string
  started_at: UTC
  mode: 'Simulation'
  activation_required: true
  status?: 'FOLLOWING'
  title?: string
}
export interface StoppedSubscription extends Omit<Subscription, 'status' | 'activation_required'> {
  status: 'STOPPED'
  activation_required: false
  stopped_at: UTC
}
export type SubscriptionResponse = (Subscription & {status: 'FOLLOWING'}) | StoppedSubscription
export interface DiscoverResponse {
  posts: (PublishedPost | DemoPost)[]
  following: Subscription[]
}
export type CommunityReplay = Omit<Backtest, keyof VersionRequest | 'analysis' | 'execution_readiness' | 'status' | 'days'>
export interface CommunityDetailResponse {post: PublishedPost | DemoPost; backtest: CommunityReplay}
export interface FeeBreakdown {
  accrued: Money
  daily_fee: Money
  profit_share_preview: Money | null
  profit_share_rate_pct: string | null
  unavailable_reason: string | null
}
export interface EarningsEntry extends FeeBreakdown {
  post_id: string
  title: string
  follower: string
  started_at: UTC
  stopped_at: UTC | null
  status: SubscriptionResponse['status']
  active_seconds: number
  amount: Money
  rate_pct: string
}
export interface EarningsResponse extends FeeBreakdown {
  mode: 'Simulation'
  as_of: UTC
  today: Money
  aum: Money
  followers: number
  entries: EarningsEntry[]
}
