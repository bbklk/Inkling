"""Completed UTC days, prior bars for warmup, next-open execution."""

import hashlib
import os
from datetime import UTC, datetime
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal, InvalidOperation
from functools import lru_cache
from math import isfinite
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
EASTERN = ZoneInfo("America/New_York")


def sampling_note(symbol):
    quote = (
        "the latest midpoint at each poll"
        if symbol in CRYPTO
        else "the last available daily close"
    )
    return (
        "A historical drop checks the low of each completed bar. "
        f"The running monitor samples {quote} and may miss a brief touch. "
        "A historical trigger does not establish a runtime fill."
    )


def money(value, digits=2):
    rounded = value.quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    return format(rounded if rounded else abs(rounded), "f")


def day(t):
    return datetime.fromtimestamp(t, UTC).date().isoformat()


def session_open(date):
    # Resolve every session in New York independently across DST changes.
    return int(
        datetime.fromisoformat(date + "T09:30:00").replace(tzinfo=EASTERN).timestamp()
    )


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
        stamp = session_open(date)
        data = {k: v.get(i, float("nan")) for k, v in series.items()}
        if all(np.isfinite(x) for x in data.values()):
            result.append(Bar(time=stamp, **data))
        elif result:
            raise ValueError("Missing OHLCV for a listed local session")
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
        Bar(time=session_open(day(ts)), **{k: v[i] for k, v in fields.items()})
        for i, ts in enumerate(data["timestamp"])
        if start <= ts < end
    ]


def validate_bars(bars, crypto, start, end):
    """Check both provider data before caching and independently supplied replays."""
    if not bars:
        raise ValueError("Missing historical bars")
    previous = None
    for bar in bars:
        if not (
            all(
                isfinite(x)
                for x in (bar.open, bar.high, bar.low, bar.close, bar.volume)
            )
            and 0 < bar.low <= min(bar.open, bar.close)
            and max(bar.open, bar.close) <= bar.high
            and bar.volume >= 0
        ):
            raise ValueError("Invalid OHLCV data")
        if previous is not None and (
            bar.time <= previous or (crypto and bar.time - previous != 900)
        ):
            raise ValueError("Invalid order or gaps in historical bars")
        if not crypto:
            if (
                bar.time != session_open(day(bar.time))
                or datetime.fromtimestamp(bar.time, EASTERN).weekday() >= 5
            ):
                raise ValueError(
                    "Expected one US equity bar at 09:30 Eastern per trading session"
                )
            if previous is not None and bar.time - previous > 5 * DAY:
                raise ValueError("Extended gap in daily history")
        previous = bar.time
    if crypto:
        if [b.time for b in bars if b.time >= start] != list(range(start, end, 900)):
            raise ValueError("Replay requires complete 15m bars from midnight UTC")
    elif bars[0].time > start + 5 * DAY or bars[-1].time < end - 5 * DAY:
        raise ValueError("Daily history does not cover the requested window")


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
                validate_bars(data, True, start, end)
                return data, "Hyperliquid Testnet"
            if os.getenv("QLIB_ROOT"):
                try:
                    data = local_daily(symbol, start - 330 * DAY, end)
                    validate_bars(data, False, start, end)
                    return data, "Local daily OHLCV"
                except (IndexError, ValueError, OSError):
                    pass
            data = public_daily(symbol, start - 330 * DAY, end)
            validate_bars(data, False, start, end)
            return data, "Yahoo Finance daily"
        except (httpx.HTTPError, KeyError, ValueError, TypeError, IndexError):
            raise HTTPException(503, "Market data temporarily unavailable") from None


def observation_time(bar, crypto):
    # Unix seconds are inclusive. A daily equity bar can close early, so use
    # 16:00 ET as a conservative availability bound before the next session.
    if crypto:
        return bar.time + 899
    session = datetime.fromtimestamp(bar.time, EASTERN)
    return int(session.replace(hour=16, minute=0, second=0).timestamp())


def _holding_summary(trades, requested, last_close, crypto, policy, triggered):
    """One replay can build one position through several entries, then close it once."""
    entries = sum(fill["role"] == "entry" for fill in trades)
    exits = len(trades) - entries
    status = "closed" if exits else "open" if entries else "no_entry"
    elapsed = actual = rounded = None
    no_entry_reason = None
    if not entries:
        note = no_entry_reason = _no_entry_reason(policy, triggered, crypto)
    else:
        # All lots follow the first fill's clock. The last close marks an open
        # position without implying a sale or counting time after the sample.
        until = trades[-1]["time"] if exits else last_close
        elapsed = (until - trades[0]["time"]) // 60
        if not exits:
            note = (
                f"Open at the last sampled close after {elapsed} minutes. "
                "The final value uses that close. No exit filled."
            )
        else:
            actual = elapsed
            reason = trades[-1]["reason"]
            if reason == "Holding limit":
                rounded = actual > requested
                if rounded:
                    timing = "15-minute bar" if crypto else "trading session"
                    note = (
                        f"The {requested}-minute limit fell between available opens. "
                        f"The next {timing} opened after {actual} minutes."
                    )
                else:
                    note = f"The exit filled at the requested {actual}-minute limit."
            else:
                note = (
                    f"The {reason.lower()} signal led to a next-open exit after {actual} minutes. "
                    f"The requested holding limit was {requested} minutes."
                )
    if policy == "daily_until_first_entry":
        scope = (
            "Replay assumes a fresh authorization each UTC day until the first entry."
        )
        if entries:
            scope += f" Entry filled on {day(trades[0]['time'])} UTC."
        note = f"{scope} {note}"
    return {
        "replay_entry_policy": policy,
        "no_entry_reason": no_entry_reason,
        "entry_count": entries,
        "exit_count": exits,
        "fill_count": len(trades),
        "round_trip_count": int(status == "closed"),
        "position_status": status,
        "requested_hold_minutes": requested,
        "actual_hold_minutes": actual,
        "elapsed_hold_minutes": elapsed,
        "holding_rounded_up": rounded,
        "holding_note": note,
    }


def _entry_policy(plan):
    if plan.mode == "Watch":
        return "watch_only"
    # The planner sets a UTC-midnight expiry for a "today" instruction.
    return "daily_until_first_entry" if plan.expires_at is not None else "single_window"


def _no_entry_reason(policy, triggered, crypto):
    if policy == "watch_only":
        return "Watch records alerts only and cannot fill orders."
    if not triggered:
        return "The entry condition never matched a completed bar in this window."
    if policy == "daily_until_first_entry":
        if not crypto:
            return (
                "Daily bars confirm the signal at the close. The next session "
                "opens after that day's UTC deadline."
            )
        return "Every signal arrived on the last bar of its UTC day, too late for a same-day fill."
    return "The first signal arrived on the final bar. No next open was available in this window."


def replay(plan: Plan, days=30, end=None, series=None):
    end = now() // DAY * DAY if end is None else end
    if days <= 0 or end % DAY:
        raise HTTPException(422, "Replay needs complete UTC days ending at midnight")
    start = end - days * DAY
    bars, source = series or MarketDataProvider.history(plan.symbol, days, end)
    bars = [b for b in bars if b.time < end]
    start_i = next((i for i, b in enumerate(bars) if b.time >= start), len(bars))
    sample = bars[start_i:]
    if len(sample) < 2 or not enough(plan.entry, start_i):
        raise HTTPException(422, "Missing history or indicator warmup")
    crypto = plan.symbol in CRYPTO
    try:
        validate_bars(bars, crypto, start, end)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    fee = Decimal("0.00045" if crypto else "0.0001")
    slip = Decimal("0.0005")
    unit = Decimal(
        "0.0001" if plan.symbol == "ETH" else "0.00001" if crypto else "0.000001"
    )
    sign = 1 if plan.side == "buy" else -1
    initial = cash = Decimal(10000)
    notional = Decimal(plan.amount)
    first = Decimal(str(sample[0].open))
    reference = None
    if plan.basis == "instruction":
        # A present-day quote would leak future information into this replay.
        known = (
            plan.reference_time is not None
            and plan.reference_time <= sample[0].time
            and plan.reference is not None
        )
        if known:
            try:
                quote = Decimal(plan.reference)
            except InvalidOperation:
                raise HTTPException(422, "Invalid instruction quote") from None
            if not quote.is_finite() or quote <= 0:
                raise HTTPException(422, "Invalid instruction quote")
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
    fees = slippage = Decimal(0)
    unrounded = []
    pending = None
    policy = _entry_policy(plan)
    daily = policy == "daily_until_first_entry"
    exit_signal = None
    lots = []
    entered = 0

    def trade(b, enter, signal, why, price):
        nonlocal cash, fees, slippage
        direction = sign if enter else -sign
        price = Decimal(str(price))
        execution = price * (1 + direction * slip)
        if enter:
            qty = (notional / plan.installments / execution).quantize(
                unit, rounding=ROUND_DOWN
            )
            if not qty:
                raise HTTPException(
                    422, "Allocation per installment is below the quantity increment"
                )
        else:
            qty = sum(q for _, q, _ in lots)
        charge = execution * qty * fee
        if enter:
            # Reserve the filled cost basis for either side, just as the simulation worker does.
            reserved = sum(q * p for _, q, p in lots)
            if reserved + execution * qty + charge + fees > initial:
                raise HTTPException(
                    422, "Allocation including fees exceeds simulated account capital"
                )
            lots.append((b.time, qty, execution))
        fees += charge
        slippage += qty * abs(price - execution)
        cash -= direction * qty * execution + charge
        trades.append(
            dict(
                time=b.time,
                signal_time=signal,
                side="buy" if direction > 0 else "sell",
                role="entry" if enter else "exit",
                price=format(execution, "f"),
                quantity=format(qty, "f"),
                fee=money(charge, 8),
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
        if lots and not exit_signal:
            # A calendar deadline can pass between sessions. Honor the known
            # deadline at the first eligible open, before any new installment.
            deadline = lots[0][0] + 60 * plan.exit_minutes
            if b.time >= deadline:
                exit_signal = (deadline - 1, "Holding limit")
        if exit_signal:
            trade(b, False, *exit_signal, b.open)
            exit_signal = None
            pending = None
            entered = plan.installments
        if (
            pending is not None
            and entered < plan.installments
            and (not daily or day(pending) == d)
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
                max(
                    observation_time(bars[i - 1], crypto),
                    lots[0][0] + entered * plan.interval_days * DAY - 1,
                ),
                "Scheduled entry",
                b.open,
            )
            entered += 1
        pending = None
        close = Decimal(str(b.close))
        if lots:
            held += 1
            avg = sum(q * p for _, q, p in lots) / sum(q for _, q, _ in lots)
            move = sign * (close / avg - 1) * 100
            if plan.stop_pct and move <= -Decimal(str(plan.stop_pct)):
                exit_signal = (observed_at, "Stop loss")
            elif plan.take_pct and move >= Decimal(str(plan.take_pct)):
                exit_signal = (observed_at, "Take profit")
            elif observed_at + 1 >= lots[0][0] + 60 * plan.exit_minutes:
                exit_signal = (observed_at, "Holding limit")
        base = opening if reference is None else reference["price"]
        if matches(plan.entry, bars, i, base):
            if d not in first_hits:
                first_hits[d] = dict(
                    date=d, signal_time=observed_at, reference=str(base)
                )
            # Each UTC day can supply a fresh signal until the first entry.
            # A previous day's expired signal can never carry into today's open.
            if policy != "watch_only" and not entered:
                pending = observed_at
        value = cash + sign * sum(q for _, q, _ in lots) * close
        unrounded.append(float(value))
        price_return = close / first - 1
        benchmark = initial + notional * price_return
        curve.append(
            dict(
                time=b.time,
                as_of=observed_at,
                price=b.close,
                equity=money(value),
                benchmark=money(benchmark),
            )
        )
    frame = pl.DataFrame({"value": unrounded})
    values = frame["value"].to_numpy()
    peaks = np.maximum.accumulate(np.r_[float(initial), values])[1:]
    drawdowns = 100 * (1 - values / peaks)
    daily_equity = np.array(
        [values[j - 1] for j in list(day_index.values())[1:] + [len(values)]]
    )
    changes = np.diff(np.r_[float(initial), daily_equity])
    pnl = value - initial
    digest = hashlib.sha256(
        "".join(b.model_dump_json() for b in bars).encode()
    ).hexdigest()
    # Crypto timestamps label the final second inclusively. Count the whole
    # bar. Daily equity observations already use the session close boundary.
    holding = _holding_summary(
        trades,
        plan.exit_minutes,
        curve[-1]["as_of"] + int(crypto),
        crypto,
        policy,
        bool(first_hits),
    )
    closed = holding["position_status"] == "closed"
    # No other strategies, balances or external cash flows enter this run.
    # The strategy's contribution in percentage points therefore equals the
    # isolated portfolio's percentage return, even with unused cash.
    portfolio_return = round(float(100 * pnl / initial), 8)
    impact = money(pnl, 8)
    data = dict(
        label="Historical replay",
        replay_version=2,
        source=source,
        data_version=digest,
        symbol=plan.symbol,
        start=start,
        end=end,
        interval="15m" if crypto else "1d",
        sample_size=len(sample),
        initial_capital=money(initial),
        final_value=money(value),
        profit_loss=money(pnl),
        profit_loss_exact=impact,
        return_scope="isolated_replay",
        account_impact_usd=impact,
        account_impact_pp=portfolio_return,
        portfolio_return_pct=portfolio_return,
        total_return_pct=portfolio_return,
        allocation_usd=money(notional),
        allocation_return_pct=round(float(100 * pnl / notional), 8),
        max_drawdown_pct=round(float(max(drawdowns)), 6),
        **holding,
        trade_count=holding["fill_count"],
        closed_trade_count=holding["round_trip_count"],
        trading_costs=money(fees + slippage),
        fees=money(fees, 8),
        slippage=money(slippage, 8),
        time_in_market_pct=100 * held / len(sample),
        benchmark_return_pct=round(float(100 * (benchmark - initial) / initial), 8),
        benchmark_price_return_pct=round(float(100 * price_return), 8),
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
            "One hypothetical run. Trigger days count distinct UTC days meeting the rule, even after the single run ends.",
            sampling_note(plan.symbol),
            "Signals use completed bars. Next-open fills. Time limits round up to bar resolution.",
            f"{fee * 100:.3f}% fee plus 0.05% slippage per fill. Funding, dividends and borrow excluded.",
            "Open positions use the final close. The cost-free benchmark invests the planned budget at the first open and holds to the final close.",
            "Benchmark return uses the same starting account. Benchmark price return measures the underlying price change.",
            "This isolated replay uses hypothetical capital. The strategy is the only source of profit or loss, so its contribution in percentage points equals the replay portfolio return in percent.",
            "Allocation return divides net profit or loss by the full planned budget, including unfilled installments. Portfolio return includes idle cash and uses initial capital.",
            "Drawdown measures the drop from running peak equity. Statistics use unrounded equity.",
            "Each entry or exit fill counts once. A round trip includes all installments and a closing fill. Win rate uses closed positions only. Time in market is the percentage of sampled bars held.",
            "Short, selected sample. No statistical significance or future performance inferred.",
        ],
    )
    if plan.installments > 1:
        data["assumptions"].append(
            "Installments follow elapsed days from the first fill. Exits take priority at the first available open."
        )
    if reference is not None:
        data["assumptions"].append(
            "The first sample open stands in for an instruction quote unavailable at replay start."
            if reference["proxy"]
            else "A known instruction quote remains fixed throughout replay."
        )
    if daily:
        data["assumptions"].append(
            "Replay assumes a new one-day authorization each UTC day until the first entry. "
            "The next open must be on the signal day. The running rule expires once and does not renew."
        )
    if plan.mode == "Watch":
        data["assumptions"].append("Watch records triggers and holds cash throughout.")
    if not crypto:
        data["assumptions"].append(
            "US equity bars open at 09:30 ET. Close signals become available at 16:00 ET, including early closes. The source supplies trading dates."
        )
    return data
