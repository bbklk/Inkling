from conftest import signup
from sqlalchemy.orm import Session
from test_plans import candles

from inkling import db, portfolio_context, strategies
from inkling.rules import Plan


def _idea(client, focus):
    idea = client.post(
        "/api/ideas",
        json={"request_id": db.uid(), "text": "I am nervous about the market"},
    ).json()
    path = "/api/ideas/" + idea["idea_id"]
    result = client.post(
        path + "/answers",
        json={"request_id": db.uid(), "field": "focus", "answer": focus},
    )
    result.raise_for_status()
    assert result.json()["answers"]["focus"] == "My portfolio"
    return path


def test_cash_only_research_isolated_by_owner_and_mode(monkeypatch):
    owner, other = signup("Anne"), signup("Bob")
    owner.put("/api/me/profile", json={"investor": "Ray Dalio"}).raise_for_status()
    user = owner.get("/api/me/home").json()["user"]["id"]
    second = other.get("/api/me/home").json()["user"]["id"]
    holding = {"open": True, "quantity": "12", "price": "20", "side": "buy"}
    with Session(db.engine) as session, session.begin():
        db.put(session, "positions", user, "shared", holding | {"mode": "Testnet"})
        db.put(session, "positions", second, "shared", holding | {"mode": "Simulation"})
    monkeypatch.setattr(strategies, "info", lambda *_: {"universe": []})
    monkeypatch.setattr(strategies, "brief", lambda *_: [])
    monkeypatch.setattr(strategies.MarketDataProvider, "history", staticmethod(candles))
    path = _idea(owner, "我的账户")
    _idea(owner, " My holdings ")
    assert other.get(path).status_code == 404
    assert (
        owner.post(
            path + "/answers",
            json={"request_id": "bad", "field": "focus", "answer": "unknown"},
        ).status_code
        == 422
    )
    calls = []
    original = portfolio_context.balances

    def counted(session, who):
        calls.append(who)
        return original(session, who)

    monkeypatch.setattr(portfolio_context, "balances", counted)
    home = owner.get("/api/me/home").json()
    assert calls == [user] and len(home["ideas"]) == 2
    assert all(
        idea["portfolio_context"]["equity"] == "10000.00" for idea in home["ideas"]
    )
    assert [p["mode"] for p in home["portfolio"]["positions"]] == ["Testnet"]
    research = owner.post(path + "/research", json={"request_id": "study"}).json()
    assert (
        research["portfolio_context"]["positions"] == 0 and research["holdings"] == []
    )
    assert "1 open positions" not in research["analysis"]["summary"]
    compare = owner.post(path + "/comparison", json={"request_id": "compare"}).json()
    assert (
        compare["exposure"]["amount"]
        == compare["portfolio_context"]["net_exposure"]
        == "0.00"
    )
    assert calls == [user] * 3


def test_unconfirmed_testnet_resume_conflicts_without_venue(monkeypatch):
    client = signup("Anne")
    owner = client.get("/api/me/home").json()["user"]["id"]

    def refuse(*args):
        raise AssertionError("unexpected readiness check")

    monkeypatch.setattr(strategies.venue, "status", refuse)
    for status in ("READY", "AWAITING_CONFIRMATION", "PAUSED"):
        with Session(db.engine) as session, session.begin():
            db.put(
                session,
                "strategies",
                owner,
                "s",
                {
                    "version": 1,
                    "status": status,
                    "plan": Plan(mode="Testnet").model_dump(),
                    "confirmation": None,
                    "validated_testnet_origin": True,
                },
            )
        result = client.post(
            "/api/strategies/s/resume",
            json={"request_id": "resume", "strategy_id": "s", "version": 1},
        )
        assert result.status_code == 409
