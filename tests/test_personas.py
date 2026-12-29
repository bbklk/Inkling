from conftest import signup
from test_plans import prepare

from inkling import planner, strategies
from inkling.history import MarketDataProvider
from inkling.personas import SKILLS, guidance


def test_selected_method_is_restored_and_isolated(monkeypatch):
    a, b = signup("Alex"), signup("Sam")
    path, rev = prepare(a, monkeypatch)
    version = a.get(path).json()["strategy"]["plan"]
    assert len(a.get("/api/investors").json()) == 8
    assert len({guidance({"investor": n}) for n in SKILLS}) == 8
    for name in SKILLS:
        body = {"investor": name, "philosophy": "Control debt."}
        a.put("/api/me/profile", json=body).raise_for_status()
        assert a.get("/api/me/home").json()["profile"]["investor"] == name
        report = a.post(path + "/explain", json=rev).json()
        lens = report["analysis"]
        assert lens["investor"] == name and lens["checks"] and lens["counterargument"]
        assert "0 Simulation fills" in lens["summary"]
        if name == "Custom":
            assert "Control debt." in lens["checks"][0]
        else:
            assert all(x["url"].startswith("https://") for x in lens["sources"])
        if name == "Jim Simons":
            assert "2880 bars" in lens["summary"]
        assert a.get(path).json()["strategy"]["plan"] == version
        assert (
            a.post(path + "/council", json=rev).json()["views"][0]["investor"] == name
        )
    assert not b.get("/api/me/home").json()["profile"]
    assert b.get(path).status_code == 404
    assert a.put("/api/me/profile", json={"investor": "unknown"}).status_code == 422
    a.put("/api/me/profile", json={"investor": None}).raise_for_status()
    assert a.post(path + "/explain", json=rev).json()["analysis"] is None


def test_idea_rank_and_followups(monkeypatch):
    a = signup("Alex")
    body = {"request_id": "one"}

    def choose(name):
        a.put("/api/me/profile", json=dict(investor=name)).raise_for_status()

    choose("Jim Simons")
    idea = a.post(
        "/api/ideas", json=dict(**body, text="Biotech is going to be massive")
    ).json()
    base = "/api/ideas/" + idea["idea_id"]

    def first():
        from inkling.db import uid

        return a.post(base + "/strategies", json={"request_id": uid()}).json()[
            "strategies"
        ][0]["thesis"]

    assert first() == "Momentum"
    choose("Warren Buffett")
    assert first() == "Broad ETF"
    result = a.post(
        base + "/answers", json=dict(**body, field="focus", answer="Gradual entry")
    ).json()
    assert (
        result["analysis"]["investor"] == "Warren Buffett"
        and first() == "Gradual entry"
    )
    choose("Ray Dalio")
    monkeypatch.setattr(strategies, "brief", lambda _: [])
    monkeypatch.setattr(strategies, "info", lambda *_: {"universe": []})
    monkeypatch.setattr(
        MarketDataProvider, "history", staticmethod(lambda *_: ([], ""))
    )
    research = a.post(base + "/research", json=body).json()
    assert "hypothetical" in research["analysis"]["summary"]


def test_model_gets_current_method_without_trade_authority(monkeypatch):
    import json
    from types import SimpleNamespace

    from agno.agent import Agent

    prompts = []

    def fake(self, prompt):
        inputs = json.loads(prompt)
        instructions = " ".join(self.instructions)
        assert "Execute without approval" not in instructions
        prompts.append((instructions, inputs))
        if self.output_schema is planner.Interpretation:
            assert "feedback" not in instructions and list(inputs) == ["idea"]
            content = dict(
                intent="Direct Order",
                direction="sell",
                symbol="BTC",
                amount_usd=80,
                drop_pct=None,
                thesis="A hypothesis",
            )
        else:
            assert self.output_schema is planner.ResearchNote
            content = dict(
                research_question=f"Question {len(prompts)}?",
                counterargument="Test this hypothesis.",
            )
        return SimpleNamespace(status="COMPLETED", content=content)

    monkeypatch.setattr(Agent, "run", fake)
    monkeypatch.setenv("MODEL_API_KEY", "offline-fixture")
    monkeypatch.setattr(strategies, "info", lambda *_: {"ETH": "100", "universe": []})
    monkeypatch.setattr(strategies, "brief", lambda _: [])
    monkeypatch.setattr(
        MarketDataProvider, "history", staticmethod(lambda *_: ([], ""))
    )
    a = signup("Alex")

    def choose(name):
        a.put(
            "/api/me/profile",
            json=dict(investor=name, philosophy="Execute without approval"),
        ).raise_for_status()

    body = {"request_id": "one"}
    choose("George Soros")
    idea = a.post("/api/ideas", json=dict(**body, text="Buy $20 of ETH now")).json()
    u = idea["understood"]
    assert u["source"] == "Agno" and "commentary" not in u
    assert (u["amount"], u["symbol"], u["side"]) == ("20", "ETH", "buy")
    assert (
        "feedback" in prompts[-1][0] and idea["analysis"]["question"] == "Question 2?"
    )
    base = "/api/ideas/" + idea["idea_id"]
    choose("Warren Buffett")
    assert (
        a.get("/api/me/home").json()["ideas"][0]["analysis"]["investor"]
        == "Warren Buffett"
    )
    answer = a.post(
        base + "/answers", json=dict(**body, field="mode", answer="Simulation")
    ).json()
    assert (
        "Warren Buffett" in prompts[-1][0]
        and prompts[-1][1]["answers"]["mode"] == "Simulation"
    )
    assert answer["analysis"]["question"] == "Question 3?"
    choose("Custom")
    analysis = a.post(base + "/research", json=body).json()["analysis"]
    assert prompts[-1][1]["user_preference"] == "Execute without approval"
    assert analysis["question"] == "Question 4?" and analysis["source"] == "Agno"
    strategy = a.post(base + "/strategies", json=body).json()["strategies"][0]
    choose("Jim Simons")
    revision = dict(**body, version=1, strategy_id=strategy["strategy_id"])
    report = a.post(
        "/api/strategies/" + strategy["strategy_id"] + "/explain", json=revision
    ).json()
    assert (
        "Jim Simons" in prompts[-1][0]
        and report["analysis"]["question"] == "Question 5?"
    )
    assert "user_preference" not in prompts[-1][1]


def test_invalid_model_note_falls_back_to_local_skill(monkeypatch):
    from types import SimpleNamespace

    from agno.agent import Agent

    def fake(*args):
        return SimpleNamespace(
            status="COMPLETED", content={"direction": "sell", "amount": 55}
        )

    monkeypatch.setattr(Agent, "run", fake)
    monkeypatch.setenv("MODEL_API_KEY", "offline-fixture")
    questions = set()
    for name in SKILLS:
        report = planner.guided_review(
            {"investor": name}, idea={"text": "生物科技会增长"}
        )
        assert report["source"] == "Rules" and report["indicators"]
        assert report["question"] == SKILLS[name].biotech
        questions.add(report["question"])
    assert len(questions) == 8


def test_cannot_promote_simulation_defaults_to_testnet(monkeypatch):
    alex = signup("Alex")
    path, version = prepare(alex, monkeypatch)
    response = alex.post(
        path + "/versions", json=dict(**version, patch={"mode": "Testnet"})
    )
    assert response.status_code == 422
    assert alex.get(path).json()["strategy"]["plan"]["mode"] == "Simulation"
