"""Success response schemas for health, account and community endpoints."""

from typing import Any, Literal

from pydantic import BaseModel, Field

from .rules import Plan

Mode = Literal["Simulation", "Testnet", "Watch"]


class HealthResponse(BaseModel):
    status: Literal["ok"]
    version: str
    contract: str
    time: int


class AccountUser(BaseModel):
    id: str
    username: str


class SessionResponse(BaseModel):
    user: AccountUser
    csrf_token: str = Field(repr=False)


class LogoutResponse(BaseModel):
    ok: Literal[True]


class ProfileResponse(BaseModel):
    experience: str | None = None
    assets: str | None = None
    goal: str | None = None
    philosophy: str | None = Field(default=None, max_length=500)
    reaction: str | None = None
    investor: str | None = None
    cooldown_until: int | None = None


class PersonaResponse(BaseModel):
    investor: str | None
    risk_label: str
    first_idea: str
    explanation: str


class ActivityEvent(BaseModel, extra="allow"):
    symbol: str | None = None
    side: Literal["buy", "sell"] | None = None
    action: str | None = None
    quantity: str | None = None
    price: str | None = None
    fee: str | None = None
    fill_count: int | None = None
    reduce_only: bool | None = None
    cursor: int
    time: int
    type: str
    strategy_id: str | None = None
    version: int | None = None
    mode: Mode | None = None
    amount: str | None = None
    post_id: str | None = None


class ActivityResponse(BaseModel):
    events: list[ActivityEvent]


class PortfolioAccount(BaseModel, extra="allow"):
    mode: Mode
    cash: str
    fees: str
    realized: str


class ExecutionRecord(BaseModel, extra="allow"):
    strategy_id: str
    version: int
    mode: Mode
    side: Literal["buy", "sell"]
    symbol: str


class PositionRecord(ExecutionRecord):
    open: bool
    quantity: str
    price: str
    opened_at: int
    mark: str | None = None
    unrealized: str | None = None
    market_time: int | None = None


class FillRecord(ExecutionRecord):
    oid: str
    trade_id: str
    cloid: str
    time: int
    price: str
    quantity: str
    fee: str


class OrderRecord(ExecutionRecord):
    reconciliation_started_at: int | None = None
    last_checked_at: int | None = None
    reconciliation_alerted_at: int | None = None
    reconciliation_resolved_at: int | None = None
    manual_review_requested_at: int | None = None
    reconciliation_reason: str | None = None
    reconciliation_source: str | None = None
    reconciliation_checks: dict[str, str] | None = None

    cloid: str
    amount: str
    quantity: str | None
    expiry: int | None
    reduce_only: bool
    status: str
    time: int
    reason: str


class PortfolioResponse(BaseModel):
    accounts: list[PortfolioAccount]
    positions: list[PositionRecord]
    fills: list[FillRecord]
    orders: list[OrderRecord]


class IdeaQuestion(BaseModel):
    field: str
    question: str
    options: list[str]


class PortfolioContext(BaseModel):
    mode: Literal["Simulation"]
    cash: str
    equity: str
    net_exposure: str
    gross_exposure: str
    positions: int
    summary: str


class IdeaStep(BaseModel):
    step_id: str
    field: str
    question: IdeaQuestion | None
    answer: str
    revision: int
    valid: bool
    invalidated_at_revision: int | None = None
    reason: str | None = None


class SavedIdea(BaseModel, extra="allow"):
    idea_revision: int = 0
    steps: list[IdeaStep] = Field(default_factory=list)
    quote_time: int | None = None
    quote_symbol: str | None = None
    quote_source: str | None = None
    portfolio_context: PortfolioContext | None = None
    idea_id: str
    request_id: str
    text: str
    intent: str
    understood: dict[str, Any]
    question: IdeaQuestion | None
    answers: dict[str, str] | None = None
    quote: str | None = None
    created_at: int | None = None
    analysis: dict[str, Any] | None = None


class CommunitySource(BaseModel):
    source_post_id: str | None = None
    source_creator: str | None = None
    source_demo: bool | None = None


class SavedStrategy(CommunitySource, extra="allow"):
    idea_revision: int | None = None
    """Stored strategies and remixes do not require a request envelope."""

    strategy_id: str
    version: int
    original_idea: str
    thesis: str
    plan: Plan
    assumptions: list[str]
    data_sources: list[str]
    status: str
    created_at: int | None = None
    idea_id: str | None = None


class HomeResponse(SessionResponse):
    profile: ProfileResponse
    ideas: list[SavedIdea]
    strategies: list[SavedStrategy]
    portfolio: PortfolioResponse
    since_last_visit: list[ActivityEvent]
    since_last_visit_cursor: int | None = None


class ReplayInterpretation(BaseModel):
    return_scope: Literal["isolated_replay"] | None = None
    account_impact_usd: str | None = None
    account_impact_pp: float | None = None
    allocation_usd: str | None = None
    portfolio_return_pct: float | None = None
    entry_count: int | None = None
    exit_count: int | None = None
    round_trip_count: int | None = None
    fill_count: int | None = None
    position_status: Literal["no_entry", "open", "closed"] | None = None
    requested_hold_minutes: int | None = None
    actual_hold_minutes: int | None = None
    elapsed_hold_minutes: int | None = None
    holding_rounded_up: bool | None = None
    holding_note: str | None = None
    replay_entry_policy: (
        Literal["single_window", "daily_until_first_entry", "watch_only"] | None
    ) = None
    no_entry_reason: str | None = None


class ReplaySummary(ReplayInterpretation):
    data_version: str | None = None
    trigger_days: int | None = None
    replay_version: int | None = None
    closed_trade_count: int | None = None
    fees: str | None = None
    slippage: str | None = None
    total_return_pct: float
    max_drawdown_pct: float
    source: str
    start: int
    end: int
    trade_count: int
    profit_loss: str | None = None
    initial_capital: str | None = None
    benchmark_return_pct: float | None = None
    allocation_return_pct: float | None = None


class CreatorAvatar(BaseModel):
    initials: str
    color: str
    background: str
    motif: str


class CreatorProfile(BaseModel):
    username: str
    personality: str
    bio: str
    avatar: CreatorAvatar


class RegisteredActivity(BaseModel):
    """Registered participants only. Allocations use simulation dollars."""

    follower_count: int
    following_amount: str
    remix_count: int


class CommunityPost(BaseModel):
    activity_label: str
    registered_activity: RegisteredActivity
    id: str
    creator: str
    title: str
    created_at: int
    version: int
    fee_pct: str
    plan: Plan
    strategy_id: str | None = None
    theme: str | None = None
    follower_count: int | None = None
    following_amount: str | None = None
    remix_count: int | None = None
    is_owner: bool | None = None
    published: bool | None = None


class PublishedPost(CommunityPost):
    simulated_activity: Literal[False]
    demo: Literal[False]
    thesis: str
    replay: ReplaySummary


class DemoPost(CommunityPost):
    """Top-level audience statistics and fees are fictional. Replay is market-based."""

    simulated_activity: Literal[True]
    activity_as_of: int
    creator_profile: CreatorProfile
    follower_count: int
    following_amount: str
    remix_count: int
    creator_earnings: str
    demo: Literal[True]
    thesis: str | None = None
    replay: ReplaySummary | None = None
    replay_error: str | None = None


class SubscriptionResponse(BaseModel):
    source_demo: bool = False
    fee_recipient: Literal["registered_creator", "simulated_creator"] = (
        "registered_creator"
    )
    post_id: str
    strategy_id: str
    amount: str
    fee_pct: str
    started_at: int
    mode: Literal["Simulation"]
    status: Literal["FOLLOWING", "STOPPED"]
    activation_required: bool
    stopped_at: int | None = None
    title: str | None = None


class DiscoverResponse(BaseModel):
    posts: list[PublishedPost | DemoPost]
    following: list[SubscriptionResponse]


class FirstHit(BaseModel):
    date: str
    signal_time: int
    reference: str


class ReplayReference(BaseModel):
    price: str
    time: int
    proxy: bool


class EquityPoint(BaseModel):
    time: int
    as_of: int
    price: float
    equity: str
    benchmark: str


class ReplayTrade(BaseModel, extra="allow"):
    role: Literal["entry", "exit"] | None = None
    time: int
    signal_time: int
    side: str
    price: str
    quantity: str
    fee: str
    reason: str


class CommunityReplay(ReplaySummary, extra="allow"):
    profit_loss_exact: str | None = None
    benchmark_price_return_pct: float | None = None
    """The community detail route returns the raw replay for the public plan."""

    label: str
    data_version: str
    trigger_days: int
    trigger_dates: list[str]
    daily_first_hits: list[FirstHit]
    replay_reference: ReplayReference | None
    curve: list[EquityPoint]
    trades: list[ReplayTrade]
    profit_loss: str
    assumptions: list[str]
    symbol: str | None = None
    interval: str | None = None
    days: int | None = None
    sample_size: int | None = None
    final_value: str | None = None
    trading_costs: str | None = None


class CommunityDetailResponse(BaseModel):
    post: PublishedPost | DemoPost
    backtest: CommunityReplay


class EarningsEntry(BaseModel):
    post_id: str
    follower: str
    active_seconds: int
    amount: str
    rate_pct: str
    accrued: str
    title: str | None = None
    started_at: int | None = None
    stopped_at: int | None = None
    daily_fee: str | None = None
    status: Literal["FOLLOWING", "STOPPED"] | None = None
    profit_share_preview: str | None = None
    profit_share_rate_pct: str | None = None
    unavailable_reason: str | None = None


class EarningsResponse(BaseModel):
    mode: Literal["Simulation"]
    as_of: int
    accrued: str
    today: str
    aum: str
    followers: int
    entries: list[EarningsEntry]
    daily_fee: str | None = None
    profit_share_preview: str | None = None
    profit_share_rate_pct: str | None = None
    unavailable_reason: str | None = None


class NewsHeadline(BaseModel):
    title: str
    source: str
    url: str
    published_at: int
    topic: str


class BriefResponse(BaseModel):
    news: list[NewsHeadline]
