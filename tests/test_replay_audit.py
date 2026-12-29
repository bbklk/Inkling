"""Independent replay checks using fixed prices, UTC timestamps and Decimal arithmetic."""

from datetime import UTC, datetime
from decimal import ROUND_DOWN, Decimal

import pytest
from fastapi import HTTPException

from inkling import history
from inkling.history import DAY, MarketDataProvider, replay
from inkling.market import Bar
from inkling.rules import Condition, Plan, enough, matches

START = int(datetime(2026, 3, 5, tzinfo=UTC).timestamp())


def bar(time, price=100, *, close=None, low=None, volume=1):
    close = price if close is None else close
    return Bar(
        time=time,
        open=price,
        high=max(price, close),
        low=min(price, close) if low is None else low,
        close=close,
        volume=volume,
    )


def crypto(days=1, warmup=0):
    return [bar(START + i * 900) for i in range(-warmup, 96 * days)]


def run(bars, days=1, **options):
    return replay(Plan(**options), days, START + days * DAY, (bars, "synthetic"))


def sessions():
    # Thursday/Friday and Monday/Tuesday across the March 8 US DST transition.
    return [
        bar(START + d * DAY + (14 if d < 3 else 13) * 3600 + 1800) for d in [0, 1, 4, 5]
    ]


def test_holding_deadline_in_market_closure_precedes_scheduled_add():
    bars = sessions()
    result = run(
        bars,
        days=6,
        symbol="SPY",
        installments=2,
        interval_days=2,
        exit_minutes=2 * 1440,
    )
    buy, sell = result["trades"]
    assert [buy["side"], sell["side"]] == ["buy", "sell"]
    assert buy["time"] == bars[1].time and sell["time"] == bars[2].time
    assert sell["reason"] == "Holding limit"
    assert buy["signal_time"] == START + 21 * 3600
    assert sell["signal_time"] == buy["time"] + 2 * DAY - 1
    assert result["curve"][2]["as_of"] == START + 4 * DAY + 20 * 3600
    assert all(t["signal_time"] < t["time"] for t in result["trades"])


def test_daily_series_rejects_inverted_clocks_and_partial_days():
    bars = sessions()
    with pytest.raises(HTTPException, match="09:30"):
        run([bars[0], bar(bars[0].time + 900), *bars[1:]], days=6, symbol="SPY")
    with pytest.raises(HTTPException, match="midnight"):
        replay(Plan(symbol="SPY"), 2, bars[1].time + 1, (bars, "synthetic"))
    with pytest.raises(HTTPException, match="09:30"):
        run([*bars[:2], bar(bars[1].time + DAY), *bars[2:]], days=6, symbol="SPY")


def test_public_us_sessions_follow_eastern_time_across_dst(monkeypatch):
    bars = sessions()
    fields = {
        name: [getattr(b, name) for b in bars]
        for name in ("open", "close", "high", "low", "volume")
    }
    payload = {"timestamp": [b.time for b in bars], "indicators": {"quote": [fields]}}
    response = history.httpx.Response(
        200,
        request=history.httpx.Request("GET", "https://example.invalid"),
        json={"chart": {"result": [payload]}},
    )
    monkeypatch.setattr(history.httpx, "get", lambda *a, **kw: response)
    assert history.public_daily("SPY", START, START + 6 * DAY) == bars
    fields["close"][1] = None
    incomplete = history.httpx.Response(
        200, request=response.request, json={"chart": {"result": [payload]}}
    )
    monkeypatch.setattr(history.httpx, "get", lambda *a, **kw: incomplete)
    with pytest.raises(ValueError):
        history.public_daily("SPY", START, START + 6 * DAY)


@pytest.mark.parametrize("invalid", ["high", "close", "gap"])
def test_bad_crypto_feed_is_not_cached(monkeypatch, invalid):
    calls = []

    def load(*args):
        bars = crypto(warmup=2)
        calls.append(args)
        if len(calls) == 1:
            if invalid == "high":
                bars[1].high = 99
            elif invalid == "close":
                bars[1].close = float("nan")
            else:
                bars.pop(1)
        return bars

    monkeypatch.setattr(history, "candles", load)
    market = MarketDataProvider.history
    market.cache_clear()
    try:
        with pytest.raises(HTTPException) as error:
            market("ETH", 1, START + DAY)
        assert error.value.status_code == 503
        assert market("ETH", 1, START + DAY)[0] == crypto(warmup=2)
        assert len(calls) == 2
    finally:
        market.cache_clear()


@pytest.mark.parametrize(
    ("op", "required"),
    [
        ("above_sma", 3),
        ("bounce", 3),
        ("breakout", 4),
        ("volume", 4),
        ("rsi_below", 4),
        ("rsi_above", 4),
        ("rsi_recovery", 5),
    ],
)
def test_warmup_boundaries_and_no_future_dependency(op, required):
    entry = Condition(op=op, period=4, value=50)
    bars = crypto(warmup=required)
    assert not enough(entry, required - 1)
    assert enough(entry, required)
    assert not matches(entry, bars, required - 1, 100)
    with pytest.raises(HTTPException, match="warmup"):
        run(bars[1:], entry=entry)
    full = run(bars, entry=entry)
    bars[-1] = bar(bars[-1].time, 200, volume=2000)
    revised = run(bars, entry=entry)
    assert full["curve"][:-1] == revised["curve"][:-1]
    assert full["trades"] == revised["trades"]
    assert len(full["curve"]) == 96 and full["curve"][0]["time"] == START


def test_nested_not_does_not_turn_missing_lookback_into_entry():
    entry = Condition(
        op="not",
        children=[
            Condition(
                op="any",
                children=[
                    Condition(op="above_sma", period=2),
                    Condition(op="rsi_recovery", period=200, value=30),
                ],
            )
        ],
    )
    bars = crypto(warmup=201)
    assert not matches(entry, bars, 200, 100)
    assert matches(entry, bars, 201, 100)
    with pytest.raises(HTTPException, match="warmup"):
        run(bars[1:], entry=entry)
    assert run(bars, entry=entry)["daily_first_hits"][0]["signal_time"] == START + 899


@pytest.mark.parametrize(("side", "sign"), [("buy", 1), ("sell", -1)])
def test_fill_ledger_and_denominators_are_independently_reproducible(side, sign):
    bars = crypto()
    bars[1] = bar(START + 900, 120)
    bars[2:] = [bar(b.time, 110) for b in bars[2:]]
    result = run(bars, amount="250", side=side)
    entry, exit_ = result["trades"]
    buy_px = Decimal(120) * (1 + sign * Decimal("0.0005"))
    exit_px = Decimal(110) * (1 - sign * Decimal("0.0005"))
    qty = (250 / buy_px).quantize(Decimal("0.0001"), rounding=ROUND_DOWN)
    fees = qty * (buy_px + exit_px) * Decimal("0.00045")
    slip = qty * 230 * Decimal("0.0005")
    pnl = sign * qty * (exit_px - buy_px) - fees
    assert Decimal(entry["quantity"]) == Decimal(exit_["quantity"]) == qty
    assert Decimal(entry["price"]) == buy_px and Decimal(exit_["price"]) == exit_px
    for key, value in [("fees", fees), ("slippage", slip), ("profit_loss_exact", pnl)]:
        assert abs(Decimal(result[key]) - value) <= Decimal("0.000000005")
    assert result["trading_costs"] == f"{fees + slip:.2f}"
    assert result["total_return_pct"] == pytest.approx(float(pnl / 100), abs=1e-8)
    assert result["allocation_return_pct"] == pytest.approx(
        float(pnl * 100 / 250), abs=1e-8
    )
    assert result["benchmark_price_return_pct"] == 10
    assert result["benchmark_return_pct"] == 0.25
    assert result["curve"][-1]["benchmark"] == "10025.00"
    assert result["trade_count"] == 2 and result["closed_trade_count"] == 1
    assert result["replay_version"] == 2


def test_subcent_gain_keeps_sign_for_returns_and_win_statistics():
    bars = crypto()
    bars[2:] = [bar(b.time, 100.25) for b in bars[2:]]
    result = run(bars, amount="1")
    assert result["profit_loss"] == "0.00"
    assert 0 < Decimal(result["profit_loss_exact"]) < Decimal("0.005")
    assert result["total_return_pct"] > 0 and result["win_rate_pct"] == 100
    assert result["max_drawdown_pct"] > 0


@pytest.mark.parametrize("side", ["buy", "sell"])
def test_entry_reserves_fees_inside_the_simulated_budget(side):
    with pytest.raises(HTTPException, match="fees"):
        run(crypto(), amount="9999.99", side=side)
    assert run(crypto(), amount="9990", side=side)["trade_count"] == 2


def test_open_installments_marked_to_close_without_invented_exit_fees():
    bars = crypto(days=3)
    bars[97:] = [bar(b.time, 80) for b in bars[97:]]
    result = run(
        bars, days=3, amount="100", installments=2, interval_days=1, exit_minutes=43200
    )
    fills = result["trades"]
    assert [f["time"] for f in fills] == [START + 900, START + DAY + 900]
    assert all(f["side"] == "buy" for f in fills)
    pnl = sum(
        Decimal(f["quantity"]) * (80 - Decimal(f["price"])) - Decimal(f["fee"])
        for f in fills
    )
    assert abs(Decimal(result["profit_loss_exact"]) - pnl) <= Decimal("0.00000002")
    assert result["closed_trade_count"] == 0
    assert (
        result["win_rate_pct"] is result["best_trade"] is result["worst_trade"] is None
    )


def test_stop_uses_close_then_next_open_and_cancels_due_installment():
    bars = crypto(days=2)
    bars[96] = bar(START + DAY, 100, close=96)
    bars[97] = bar(START + DAY + 900, 75)
    result = run(
        bars,
        days=2,
        amount="100",
        installments=2,
        interval_days=1,
        exit_minutes=43200,
        stop_pct=3,
    )
    first, last = result["trades"]
    assert first["quantity"] == last["quantity"]
    assert last["reason"] == "Stop loss" and last["side"] == "sell"
    assert last["signal_time"] == START + DAY + 899
    assert last["time"] == START + DAY + 900 and Decimal(last["price"]) == Decimal(
        "74.9625"
    )


@pytest.mark.parametrize("quote", ["NaN", "Infinity", "not a price", "-100", "0"])
def test_bad_instruction_snapshot_is_rejected_only_if_known_at_sample_start(quote):
    params = {
        "basis": "instruction",
        "reference": quote,
        "entry": {"op": "drop", "value": 3},
    }
    with pytest.raises(HTTPException, match="Invalid instruction quote"):
        run(crypto(), reference_time=START, **params)
    result = run(crypto(), reference_time=START + DAY, **params)
    assert result["replay_reference"] == {
        "price": "100.0",
        "time": START,
        "proxy": True,
    }


def test_weekend_forces_no_early_dca_before_the_scheduled_interval():
    bars = sessions()
    result = run(
        bars,
        days=6,
        symbol="SPY",
        installments=2,
        interval_days=2,
        exit_minutes=30 * 1440,
    )
    buy, add = result["trades"]
    assert buy["time"] == bars[1].time
    assert add["time"] == bars[2].time and add["time"] >= buy["time"] + 2 * DAY
    assert add["reason"] == "Scheduled entry" and add["side"] == "buy"
    assert add["signal_time"] == buy["time"] + 2 * DAY - 1
    assert result["closed_trade_count"] == 0


def test_daily_history_cannot_silently_shorten_a_multiweek_window():
    with pytest.raises(HTTPException, match="cover"):
        run(sessions(), days=30, symbol="SPY")
    with pytest.raises(HTTPException, match="gap"):
        run(
            [*sessions(), bar(START + 12 * DAY + 13 * 3600 + 1800)],
            days=13,
            symbol="SPY",
        )


@pytest.mark.parametrize("side", ["buy", "sell"])
def test_one_isolated_position_can_have_multiple_entry_fills(side):
    bars = crypto(days=3)
    result = run(
        bars,
        days=3,
        side=side,
        amount="500",
        installments=2,
        interval_days=1,
        exit_minutes=2 * 1440,
    )
    assert result["return_scope"] == "isolated_replay"
    assert result["allocation_usd"] == "500.00"
    assert result["account_impact_usd"] == result["profit_loss_exact"]
    impact = Decimal(result["account_impact_usd"])
    assert impact < 0
    assert result["account_impact_pp"] == pytest.approx(
        float(100 * impact / 10000), abs=1e-8
    )
    assert (
        result["portfolio_return_pct"]
        == result["account_impact_pp"]
        == result["total_return_pct"]
    )
    assert result["allocation_return_pct"] == pytest.approx(
        float(100 * impact / 500), abs=1e-8
    )
    assert result["trigger_days"] == 3
    assert result["entry_count"] == 2 and result["exit_count"] == 1
    assert result["fill_count"] == result["trade_count"] == 3
    assert result["round_trip_count"] == result["closed_trade_count"] == 1
    assert [trade["role"] for trade in result["trades"]] == ["entry", "entry", "exit"]
    assert result["trades"][0]["side"] == result["trades"][1]["side"] == side
    assert result["trades"][2]["side"] != side
    assert result["position_status"] == "closed"
    assert (
        result["requested_hold_minutes"]
        == result["elapsed_hold_minutes"]
        == result["actual_hold_minutes"]
        == 2880
    )
    assert result["holding_rounded_up"] is False


def test_open_daily_position_marks_elapsed_time_at_the_last_close_across_dst():
    bars = sessions()
    result = run(bars, days=6, symbol="SPY", exit_minutes=7 * 1440)
    assert result["position_status"] == "open"
    assert result["actual_hold_minutes"] is result["holding_rounded_up"] is None
    # Friday 14:30 UTC entry through Tuesday 20:00 UTC valuation, including the weekend.
    assert result["elapsed_hold_minutes"] == 4 * 1440 + 330
    assert result["round_trip_count"] == result["exit_count"] == 0
    assert result["entry_count"] == result["fill_count"] == 1
    assert "Open" in result["holding_note"]


def test_later_session_open_extends_realized_duration_past_time_limit():
    result = run(sessions(), days=6, symbol="SPY", exit_minutes=2 * 1440)
    assert result["requested_hold_minutes"] == 2880
    assert result["actual_hold_minutes"] == 71 * 60
    assert result["holding_rounded_up"] is True
    assert "trading session" in result["holding_note"]


def test_stop_loss_exit_is_distinct_from_time_limit_rounding():
    bars = crypto()
    bars[1] = bar(bars[1].time, close=96)
    result = run(bars, stop_pct=3, exit_minutes=60)
    assert result["requested_hold_minutes"] == 60
    assert result["actual_hold_minutes"] == result["elapsed_hold_minutes"] == 15
    assert result["holding_rounded_up"] is None
    assert "stop loss" in result["holding_note"]


def test_watch_signals_have_no_trade_or_holding_duration():
    result = run(crypto(3), days=3, mode="Watch")
    assert result["trigger_days"] == 3
    assert result["entry_count"] == result["exit_count"] == 0
    assert result["round_trip_count"] == result["fill_count"] == 0
    assert result["position_status"] == "no_entry"
    assert result["elapsed_hold_minutes"] is result["actual_hold_minutes"] is None
    assert result["holding_rounded_up"] is None
    assert result["account_impact_usd"] == "0.00000000"
    assert result["portfolio_return_pct"] == result["allocation_return_pct"] == 0


def test_unfilled_installments_still_belong_to_the_planned_budget():
    result = run(
        crypto(), amount="100", installments=4, interval_days=7, exit_minutes=43200
    )
    assert result["entry_count"] == 1
    assert result["allocation_usd"] == "100.00"
    assert result["allocation_return_pct"] == pytest.approx(
        float(result["profit_loss_exact"]), abs=1e-8
    )
