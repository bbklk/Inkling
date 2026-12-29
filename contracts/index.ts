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
