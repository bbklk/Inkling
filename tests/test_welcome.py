"""Public replay is a read-only projection of the same historical calculation."""

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from inkling import history, market, welcome
from inkling.rules import Condition, Plan

MIDNIGHT = 1798502400
URL = "/api/preview/replay"


@pytest.fixture
def feed(monkeypatch):
    clock = [MIDNIGHT + 910]
    requests = []

    def candles(symbol, start, end):
        requests.append((symbol, start, end))
        result = []
        for t in range(start, end, 900):
            price = 100 if symbol == "ETH" else 1000
            # Two hits per day, only the first counts. Every close stays flat.
            low = 0.97 * price if t % history.DAY in (900, 3600) else price
            result.append(
                market.Bar(
                    time=t, open=price, low=low, high=price, close=price, volume=2
                )
            )
        return result

    monkeypatch.setattr(market, "now", lambda: clock[0])
    monkeypatch.setattr(history, "candles", candles)
    app = FastAPI()
    app.include_router(welcome.router)
    caches = [history.MarketDataProvider.history, welcome._replay]
    for cache in caches:
        cache.cache_clear()
    with TestClient(app) as client:
        yield client, requests, clock
    for cache in caches:
        cache.cache_clear()


@pytest.mark.parametrize(("symbol", "days"), [("ETH", 1), ("ETH", 7), ("BTC", 30)])
def test_replay_matches_engine_without_session(feed, symbol, days):
    client, _, _ = feed
    params = {} if days == 1 else {"symbol": symbol, "days": days, "drop_pct": 3}
    response = client.get(URL, params=params)
    assert response.status_code == 200
    assert "set-cookie" not in response.headers
    body = response.json()
    assert body["symbol"] == symbol and body["days"] == days
    assert body["start"] == MIDNIGHT - days * history.DAY
    assert body["end"] == MIDNIGHT and body["interval"] == "15m"
    assert len(body["curve"]) == body["sample_size"] == days * 96
    assert body["mode"] == "Simulation" and body["execution_enabled"] is False
    assert body["basis"] == "utc_open" and body["drop_pct"] == 3
    assert body["amount"] == "100" and body["exit_minutes"] == 5
    plan = Plan(symbol=symbol, amount="100", entry=Condition(op="drop", value=3))
    expected = history.replay(plan, days, MIDNIGHT)
    for field in expected.keys() & body.keys():
        assert body[field] == expected[field], field
    assert body["trigger_days"] == len(body["daily_first_hits"]) == days
    assert body["trade_count"] == 2
    buy, sell = body["trades"]
    assert buy["signal_time"] == body["curve"][1]["as_of"]
    assert buy["time"] == body["curve"][2]["time"]
    assert sell["time"] == body["curve"][3]["time"]
    assert float(body["trading_costs"]) > float(buy["fee"]) + float(sell["fee"]) > 0


def test_cache_keys_and_public_projection(feed, monkeypatch):
    client, requests, clock = feed
    runs = []
    engine = history.replay

    def audited(plan, **args):
        runs.append(plan)
        result = engine(plan, **args)
        result["user_id"] = "private-value"
        result["trades"][0]["address"] = "private-value"
        return result

    monkeypatch.setattr(history, "replay", audited)
    response = client.get(URL)
    assert "private-value" not in response.text
    clock[0] += 3600
    assert client.get(URL + "?days=1&symbol=ETH&drop_pct=3.0").json() == response.json()
    assert len(runs) == 1
    assert client.get(URL + "?symbol=BTC").json()["symbol"] == "BTC"
    assert client.get(URL + "?days=2").json()["days"] == 2
    assert client.get(URL + "?drop_pct=2.5").json()["drop_pct"] == 2.5
    assert len(runs) == 4 and len(requests) == 3
    clock[0] += history.DAY
    assert client.get(URL).json()["end"] == MIDNIGHT + history.DAY
    assert len(runs) == 5 and len(requests) == 4


def test_no_hit_is_a_valid_simulation(feed):
    client, _, _ = feed
    data = client.get(URL + "?drop_pct=3.01").json()
    assert data["trigger_days"] == data["trade_count"] == 0
    assert data["trades"] == data["daily_first_hits"] == []
    assert data["trading_costs"] == data["profit_loss"] == "0.00"


@pytest.mark.parametrize(
    "query",
    [
        "days=0",
        "days=31",
        "days=1.2",
        "symbol=SPY",
        "drop_pct=0",
        "drop_pct=-1",
        "drop_pct=100",
        "drop_pct=nan",
        "drop_pct=inf",
        "exit_minutes=0",
        "exit_minutes=15",
        "exit_minutes=60.5",
        "exit_minutes=1441",
        "exit_minutes=tomorrow",
        "amount=100",
        "mode=Testnet",
    ],
)
def test_only_public_parameters(feed, query):
    client, requests, _ = feed
    assert client.get(f"{URL}?{query}").status_code == 422
    assert not requests


def test_unavailable_data_never_changes_the_requested_window(feed, monkeypatch):
    client, _, _ = feed

    def offline(*args):
        raise httpx.ConnectError("offline")

    with monkeypatch.context() as patch:
        patch.setattr(history, "candles", offline)
        assert client.get(URL).status_code == 503
        assert client.get(URL + "?symbol=BTC&days=7").status_code == 503
    with monkeypatch.context() as patch:
        patch.setattr(history, "candles", lambda *args: [])
        assert client.get(URL).status_code == 503
    assert client.get(URL).status_code == 200


def test_openapi_exposes_the_public_result_and_only_get(feed):
    client, _, _ = feed
    schema = client.get("/openapi.json").json()
    path = schema["paths"][URL]
    assert set(path) == {"get"}
    parameters = {p["name"]: p["schema"] for p in path["get"]["parameters"]}
    assert parameters["exit_minutes"]["enum"] == [5, 60, 1440]
    assert parameters["exit_minutes"]["default"] == 5
    result = path["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    assert result["$ref"].endswith("/WelcomeReplay")
    props = schema["components"]["schemas"]["WelcomeReplay"]["properties"]
    assert props["execution_enabled"]["const"] is False
    assert client.post(URL).status_code == 405


def test_last_bar_signal_has_no_future_open_to_fill(feed, monkeypatch):
    client, _, _ = feed
    original = history.candles

    def final_bar(*args):
        bars = original(*args)
        bars[-1].low = 95
        return bars

    monkeypatch.setattr(history, "candles", final_bar)
    data = client.get(URL + "?drop_pct=5").json()
    assert data["trigger_days"] == 1
    assert data["daily_first_hits"][0]["signal_time"] == data["end"] - 1
    assert data["trades"] == [] and data["trade_count"] == 0


def test_invalid_history_rejected_as_unavailable(feed, monkeypatch):
    client, _, _ = feed
    original = history.candles

    def invalid(*args):
        bars = original(*args)
        bars[-1].low = -1
        return bars

    monkeypatch.setattr(history, "candles", invalid)
    assert client.get(URL).status_code == 503
    assert welcome._replay.cache_info().currsize == 0


def test_holding_limits_isolate_replays_and_reuse_candles(feed, monkeypatch):
    client, requests, _ = feed
    engine = history.replay
    calls = []

    def inspect(plan, **kwargs):
        calls.append(plan)
        return engine(plan, **kwargs)

    monkeypatch.setattr(history, "replay", inspect)
    params = {"days": 2, "symbol": "BTC", "drop_pct": 2.5}
    default = client.get(URL, params=params).json()
    for minutes, seconds in [(5, 900), (60, 3600), (1440, 86400), (60, 3600)]:
        response = client.get(URL, params={**params, "exit_minutes": minutes})
        assert response.status_code == 200
        data = response.json()
        assert data["exit_minutes"] == minutes
        if minutes == 5:
            assert data == default
        buy, sell = data["trades"]
        assert sell["time"] - buy["time"] == seconds
        assert sell["reason"] == "Holding limit"
        for field in [
            "daily_first_hits",
            "data_version",
            "fees",
            "slippage",
            "amount",
            "mode",
            "execution_enabled",
        ]:
            assert data[field] == default[field]
    assert calls == [
        Plan(
            symbol="BTC",
            amount="100",
            entry=Condition(op="drop", value=2.5),
            exit_minutes=minutes,
        )
        for minutes in (5, 60, 1440)
    ]
    assert len(requests) == 1


def test_full_day_hold_has_no_forced_exit_at_sample_end(feed):
    client, _, _ = feed
    data = client.get(URL + "?exit_minutes=1440").json()
    assert data["trade_count"] == 1 and data["closed_trade_count"] == 0
    assert data["trades"][0]["side"] == "buy"
    assert data["execution_enabled"] is False


def test_welcome_separates_completed_and_open_holding_periods(feed):
    client, _, _ = feed
    closed = client.get(URL).json()
    assert closed["return_scope"] == "isolated_replay"
    assert closed["account_impact_usd"] == closed["profit_loss_exact"]
    assert (
        closed["account_impact_pp"]
        == closed["portfolio_return_pct"]
        == closed["total_return_pct"]
    )
    assert closed["allocation_usd"] == "100.00"
    assert closed["allocation_return_pct"] == pytest.approx(
        float(closed["profit_loss_exact"]), abs=1e-8
    )
    assert closed["trigger_days"] == closed["round_trip_count"] == 1
    assert closed["entry_count"] == closed["exit_count"] == 1
    assert closed["fill_count"] == len(closed["trades"]) == 2
    assert [t["role"] for t in closed["trades"]] == ["entry", "exit"]
    assert closed["position_status"] == "closed"
    assert closed["requested_hold_minutes"] == 5
    assert closed["actual_hold_minutes"] == closed["elapsed_hold_minutes"] == 15
    assert closed["holding_rounded_up"] is True
    assert (
        "5-minute" in closed["holding_note"]
        and "15-minute bar" in closed["holding_note"]
    )
    active = client.get(URL + "?exit_minutes=1440").json()
    assert active["position_status"] == "open"
    assert active["requested_hold_minutes"] == 1440
    assert active["elapsed_hold_minutes"] == 1410
    assert active["actual_hold_minutes"] is active["holding_rounded_up"] is None
    assert active["round_trip_count"] == active["exit_count"] == 0
    assert active["fill_count"] == active["entry_count"] == 1


def test_welcome_schema_accepts_earlier_records_without_inventing_interpretation(feed):
    client, _, _ = feed
    body = client.get(URL).json()
    earlier = {
        key: value
        for key, value in body.items()
        if welcome.WelcomeReplay.model_fields[key].is_required()
    }
    for trade in earlier["trades"]:
        trade.pop("role")
    model = welcome.WelcomeReplay.model_validate(earlier)
    assert model.trade_count == 2 and model.trades[0].role is None
    assert model.portfolio_return_pct is model.actual_hold_minutes is None
    assert model.return_scope is model.position_status is None
