import pytest
from conftest import signup
from fastapi import HTTPException
from test_plans import candles

from inkling import planner, strategies
from inkling.history import MarketDataProvider

REQUEST = {"request_id": "example"}


@pytest.mark.parametrize(
    "text,focus,expected",
    [
        ("Anthropic is overvalued", "AI sector decline", "QQQ"),
        ("我觉得生物制药是未来", "分批买入", "XBI"),
        (
            "AI needs more electricity to power data centers.",
            "Utility proxy · XLU",
            "XLU",
        ),
        ("Interest rates will fall next year.", "Long Treasury proxy · TLT", "TLT"),
        ("Gold will go up", "", "GLD"),
        ("比特币的普及率会上升", "", "BTC"),
        ("Semiconductors will dominate", "", "SMH"),
        ("I think AI is overhyped", "", "QQQ"),
        ("以太坊接飞刀", "RSI recovery", "ETH"),
        ("Buy when everyone panics", "Oversold", "SPY"),
        ("I want to sleep well at night", "", "SPY"),
    ],
)
def test_vague_ideas_present_real_alternatives(text, focus, expected):
    u = planner.analyze(text, {})
    assert planner.question(u, {})["field"] == "focus"
    candidates = planner.suggestions(
        dict(
            understood=u,
            text=text,
            answers={"focus": focus} if focus else {},
            created_at=100,
        )
    )
    assert len(candidates) >= 2
    assert candidates[0]["plan"]["symbol"] == expected
    assert all(c["plan"]["mode"] != "Testnet" and c["rationale"] for c in candidates)
    if focus == "分批买入":
        assert candidates[0]["plan"]["installments"] == 4
    if u["expression"]:
        assert all(c["plan"]["mode"] == "Watch" for c in candidates)


def test_compare_same_idea_in_order_without_saving_a_replay(monkeypatch):
    alex = signup("Alex")

    def data(symbol, days, end):
        if symbol == "VRTX":
            raise HTTPException(503, "No coverage")
        return candles(symbol, days, end)

    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(data))

    def idea():
        from inkling.db import uid

        idea = alex.post(
            "/api/ideas",
            json=dict(request_id=uid(), text="Biotech is going to be massive"),
        ).json()
        return "/api/ideas/" + idea["idea_id"]

    base = idea()
    plans = alex.post(base + "/strategies", json=REQUEST).json()["strategies"]
    ids = [s["strategy_id"] for s in plans][::-1]
    body = dict(**REQUEST, strategy_ids=ids)
    response = alex.post(base + "/comparison", json=body).json()
    rows = response["rows"]
    assert [r["strategy_id"] for r in rows] == ids
    assert rows[2]["error"] == "No coverage"
    assert rows[0]["data_version"] == rows[-1]["data_version"]
    assert rows[0]["trade_count"] >= 1 and rows[0]["source"] == "fixture"
    path = "/api/strategies/" + ids[0]
    assert alex.get(path).json()["backtest"] is None
    assert alex.get(path).json()["strategy"]["status"] == "READY"
    assert alex.post(idea() + "/comparison", json=body).status_code == 409
    assert signup("Sam").post(base + "/comparison", json=body).status_code == 404
    revised = alex.post(
        path + "/versions",
        json=dict(
            **REQUEST, strategy_id=ids[0], version=1, instruction="Make it safer"
        ),
    ).json()
    assert revised["diff"]["amount"] == ["100", "50.00"]
    assert alex.post(base + "/comparison", json=body).json()["rows"][0]["version"] == 2


def test_stress_separates_simulated_positions_and_hypothetical_amounts():
    idea = dict(intent="Emotional", answers={})
    options = [dict(plan=dict(amount="1000"))]
    holding = dict(
        open=True, mode="Simulation", side="buy", quantity="2", mark="200", price="100"
    )
    positions = [
        holding,
        holding | dict(mode="Testnet"),
        holding | dict(open=False),
        holding | dict(side="sell", quantity="1"),
    ]
    real = strategies.exposure(idea, positions, options)
    assert real["positions"] == 2 and real["amount"] == "200.00"
    assert real["scenarios"][1] == dict(drop_pct=10, loss="20.00", half_loss="10.00")
    idea["answers"]["focus"] = "Hypothetical portfolio"
    stress = strategies.exposure(idea, positions, options)
    assert stress["positions"] == 0 and stress["scenarios"][1]["half_loss"] == "50.00"
