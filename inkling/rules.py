"""Fixed vocabulary shared by the planner, historical replay and monitor."""

from decimal import Decimal
from typing import Literal

import numpy as np
from pydantic import BaseModel, Field, model_validator

Asset = Literal[
    "ETH",
    "BTC",
    "SPY",
    "XBI",
    "IBB",
    "QQQ",
    "AMZN",
    "GOOGL",
    "GLD",
    "XLU",
    "TLT",
    "SMH",
    "XLE",
    "UUP",
    "VRTX",
    "REGN",
]
Mode = Literal["Watch", "Testnet", "Simulation"]


class Condition(BaseModel, extra="forbid"):
    op: Literal[
        "now",
        "drop",
        "below",
        "above",
        "rsi_below",
        "rsi_recovery",
        "rsi_above",
        "bounce",
        "above_sma",
        "volume",
        "breakout",
        "friday",
        "all",
        "any",
        "not",
    ]
    value: float = Field(default=0, ge=0, le=1e9, allow_inf_nan=False)
    period: int = Field(default=14, ge=2, le=200)
    children: list["Condition"] = Field(default_factory=list, max_length=6)

    @model_validator(mode="after")
    def validate_tree(self):
        if self.op in ("all", "any", "not"):
            if not self.children or (self.op == "not" and len(self.children) != 1):
                raise ValueError("Invalid condition tree")
        elif self.children:
            raise ValueError("Leaf cannot contain children")
        if self.op.startswith("rsi_") and not 0 <= self.value <= 100:
            raise ValueError("RSI uses a 0 to 100 scale")
        if self.op == "drop" and not 0 < self.value < 100:
            raise ValueError("Drop must be between 0 and 100")
        if self.op in ("below", "above", "volume", "bounce") and not self.value:
            raise ValueError("Positive threshold required")
        return self


class Plan(BaseModel, extra="forbid"):
    symbol: Asset = "ETH"
    side: Literal["buy", "sell"] = "buy"
    amount: str = Field(default="20", pattern=r"^[1-9]\d{0,3}(\.\d{1,2})?$")
    mode: Mode = "Simulation"
    entry: Condition = Condition(op="now")
    basis: Literal["utc_open", "instruction"] = "utc_open"
    reference: str | None = None
    reference_time: int | None = None
    expires_at: int | None = None
    exit_minutes: int = Field(default=5, ge=1, le=525600)
    stop_pct: float | None = Field(default=None, gt=0, lt=100)
    take_pct: float | None = Field(default=None, gt=0, lt=1000)
    installments: int = Field(default=1, ge=1, le=30)
    interval_days: int = Field(default=7, ge=1, le=365)

    @model_validator(mode="after")
    def limits(self):
        if self.mode == "Testnet" and (
            self.symbol != "ETH"
            or not 15 <= Decimal(self.amount) <= 100
            or self.installments != 1
            or self.exit_minutes > 5
        ):
            raise ValueError(
                "Testnet supports a single ETH order of $15–100 with a five-minute maximum hold"
            )
        return self


class Spec(BaseModel, extra="forbid"):
    strategy_id: str
    version: int
    user_id: str
    original_idea: str
    thesis: str
    plan: Plan
    assumptions: list[str]
    data_sources: list[str]
    created_at: int
    confirmation: dict | None = None


def matches(c, bars, i, base, price=None):
    b = bars[i]
    px = b.close if price is None else price
    n = c.period
    op = c.op
    if op == "now":
        return True
    if op == "friday":
        return (b.time // 86400 + 4) % 7 == 5
    if op == "drop":
        observed = Decimal(str(b.low if price is None else px))
        threshold = Decimal(str(base)) * (1 - Decimal(str(c.value)) / 100)
        return observed <= threshold
    if op == "below":
        return px <= c.value
    if op == "above":
        return px >= c.value
    if op in ("all", "any", "not"):
        results = [matches(x, bars, i, base, price) for x in c.children]
        if op == "all":
            return all(results)
        if op == "any":
            return any(results)
        return not results[0] if enough(c, i) else False
    if not enough(c, i):
        return False
    if op == "bounce":
        return px >= min(x.low for x in bars[i - n + 1 : i + 1]) * (1 + c.value / 100)
    if op == "volume":
        return b.volume > c.value * sum(x.volume for x in bars[i - n : i]) / n
    if op == "breakout":
        return px > max(x.high for x in bars[i - n : i])
    if op == "above_sma":
        return px > sum(x.close for x in bars[i - n + 1 : i + 1]) / n

    def rsi(j):
        delta = np.diff([x.close for x in bars[j - n : j + 1]])
        total = np.abs(delta).sum()
        return 100 * delta.clip(min=0).sum() / total if total else 50

    if op == "rsi_above":
        return bool(rsi(i) > c.value)
    return bool(
        rsi(i) < c.value if op == "rsi_below" else rsi(i - 1) < c.value <= rsi(i)
    )


def enough(c, i):
    if c.children:
        return all(enough(x, i) for x in c.children)
    if c.op in ("now", "friday", "drop", "below", "above"):
        return True
    if c.op in ("bounce", "above_sma"):
        return i >= c.period - 1
    return i >= c.period + (1 if c.op == "rsi_recovery" else 0)
