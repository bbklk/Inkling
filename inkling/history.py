"""Completed UTC days, prior bars for warmup, next-open execution."""

import hashlib
import os
from datetime import UTC, datetime
from decimal import ROUND_DOWN, Decimal
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import polars as pl
from fastapi import HTTPException

from .market import Bar, candles, now
from .rules import Plan, enough, matches

DAY = 86400
CRYPTO = {"ETH", "BTC"}


def money(value):
    return f"{value:.2f}"


def day(t):
    return datetime.fromtimestamp(t, UTC).date().isoformat()


def local_daily(symbol, start, end):
    root = Path(os.environ["QLIB_ROOT"])
    calendar = (root / "calendars/day.txt").read_text().splitlines()
    series = {}
    for field in ["open", "high", "low", "close", "volume"]:
        raw = np.fromfile(
            root / f"features/{symbol.lower()}/{field}.day.bin", dtype="<f4"
        )
        series[field] = {i: float(v) for i, v in enumerate(raw[1:], int(raw[0]))}
    result = []
    for i, date in enumerate(calendar):
        if date < day(start) or date >= day(end):
            continue
        stamp = int(
            datetime.fromisoformat(date + "T09:30:00")
            .replace(tzinfo=ZoneInfo("America/New_York"))
            .timestamp()
        )
        data = {k: v.get(i, float("nan")) for k, v in series.items()}
        if all(np.isfinite(x) for x in data.values()):
            result.append(Bar(time=stamp, **data))
    return result


def public_daily(symbol, start, end):
    r = httpx.get(
        f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}",
        params={"period1": start, "period2": end, "interval": "1d"},
        headers={"User-Agent": "Mozilla/5.0"},
        timeout=8,
    )
    r.raise_for_status()
    data = r.json()["chart"]["result"][0]
    fields = data["indicators"]["quote"][0]
    return [
        Bar(time=ts, **{k: v[i] for k, v in fields.items()})
        for i, ts in enumerate(data["timestamp"])
        if start <= ts < end and all(v[i] is not None for v in fields.values())
    ]


class MarketDataProvider:
    @staticmethod
    @lru_cache(maxsize=32)
    def history(symbol, days, end):
        start = end - days * DAY
        try:
            if symbol in CRYPTO:
                if days > 45:
                    raise HTTPException(
                        422, "15m feed has limited retention. Select 7 through 45 days."
                    )
                data = candles(symbol, start - 210 * 900, end)
                if [b.time for b in data if b.time >= start] != list(
                    range(start, end, 900)
                ):
                    raise HTTPException(503, "Incomplete 15m series. Retry later.")
                return data, "Hyperliquid Testnet"
            if os.getenv("QLIB_ROOT"):
                try:
                    data = local_daily(symbol, start - 330 * DAY, end)
                    if data and data[-1].time >= end - 5 * DAY:
                        return data, "Local daily OHLCV"
                except (IndexError, ValueError, OSError):
                    pass
            return public_daily(symbol, start - 330 * DAY, end), "Yahoo Finance daily"
        except (httpx.HTTPError, KeyError, ValueError, TypeError, IndexError):
            raise HTTPException(503, "Market data temporarily unavailable") from None


def observation_time(bar, crypto):
    # Unix seconds are inclusive. A daily equity bar can close early, so use
    # 16:00 ET as a conservative availability bound before the next session.
    if crypto:
        return bar.time + 899
    session = datetime.fromtimestamp(bar.time, ZoneInfo("America/New_York"))
    return int(session.replace(hour=16, minute=0, second=0).timestamp())


def replay(plan: Plan, days=30, end=None, series=None):
    end = end or now() // DAY * DAY
    start = end - days * DAY
    bars, source = series or MarketDataProvider.history(plan.symbol, days, end)
    bars = [b for b in bars if b.time < end]
    start_i = next((i for i, b in enumerate(bars) if b.time >= start), len(bars))
    sample = bars[start_i:]
    if len(sample) < 2 or not enough(plan.entry, start_i):
        raise HTTPException(422, "Missing history or indicator warmup")
    crypto = plan.symbol in CRYPTO
    if crypto and [b.time for b in sample] != list(range(start, end, 900)):
        raise HTTPException(422, "Replay requires complete 15m bars from midnight UTC")
    if any(
        b.time <= a.time or (crypto and b.time - a.time != 900)
        for a, b in zip(bars, bars[1:])
    ):
        raise HTTPException(422, "Invalid order or gaps in historical bars")
    if any(
        not (
            0
            < b.low
            <= min(b.open, b.close)
            <= max(b.open, b.close)
            <= b.high
            < float("inf")
            and 0 <= b.volume < float("inf")
        )
        for b in bars
    ):
        raise HTTPException(422, "Invalid OHLCV data")
    fee = 0.00045 if crypto else 0.0001
    slip = 0.0005
    unit = Decimal(
        "0.0001" if plan.symbol == "ETH" else "0.00001" if crypto else "0.000001"
    )
    sign = 1 if plan.side == "buy" else -1
    initial = cash = 10000.0
    notional = float(plan.amount)
    first = sample[0].open
    reference = None
    if plan.basis == "instruction":
        # A present-day quote would leak future information into this replay.
        known = (
            plan.reference_time is not None
            and plan.reference_time <= sample[0].time
            and plan.reference is not None
        )
        reference = dict(
            price=plan.reference if known else str(first),
            time=plan.reference_time if known else sample[0].time,
            proxy=not known,
        )
    trades = []
    curve = []
    first_hits = {}
    day_index = {}
    day_ranges = {}
    held = 0
    costs = 0.0
    pending = None
    exit_signal = None
    lots = []
    entered = 0

    def trade(b, enter, signal, why, price):
        nonlocal cash, costs
        direction = sign if enter else -sign
        execution = price * (1 + direction * slip)
        if enter:
            qty = float(
                Decimal(str(notional / plan.installments / execution)).quantize(
                    unit, rounding=ROUND_DOWN
                )
            )
            if not qty:
                raise HTTPException(
                    422, "Allocation per installment is below the quantity increment"
                )
            lots.append((b.time, qty, execution))
        else:
            qty = sum(q for _, q, _ in lots)
        charge = execution * qty * fee
        costs += charge + qty * abs(price - execution)
        cash -= direction * qty * execution + charge
        trades.append(
            dict(
                time=b.time,
                signal_time=signal,
                side="buy" if direction > 0 else "sell",
                price=str(round(execution, 8)),
                quantity=str(qty),
                fee=str(round(charge, 8)),
                reason=why,
            )
        )
        if not enter:
            lots.clear()

    for i, b in enumerate(sample, start_i):
        d = day(b.time)
        observed_at = observation_time(b, crypto)
        if d not in day_index:
            day_index[d] = i - start_i
            opening = b.open
            day_ranges[d] = dict(date=d, open=opening, low=b.low)
        else:
            day_ranges[d]["low"] = min(day_ranges[d]["low"], b.low)
        if exit_signal:
            trade(b, False, *exit_signal, b.open)
            exit_signal = None
            pending = None
            entered = plan.installments
        if (
            pending is not None
            and entered < plan.installments
            and (not plan.expires_at or day(pending) == d)
        ):
            trade(b, True, pending, "Next open after " + plan.entry.op, b.open)
            entered += 1
        elif (
            lots
            and entered < plan.installments
            and b.time >= lots[0][0] + entered * plan.interval_days * DAY
        ):
            # The original fill fixes the schedule, as in the serial worker.
            trade(
                b,
                True,
                observation_time(bars[i - 1], crypto),
                "Scheduled entry",
                b.open,
            )
            entered += 1
        pending = None
        if lots:
            held += 1
            avg = sum(q * p for _, q, p in lots) / max(
                1e-12, sum(q for _, q, _ in lots)
            )
            move = sign * (b.close / avg - 1) * 100
            if plan.stop_pct and move <= -plan.stop_pct:
                exit_signal = (observed_at, "Stop loss")
            elif plan.take_pct and move >= plan.take_pct:
                exit_signal = (observed_at, "Take profit")
            elif (
                b.time + (900 if crypto else 86400)
                >= lots[0][0] + 60 * plan.exit_minutes
            ):
                exit_signal = (observed_at, "Holding limit")
        base = opening if reference is None else reference["price"]
        if matches(plan.entry, bars, i, base):
            if d not in first_hits:
                first_hits[d] = dict(
                    date=d, signal_time=observed_at, reference=str(base)
                )
            if (
                plan.mode != "Watch"
                and not entered
                and (not plan.expires_at or d == day(start))
            ):
                pending = observed_at
        value = cash + sign * sum(q for _, q, _ in lots) * b.close
        curve.append(
            dict(
                time=b.time,
                as_of=observed_at,
                price=b.close,
                equity=money(value),
                benchmark=money(initial + notional * (b.close / first - 1)),
            )
        )
    frame = pl.DataFrame({"value": [float(x["equity"]) for x in curve]})
    values = frame["value"].to_numpy()
    peaks = np.maximum.accumulate(np.r_[initial, values])[1:]
    drawdowns = 100 * (1 - values / peaks)
    daily = np.array(
        [values[j - 1] for j in list(day_index.values())[1:] + [len(values)]]
    )
    changes = np.diff(np.r_[initial, daily])
    pnl = values[-1] - initial
    digest = hashlib.sha256(
        "".join(b.model_dump_json() for b in bars).encode()
    ).hexdigest()
    closed = bool(trades and not lots)
    data = dict(
        label="Historical replay",
        source=source,
        data_version=digest,
        symbol=plan.symbol,
        start=start,
        end=end,
        interval="15m" if crypto else "1d",
        sample_size=len(sample),
        initial_capital=money(initial),
        final_value=money(values[-1]),
        profit_loss=money(pnl),
        total_return_pct=round(100 * pnl / initial, 6),
        max_drawdown_pct=round(float(max(drawdowns)), 6),
        trade_count=len(trades),
        trading_costs=money(costs),
        time_in_market_pct=100 * held / len(sample),
        benchmark_return_pct=100 * (float(curve[-1]["benchmark"]) / initial - 1),
        win_rate_pct=(100 if pnl > 0 else 0) if closed else None,
        best_trade=money(pnl) if closed else None,
        worst_trade=money(pnl) if closed else None,
        trigger_days=len(first_hits),
        trigger_dates=list(first_hits),
        daily_first_hits=list(first_hits.values()),
        replay_reference=reference,
        trades=trades,
        curve=curve,
        day_index=day_index,
        day_open={date: row["open"] for date, row in day_ranges.items()},
        daily_ranges=list(day_ranges.values()),
        worst_day=list(day_index)[int(changes.argmin())],
        best_day=list(day_index)[int(changes.argmax())],
        drawdown_time=curve[int(drawdowns.argmax())]["time"],
        assumptions=[
            "One hypothetical run. Daily trigger counts are independent of authorization.",
            "Signals use completed bars. Next-open fills. Time limits round up to bar resolution.",
            f"{fee * 100:.3f}% fee plus 0.05% slippage per fill. Funding, dividends and borrow excluded.",
            "Open positions are marked at the final close. Equal-budget passive benchmark before costs.",
            "Short, selected sample. No statistical significance or future performance inferred.",
        ],
    )
    if reference is not None:
        data["assumptions"].append(
            "The first sample open stands in for an instruction quote unavailable at replay start."
            if reference["proxy"]
            else "A known instruction quote remains fixed throughout replay."
        )
    if plan.expires_at:
        data["assumptions"].append(
            "The hypothetical authorization expires at the end of the first UTC day. A final-bar signal can expire before the next open."
        )
    if plan.mode == "Watch":
        data["assumptions"].append("Watch records triggers and holds cash throughout.")
    if not crypto:
        data["assumptions"].append(
            "Daily equity observations are timestamped at 16:00 ET, including early closes."
        )
    return data
