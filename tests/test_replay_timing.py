"""Replay clock, reference and precision invariants on synthetic fixed prices."""

from datetime import datetime, UTC

import pytest
from fastapi import HTTPException

from inkling.history import DAY, replay
from inkling.market import Bar
from inkling.rules import Plan, Condition, matches


START = int(datetime(2026, 1, 1, tzinfo=UTC).timestamp())


def bar(i, price=100, low=None):
    return Bar(
        time=START + i * 900,
        open=price,
        high=price,
        low=low if low is not None else price,
        close=price,
        volume=10,
    )


def run(bars, days=1, **params):
    return replay(Plan(**params), days, START + days * DAY, (bars, "fixture"))


def test_close_signal_then_next_open_and_rounded_holding_time():
    bars = [bar(i, low=96 if i == 0 else None) for i in range(96)]
    result = run(bars, entry={"op": "drop", "value": 3})
    entry, exit_ = result["trades"]
    assert entry["signal_time"] == START + 899
    assert entry["time"] == START + 900
    assert exit_["signal_time"] == START + 1799
    assert exit_["time"] == START + 1800
    assert result["curve"][0]["as_of"] == START + 899
    assert float(result["trading_costs"]) > 0


def test_midnight_resets_daily_basis_and_keeps_intraday_counts_separate():
    bars = [bar(i) for i in range(192)]
    bars[95] = bar(95, low=96)
    bars[96:] = [
        bar(i, price=200, low=189 if i in (97, 98) else None) for i in range(96, 192)
    ]
    a, b = [
        run(bars, days=2, expires_at=START + DAY, entry={"op": "drop", "value": v})
        for v in [3, 5]
    ]
    assert a["trigger_days"] == 2 and b["trigger_days"] == 1
    assert a["trades"] == b["trades"] == []
    assert a["data_version"] == b["data_version"]
    assert [e["signal_time"] for e in a["daily_first_hits"]] == [
        START + DAY - 1,
        START + DAY + 1799,
    ]
    assert [e["reference"] for e in a["daily_first_hits"]] == ["100.0", "200.0"]


def test_fixed_reference_does_not_look_ahead():
    bars = [bar(i) for i in range(96)]
    params = dict(
        basis="instruction", entry={"op": "drop", "value": 5}, reference="110"
    )
    past = run(bars, reference_time=START - 1, **params)
    future = run(bars, reference_time=START + DAY + 5, **params)
    assert past["trigger_days"] == 1
    assert future["trigger_days"] == 0
    assert future["replay_reference"] == {
        "price": "100.0",
        "time": START,
        "proxy": True,
    }
    assert past["replay_reference"] == {
        "price": "110",
        "time": START - 1,
        "proxy": False,
    }


def test_watch_has_alerts_without_fills():
    result = run([bar(i) for i in range(96)], mode="Watch")
    assert result["trigger_days"] == 1
    assert result["trades"] == []
    assert result["profit_loss"] == "0.00"


def test_no_zero_quantity_fills():
    with pytest.raises(HTTPException) as exc:
        run([bar(i, price=5000) for i in range(96)], amount="1", installments=30)
    assert exc.value.status_code == 422


def test_dca_stays_on_schedule():
    bars = [bar(i) for i in range(288)]
    r = run(bars, days=3, installments=3, interval_days=1, exit_minutes=43200)
    assert [t["time"] for t in r["trades"]] == [START + 900 + i * DAY for i in range(3)]


def test_indicator_uses_minimum_history_and_never_reads_a_future_bar():
    bars = [bar(0), bar(1, price=110), bar(2, price=99)]
    cond = Condition(op="above_sma", period=2)
    assert matches(cond, bars, 1, 100)
    bars[2] = bar(2, price=9999)
    assert matches(cond, bars, 1, 100)


def test_excludes_later_data_from_fingerprint_and_curve():
    bars = [bar(i) for i in range(96)]
    assert run(bars) == run(bars + [bar(96, price=200)])


def test_gap_and_missing_midnight_are_blocking():
    bars = [bar(i) for i in range(96)]
    for idx in [0, 20]:
        with pytest.raises(HTTPException):
            run(bars[:idx] + bars[idx + 1 :])


def test_drop_includes_exact_tick_at_threshold():
    assert matches(
        Condition(op="drop", value=3), [bar(0, price=50.01, low=48.5097)], 0, 50.01
    )
