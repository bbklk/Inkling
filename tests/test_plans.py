import pytest
from conftest import signup

from inkling import strategies
from inkling.history import DAY, MarketDataProvider, replay
from inkling.market import Bar
from inkling.planner import analyze, question, suggestions
from inkling.rules import Plan


def candles(symbol, days, end):
    if symbol not in {"ETH", "BTC"}:
        from datetime import UTC, datetime
        from zoneinfo import ZoneInfo

        sessions = []
        for t in range(end - (days + 330) * DAY, end, DAY):
            date = datetime.fromtimestamp(t, UTC)
            if date.weekday() < 5:
                opening = date.replace(
                    hour=9, minute=30, tzinfo=ZoneInfo("America/New_York")
                )
                sessions.append(
                    Bar(
                        time=int(opening.timestamp()),
                        open=100,
                        close=100,
                        low=94,
                        high=101,
                        volume=10,
                    )
                )
        return sessions, "fixture"
    return [
        Bar(
            time=end - days * DAY + 900 * i,
            open=100,
            close=100,
            low=96 if i % 2 else 94,
            high=101,
            volume=10,
        )
        for i in range(days * 96)
    ], "fixture"


def test_daily_replay():
    end = 100 * DAY
    a, b = [
        replay(Plan(entry=dict(op="drop", value=x)), 30, end, candles("ETH", 30, end))
        for x in [3, 5]
    ]
    assert a["data_version"] == b["data_version"]
    assert 0 < b["trigger_days"] <= a["trigger_days"] == 30
    assert a["trades"][0]["time"] > a["trades"][0]["signal_time"]
    assert float(a["trading_costs"]) > 0 and float(a["profit_loss"]) < 0


@pytest.mark.parametrize(
    "text,count",
    [
        ("Anthropic is overvalued", 4),
        ("Biotech is going to be massive", 4),
        ("I'm nervous about the market", 4),
        ("If ETH drops 3% today, buy $100", 1),
        ("以太坊接飞刀", 3),
        (
            "Buy ETH when RSI is below 30, above its 200 period moving average and volume doubles",
            1,
        ),
    ],
)
def test_cases(text, count):
    u = analyze(text, {})
    assert question(u, {})
    options = suggestions(dict(understood=u, text=text, answers={}, created_at=1000000))
    assert len(options) == count
    if "3%" in text:
        assert options[0]["plan"]["entry"]["value"] == 3
    if "RSI" in text:
        assert len(options[0]["plan"]["entry"]["children"]) == 3


def prepare(c, monkeypatch, mode="Simulation"):
    monkeypatch.setattr(strategies, "info", lambda *args: {"ETH": "100"})
    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(candles))
    body = {"request_id": "abc"}
    idea = c.post("/api/ideas", json=dict(**body, text="Buy $20 of ETH now")).json()
    path = "/api/ideas/" + idea["idea_id"]
    c.post(
        path + "/answers", json=dict(**body, field="mode", answer=mode)
    ).raise_for_status()
    s = c.post(path + "/strategies", json=body).json()["strategies"][0]
    id = s["strategy_id"]
    path = "/api/strategies/" + id
    body.update(strategy_id=id, version=1)
    assert (
        c.post(
            path + "/activate",
            json=dict(**body, idempotency_key="12345678", confirmed_version=1),
        ).status_code
        == 409
    )
    edit = c.post(
        path + "/versions", json=dict(**body, instruction="Double the amount")
    ).json()
    assert edit["diff"]["amount"] == ["20", "40"]
    assert c.post(path + "/backtest", json=body).status_code == 409
    body.update(version=2, request_id="v2-request")
    c.post(path + "/backtest", json=body).raise_for_status()
    return path, dict(**body, idempotency_key="12345678", confirmed_version=2)


def test_flow(monkeypatch):
    a = signup("Alex")
    path, body = prepare(a, monkeypatch)
    assert signup("Sam").get(path).status_code == 404
    for _ in range(2):
        assert a.post(path + "/activate", json=body).json()["status"] == "ACTIVE"
    assert a.post(path + "/pause", json=body).json()["status"] == "PAUSED"
    trail = a.post(path + "/explain", json=body).json()["events"]
    assert [e["type"] for e in trail].count("ACTIVE") == 1
    assert a.post(path + "/resume", json=body).json()["status"] == "ACTIVE"
    assert a.post(path + "/cancel", json=body).json()["status"] == "CANCELLED"


def test_closed_gate(monkeypatch):
    a = signup("Sam")
    path, body = prepare(a, monkeypatch, "Testnet")
    assert (
        a.post(path + "/activate", json=body).json()["detail"]["execution_readiness"][
            "reason_code"
        ]
        == "CONFIG_PENDING"
    )


def test_worker(monkeypatch):
    from decimal import Decimal

    from inkling import worker

    a = signup("Alex")
    path, body = prepare(a, monkeypatch)
    a.post(path + "/activate", json=body).raise_for_status()
    monkeypatch.setattr(
        worker,
        "feed",
        lambda *_: (
            Decimal("100"),
            [Bar(time=1, open=100, high=100, low=100, close=100, volume=1)],
            Decimal("100"),
            1,
        ),
    )
    worker.tick()
    worker.tick()
    result = a.post(path + "/explain", json=body).json()
    assert len(result["fills"]) == 1 and result["status"] == "MONITORING"
    a.post(path + "/close", json=body).raise_for_status()
    worker.tick()
    assert a.get("/api/portfolio").json()["positions"] == []
    assert a.post(path + "/explain", json=body).json()["status"] == "CLOSED"
    bought = a.post(path + "/explain", json=body | {"question": "为什么买入？"}).json()
    sold = a.post(
        path + "/explain", json=body | {"question": "Why did you sell?"}
    ).json()
    assert "buy fill" in bought["reason"] and "Requested close" not in bought["reason"]
    assert "sell fill" in sold["reason"] and "Requested close" in sold["reason"]
    receipts = [event for event in sold["events"] if event["type"] == "FILLED"]
    assert [(e["symbol"], e["side"], e["reduce_only"]) for e in receipts] == [
        ("ETH", "buy", False),
        ("ETH", "sell", True),
    ]
    assert receipts[0]["cursor"] < receipts[1]["cursor"]
    assert all(e["quantity"] and e["fee"] and e["fill_count"] == 1 for e in receipts)
