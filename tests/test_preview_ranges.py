from decimal import Decimal

import httpx
import pytest
from fastapi.testclient import TestClient

from inkling import api, market
from inkling.history import DAY, replay
from inkling.market import Bar
from inkling.rules import Plan

MIDNIGHT = 1798502400


@pytest.fixture
def feed(monkeypatch):
    clock = [MIDNIGHT + 907]
    calls = []

    def info(kind, **kwargs):
        calls.append(kind)
        if kind == "allMids":
            return {"ETH": "123.4", "BTC": "987.6"}
        req = kwargs["req"]
        step = 900000 if req["interval"] == "15m" else 3600000
        price = 100 if req["coin"] == "ETH" else 500
        return [
            dict(t=t, T=t + step - 1, o=price, h=price + 1, l=price - 1, c=price, v=1)
            for t in range(req["startTime"], req["endTime"] + 1, step)
        ]

    monkeypatch.setattr(market, "info", info)
    monkeypatch.setattr(api, "now", lambda: clock[0])
    monkeypatch.setattr(market, "now", lambda: clock[0])
    for f in [market.preview, market._preview_bars, market._preview_quotes]:
        f.cache_clear()
    with TestClient(api.app) as client:
        yield client, calls, clock
    for f in [market.preview, market._preview_bars, market._preview_quotes]:
        f.cache_clear()


def test_default_rolling_and_requested_calendar_days(feed):
    client, calls, clock = feed
    rolling = client.get("/api/preview").json()
    assert rolling["end"] == MIDNIGHT + 900
    assert rolling["start"] == rolling["end"] - DAY
    assert rolling["symbol"] == "ETH" and len(rolling["bars"]) == 96
    day = client.get("/api/preview?days=1").json()
    assert day["end"] == MIDNIGHT and day["start"] == MIDNIGHT - DAY
    assert day["interval"] == "15m" and len(day["bars"]) == 96
    assert not day["stale"] and day["fallback_reason"] is None
    month = client.get("/api/preview?symbol=BTC&days=30").json()
    assert month["days"] == 30 and month["interval"] == "1h"
    assert month["price"] == "987.6" and month["bars"][0]["open"] == 500
    assert [b["time"] for b in month["bars"]] == list(
        range(MIDNIGHT - 30 * DAY, MIDNIGHT, 3600)
    )
    clock[0] += 10
    again = client.get("/api/preview?symbol=BTC&days=30").json()
    assert again["bars"] == month["bars"] and again["as_of"] == clock[0]
    assert calls.count("allMids") == 2 and calls.count("candleSnapshot") == 3
    clock[0] += DAY
    refreshed = client.get("/api/preview?symbol=BTC&days=30").json()
    assert refreshed["end"] == MIDNIGHT + DAY and calls.count("candleSnapshot") == 4


def test_reject_unknown_assets_and_bad_windows_before_venue_io(feed):
    client, calls, _ = feed
    for query in ["symbol=SOL", "days=0", "days=-1", "days=31", "days=1.5"]:
        assert client.get("/api/preview?" + query).status_code == 422
    assert calls == []


def test_outage_never_substitutes_eth_for_btc_or_for_longer_windows(feed, monkeypatch):
    def offline(*args, **kwargs):
        raise httpx.ConnectError("offline")

    client, _, _ = feed
    monkeypatch.setattr(market, "info", offline)
    for query in ["symbol=BTC", "days=30", "symbol=BTC&days=7"]:
        assert client.get("/api/preview?" + query).status_code == 503
    sample = client.get("/api/preview?days=1").json()
    assert sample["stale"] and sample["fallback_reason"] and sample["symbol"] == "ETH"
    assert sample["start"] == sample["bars"][0]["time"]
    assert sample["end"] == sample["bars"][-1]["time"] + 900


def test_gaps_rejected_even_at_correct_bar_count(feed, monkeypatch):
    client, _, _ = feed
    original = market.candles

    def duplicate(*args):
        bars = original(*args)
        bars[-1] = bars[-2]
        return bars

    with monkeypatch.context() as m:
        m.setattr(market, "candles", duplicate)
        assert client.get("/api/preview?symbol=BTC&days=2").status_code == 503
    assert client.get("/api/preview?symbol=BTC&days=2").status_code == 200


def test_range_drag_in_both_directions_includes_non_hits_and_excludes_warmup():
    start = MIDNIGHT - 3 * DAY
    bars = []
    for i in range(-1, 288):
        px = 100 if i < 96 else 200
        low = {-1: 10, 1: 94, 2: 95, 97: 192}.get(i, px)
        bars.append(
            Bar(time=start + i * 900, open=px, high=px, low=low, close=px, volume=1)
        )
    sample = (bars, "fixture")

    def test_at(drop):
        return replay(Plan(entry={"op": "drop", "value": drop}), 3, MIDNIGHT, sample)

    ranges = test_at(5)["daily_ranges"]
    assert [(r["open"], r["low"]) for r in ranges] == [
        (100, 94),
        (200, 192),
        (200, 200),
    ]
    for threshold in [5, 3, 6, 7]:
        result = test_at(threshold)
        assert result["day_open"] == {r["date"]: r["open"] for r in ranges}
        assert result["daily_ranges"] == ranges
        assert result["trigger_dates"] == [
            r["date"]
            for r in ranges
            if Decimal(str(r["low"]))
            <= Decimal(str(r["open"])) * (100 - threshold) / 100
        ]
