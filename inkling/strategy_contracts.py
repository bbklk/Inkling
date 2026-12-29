"""OpenAPI success responses keyed by path relative to the strategy router."""

from typing import Any, Literal

from pydantic import BaseModel, Field

from .account_contracts import (
    CommunityReplay,
    CommunitySource,
    EquityPoint,
    FillRecord,
    NewsHeadline,
    PortfolioContext,
    PositionRecord,
    ReplayInterpretation,
    SavedIdea,
    SavedStrategy,
)
from .rules import Asset, Condition, Mode, Plan, Spec
from .why import WhyEvidence


class AnalysisSource(BaseModel):
    title: str
    url: str


class InvestorAnalysis(BaseModel, extra="allow"):
    investor: str
    lens: str
    source: Literal["Rules", "Agno"]
    summary: str
    question: str
    indicators: list[str]
    checks: list[str]
    counterargument: str
    sources: list[AnalysisSource]
    horizon: str


class UnderstoodIdea(BaseModel, extra="allow"):
    intent: str
    thesis: str
    source: Literal["Rules", "Agno"]
    symbol: Asset | None
    amount: str | None
    side: Literal["buy", "sell", "watch"] | None
    drop_pct: float | None
    today: bool
    expression: str | None = None
    theme: str | None = None
    mode: Mode | None = None
    testnet_eligible: bool | None = None


class IdeaResponse(SavedIdea):
    understood: UnderstoodIdea
    analysis: InvestorAnalysis | None = None


class IdeaDetailResponse(IdeaResponse):
    strategies: list[SavedStrategy]


class ResearchAsset(BaseModel, extra="allow"):
    title: str
    rationale: str
    plan: Plan
    market_listed: bool | None
    testnet_enabled: bool
    coverage: tuple[int, int] | None
    source: str | None


class ResearchResponse(BaseModel, extra="allow"):
    portfolio_context: PortfolioContext | None = None
    request_id: str
    assets: list[ResearchAsset]
    news_status: Literal["available", "unavailable"] | None = None
    news: list[NewsHeadline]
    holdings: list[PositionRecord]
    analysis: InvestorAnalysis | None


class ExposureScenario(BaseModel):
    drop_pct: float
    loss: str
    half_loss: str


class Exposure(BaseModel):
    basis: str
    positions: int
    amount: str
    scenarios: list[ExposureScenario]


class ComparisonMetrics(ReplayInterpretation):
    replay_version: int | None = None
    closed_trade_count: int | None = None
    fees: str | None = None
    slippage: str | None = None
    profit_loss_exact: str | None = None
    benchmark_price_return_pct: float | None = None
    allocation_return_pct: float | None = None
    trigger_days: int | None = None


class ComparisonRow(ComparisonMetrics, extra="allow"):
    """Unavailable histories carry an error and omit the replay statistics."""

    benchmark_return_pct: float | None = None

    title: str
    rationale: str
    symbol: Asset
    mode: Mode
    amount: str
    side: Literal["buy", "sell"]
    entry: Condition
    strategy_id: str | None
    version: int | None
    error: str | None
    trade_count: int | None = None
    total_return_pct: float | None = None
    max_drawdown_pct: float | None = None
    sample_size: int | None = None
    source: str | None = None
    data_version: str | None = None
    profit_loss: str | None = None
    trading_costs: str | None = None


class IdeaComparisonResponse(BaseModel, extra="allow"):
    portfolio_context: PortfolioContext | None = None
    request_id: str
    days: int
    start: int
    end: int
    rows: list[ComparisonRow]
    exposure: Exposure | None
    analysis: InvestorAnalysis | None


class RevisionResponse(BaseModel, extra="allow"):
    request_id: str
    strategy_id: str
    version: int


class ExecutionReadiness(BaseModel, extra="allow"):
    max_order_amount: str | None = None
    blocking_reason: (
        Literal["ENTRIES_PAUSED", "WALLET_OCCUPIED", "DAILY_LIMIT_REACHED"] | None
    ) = None
    ready: bool
    reason_code: str
    leverage: int | None
    checked_at: int


class ConfirmationReplay(BaseModel):
    request_id: str
    data_version: str
    start: int
    end: int
    replay_version: int


class Confirmation(RevisionResponse):
    replay: ConfirmationReplay | None = None
    confirmed_version: int
    idempotency_key: str = Field(repr=False)
    user_id: str
    confirmed_at: int
    plan: Plan
    leverage: int


class LastCheck(BaseModel, extra="allow"):
    time: int
    price: str
    reference: str
    market_time: int | None = None
    target: str | None = None
    distance_pct: float | None = None


class StrategyResponse(SavedStrategy):
    request_id: str
    confirmation: Confirmation | None
    execution_readiness: ExecutionReadiness | None
    analysis: InvestorAnalysis | None = None
    last_check: LastCheck | None = None
    cloid: str | None = None


class ProposalsResponse(BaseModel):
    request_id: str
    strategies: list[StrategyResponse]


class EditedStrategyResponse(StrategyResponse):
    edit_source: Literal["Agno", "Rules", "Restore", "Patch"]
    diff: dict[str, tuple[Any, Any]]


class StrategyVersion(Spec, CommunitySource, extra="allow"):
    """Version records are immutable snapshots without the current run status."""

    idea_id: str | None = None


class DailyRange(BaseModel):
    date: str
    open: float
    low: float


class StoredBacktest(CommunityReplay):
    request_id: str
    strategy_id: str
    version: int
    days: int
    time_in_market_pct: float
    win_rate_pct: float | None
    best_trade: str | None
    worst_trade: str | None
    day_index: dict[str, int]
    day_open: dict[str, float]
    daily_ranges: list[DailyRange]
    worst_day: str
    best_day: str
    drawdown_time: int


class BacktestResponse(StoredBacktest):
    status: str
    analysis: InvestorAnalysis | None
    execution_readiness: ExecutionReadiness | None


class StrategyDetailResponse(BaseModel):
    strategy: StrategyResponse
    versions: list[StrategyVersion]
    backtest: StoredBacktest | None


class StrategyEvent(BaseModel, extra="allow"):
    cursor: int | None = None
    symbol: str | None = None
    side: Literal["buy", "sell"] | None = None
    action: str | None = None
    quantity: str | None = None
    price: str | None = None
    fee: str | None = None
    fill_count: int | None = None
    reduce_only: bool | None = None

    time: int
    type: str
    strategy_id: str
    version: int | None = None
    mode: Mode | None = None
    reason: str | None = None


class ExplanationResponse(RevisionResponse):
    evidence: WhyEvidence | None = None
    status: str
    reason: str
    entry: Condition
    last_check: LastCheck | None
    events: list[StrategyEvent]
    fills: list[FillRecord]
    analysis: InvestorAnalysis | None
    summary: str


class VariantReplay(ComparisonMetrics, extra="allow"):
    patch: dict[str, Any]
    total_return_pct: float
    profit_loss: str
    max_drawdown_pct: float
    trade_count: int
    data_version: str
    curve: list[EquityPoint]


class SuggestedPatch(BaseModel, extra="allow"):
    title: str
    patch: dict[str, Any]


class Improvement(SuggestedPatch):
    reason: str


class StrategyComparisonResponse(RevisionResponse):
    initial_capital: str
    start: int
    end: int
    source: str
    change_my_mind: str
    improvements: list[Improvement]
    comparisons: dict[str, VariantReplay]
    analysis: InvestorAnalysis | None
    suggested_patches: list[SuggestedPatch]


class StressScenario(BaseModel):
    change_pct: float
    profit_loss: str
    half_allocation: str


class StressResponse(RevisionResponse):
    label: str
    scenarios: list[StressScenario]
    analysis: InvestorAnalysis | None
    suggested_patches: list[SuggestedPatch]


class CouncilView(InvestorAnalysis):
    review: str
    suggested_patch: dict[str, Any] | None


class CouncilResponse(RevisionResponse):
    label: str
    views: list[CouncilView]


# /investors declares its own list[InvestorOverview] return annotation.
schemas: dict[str, type[BaseModel]] = {
    "/ideas": IdeaResponse,
    "/ideas/{id}": IdeaDetailResponse,
    "/ideas/{id}/answers": IdeaResponse,
    "/ideas/{id}/research": ResearchResponse,
    "/ideas/{id}/comparison": IdeaComparisonResponse,
    "/ideas/{id}/strategies": ProposalsResponse,
    "/strategies/{id}": StrategyDetailResponse,
    "/strategies/{id}/versions": EditedStrategyResponse,
    "/strategies/{id}/backtest": BacktestResponse,
    "/strategies/{id}/activate": StrategyResponse,
    "/strategies/{id}/explain": ExplanationResponse,
    "/strategies/{id}/pause": StrategyResponse,
    "/strategies/{id}/resume": StrategyResponse,
    "/strategies/{id}/cancel": StrategyResponse,
    "/strategies/{id}/close": StrategyResponse,
    "/strategies/{id}/compare": StrategyComparisonResponse,
    "/strategies/{id}/stress": StressResponse,
    "/strategies/{id}/council": CouncilResponse,
}
