export type Money = string
export type UTC = number
export type Mode = 'Simulation' | 'Testnet' | 'Watch'
export interface Health { status: 'ok'; version: string; contract: string; time: UTC }
export interface Bar { time: UTC; open: number; high: number; low: number; close: number; volume: number }
export interface Preview {symbol: string; price: Money; as_of: UTC; source: string; stale: boolean; interval: string; bars: Bar[]}
export interface Credentials {username: string; password: string}
export interface User {id: string; username: string}
export interface Session {user: User; csrf_token: string}
export interface IdeaInput {text: string; request_id: string}
export interface Question {field: string; question: string; options: string[]}
export interface Idea {idea_id: string; request_id: string; text: string; intent: string; understood: Record<string,unknown>; question: Question | null}
export interface VersionRequest {request_id: string; strategy_id: string; version: number}
export interface Activation extends VersionRequest {confirmed_version: number; idempotency_key: string}
export interface Readiness {ready: boolean; reason_code: 'READY'|'CONFIG_PENDING'|'AUTH_INVALID'|'LEVERAGE_PENDING'|'INSUFFICIENT_MARGIN'|'VENUE_UNAVAILABLE'; leverage: number|null; checked_at: UTC}
export interface Activity {cursor: number; time: UTC; type: string; strategy_id?: string; version?: number; [field: string]: unknown}
export interface Portfolio {accounts: {mode: Mode; cash: Money; fees: Money; realized: Money}[]; positions: unknown[]; fills: unknown[]; orders: unknown[]}
export interface Home extends Session {profile: Record<string, unknown>; portfolio: Portfolio; ideas: Idea[]; strategies: unknown[]; since_last_visit: Activity[]}
export interface Plan {symbol:string; side:'buy'|'sell'; amount:Money; mode:Mode; entry:Condition; basis:'utc_open'|'instruction'; reference:Money|null; reference_time:UTC|null; expires_at:UTC|null; exit_minutes:number; stop_pct:number|null; take_pct:number|null; installments:number; interval_days:number}
export interface Condition {op:'now'|'drop'|'below'|'above'|'rsi_below'|'rsi_recovery'|'bounce'|'above_sma'|'volume'|'breakout'|'friday'|'all'|'any'|'not'; value?:number; period?:number; children?:Condition[]}
export interface Strategy extends VersionRequest {original_idea:string; thesis:string; status:string; plan:Plan; assumptions:string[]; data_sources:string[]; confirmation:Activation|null; execution_readiness:Readiness|null}
export interface Backtest extends VersionRequest {label:string; start:UTC; end:UTC; source:string; data_version:string; trigger_days:number; trigger_dates:string[]; daily_first_hits:{date:string;signal_time:UTC;reference:Money}[]; replay_reference:{price:Money;time:UTC;proxy:boolean}|null; curve:{time:UTC;as_of:UTC;price:number;equity:Money;benchmark:Money}[]; trades:{time:UTC;signal_time:UTC;side:string;price:Money;quantity:string;fee:Money;reason:string}[]; max_drawdown_pct:number; total_return_pct:number; profit_loss:Money; assumptions:string[]; execution_readiness:Readiness|null}
export interface Headline {title:string;source:string;url:string;published_at:UTC;topic:string}
export interface Post {id:string;creator:string;title:string;thesis?:string;version:number;fee_pct:string;plan:Plan;demo:boolean;created_at:UTC}
export interface Subscription {post_id:string;strategy_id:string;amount:Money;fee_pct:string;started_at:UTC;mode:'Simulation';activation_required:true}
