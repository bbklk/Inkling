"""Anonymous historical example. No user state, persistence or order submission."""

from functools import lru_cache
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from . import history, market
from .rules import Condition, Plan

router = APIRouter()
Symbol = Literal["ETH", "BTC"]
ExitMinutes = Literal[5, 60, 1440]


class WelcomeQuery(BaseModel, extra="forbid"):
    symbol: Symbol = "ETH"
    days: int = Field(default=1, ge=1, le=30, description="Completed UTC days")
    drop_pct: float = Field(
        default=3,
        gt=0,
        lt=100,
        allow_inf_nan=False,
        description="Percentage below each UTC day's open, measured against the bar low.",
    )
    exit_minutes: ExitMinutes = Field(
        default=5,
        description="Simulated holding limit in minutes. Five minutes rounds up to one 15-minute bar.",
    )

    @field_validator("exit_minutes", mode="before")
    @classmethod
    def parse_exit_minutes(cls, value):
        # Query parameters arrive as strings. Preserve an integer enum in OpenAPI.
        return int(value) if isinstance(value, str) and value.isdecimal() else value


class WelcomePoint(BaseModel):
    time: int
    as_of: int
    price: float
    equity: str
    benchmark: str


class WelcomeHit(BaseModel):
    date: str
    signal_time: int
    reference: str


class WelcomeRange(BaseModel):
    date: str
    open: float
    low: float


class WelcomeFill(BaseModel):
    role: Literal["entry", "exit"] | None = None
    time: int
    signal_time: int
    side: Literal["buy", "sell"]
    price: str
    quantity: str
    fee: str
    reason: str


class WelcomeReplay(BaseModel):
    """Only public example fields, including an allowlist per nested object."""

    replay_version: int | None = None
    closed_trade_count: int | None = None
    fees: str | None = None
    slippage: str | None = None
    profit_loss_exact: str | None = None
    benchmark_price_return_pct: float | None = None
    allocation_return_pct: float | None = None
    return_scope: Literal["isolated_replay"] | None = None
    account_impact_usd: str | None = None
    account_impact_pp: float | None = Field(
        default=None,
        description="Contribution in percentage points of hypothetical initial capital.",
    )
    allocation_usd: str | None = Field(
        default=None, description="Full planned strategy budget in USD."
    )
    portfolio_return_pct: float | None = Field(
        default=None,
        description="Isolated replay return including idle cash. No personal account data is used.",
    )
    entry_count: int | None = None
    exit_count: int | None = None
    fill_count: int | None = None
    round_trip_count: int | None = None
    position_status: Literal["no_entry", "open", "closed"] | None = None
    requested_hold_minutes: int | None = None
    actual_hold_minutes: int | None = Field(
        default=None,
        description="From the first fill to the closing fill. Null until the position closes.",
    )
    elapsed_hold_minutes: int | None = Field(
        default=None,
        description="From the first fill to the exit or latest sampled close. Null without an entry.",
    )
    holding_rounded_up: bool | None = Field(
        default=None,
        description="Whether a time-limit exit waited for a later open. Null for other outcomes.",
    )
    holding_note: str | None = None
    replay_entry_policy: (
        Literal["single_window", "daily_until_first_entry", "watch_only"] | None
    ) = None
    no_entry_reason: str | None = None

    label: str
    source: str
    data_version: str
    symbol: Symbol
    days: int
    start: int
    end: int
    interval: Literal["15m"]
    sample_size: int
    mode: Literal["Simulation"]
    execution_enabled: Literal[False]
    side: Literal["buy"]
    amount: str
    basis: Literal["utc_open"]
    drop_pct: float
    exit_minutes: ExitMinutes
    initial_capital: str
    final_value: str
    profit_loss: str
    total_return_pct: float
    benchmark_return_pct: float
    max_drawdown_pct: float
    trading_costs: str = Field(
        description="Estimated fees and slippage combined in USD."
    )
    trade_count: int
    trades: list[WelcomeFill]
    trigger_days: int
    trigger_dates: list[str]
    daily_first_hits: list[WelcomeHit]
    daily_ranges: list[WelcomeRange]
    curve: list[WelcomePoint]
    assumptions: list[str]


@lru_cache(maxsize=16)
def _replay(
    symbol: Symbol, days: int, drop_pct: float, end: int, exit_minutes: ExitMinutes = 5
) -> WelcomeReplay:
    plan = Plan(
        symbol=symbol,
        mode="Simulation",
        side="buy",
        amount="100",
        basis="utc_open",
        entry=Condition(op="drop", value=drop_pct),
        exit_minutes=exit_minutes,
    )
    try:
        result = history.replay(plan, days=days, end=end)
    except HTTPException as exc:
        # Query validation has already succeeded. A missing or unusable series
        # cannot be replaced by the rolling preview or its dated ETH sample.
        if exc.status_code != 422:
            raise
        raise HTTPException(503, "Historical replay data unavailable.") from None
    return WelcomeReplay.model_validate(
        result
        | {
            "days": days,
            "mode": plan.mode,
            "execution_enabled": False,
            "side": plan.side,
            "amount": plan.amount,
            "basis": plan.basis,
            "drop_pct": plan.entry.value,
            "exit_minutes": plan.exit_minutes,
        }
    )


@router.get(
    "/api/preview/replay",
    responses={503: {"description": "Complete historical market data unavailable"}},
)
def welcome_replay(query: Annotated[WelcomeQuery, Query()]) -> WelcomeReplay:
    """One simulated purchase at most. Each day's first threshold hit is marked
    independently. Plot curve.price against curve.time and use as_of for signals.
    The end timestamp is exclusive. Timestamps are Unix seconds in UTC.
    """
    end = market.now() // history.DAY * history.DAY
    return _replay(query.symbol, query.days, query.drop_pct, end, query.exit_minutes)
