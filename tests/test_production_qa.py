"""Browser findings reproduced through authenticated application routes."""

import pytest
from conftest import signup
from sqlalchemy.orm import Session
from test_plans import candles

from inkling import db, edits, planner, strategies
from inkling.history import MarketDataProvider

IDEA = "如果 ETH 今天跌了 3%，我想买入 100 美元，只做模拟。"
BOTH = "把金额减半，把跌幅增加两个百分点，其他条件保持不变。"
HALF = "把金额减半"


@pytest.fixture
def alex(monkeypatch):
    monkeypatch.setattr(strategies, "info", lambda *_: {"ETH": "2500"})
    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(candles))
    monkeypatch.setattr(strategies, "brief", lambda *_: [])
    c = signup("Alex")
    c.put("/api/me/profile", json={"investor": "George Soros"}).raise_for_status()
    return c


def post(c, path, **fields):
    r = c.post("/api/" + path, json={"request_id": db.uid(), **fields})
    assert r.is_success, r.text
    return r.json()


def draft(c):
    idea = post(c, "ideas", text=IDEA)
    base = "ideas/" + idea["idea_id"]
    assert idea["answers"]["mode"] == idea["understood"]["mode"] == "Simulation"
    assert idea["understood"]["drop_pct"] == 3
    assert idea["question"]["field"] == "basis"
    assert (
        c.post(
            "/api/" + base + "/answers",
            json=dict(field="mode", answer="Testnet", request_id="upgrade"),
        ).status_code
        == 422
    )
    answer = post(c, base + "/answers", field="basis", answer="Instruction price")
    assert answer["question"]["field"] == "exit"
    answer = post(
        c, base + "/answers", field="exit", answer="At a 3% stop or time limit"
    )
    assert answer["question"] is None
    assert c.get("/api/" + base).json()["answers"]["mode"] == "Simulation"
    s = post(c, base + "/strategies")["strategies"][0]
    p = s["plan"]
    assert (p["amount"], p["symbol"], p["side"], p["mode"]) == (
        "100",
        "ETH",
        "buy",
        "Simulation",
    )
    assert p["reference"] == "2500" and p["expires_at"] and p["stop_pct"] == 3
    assert p["entry"]["op"] == "drop" and p["entry"]["value"] == 3
    return s


@pytest.mark.parametrize(
    "instruction,threshold",
    [
        (BOTH, 5),
        (HALF, 3),
        ("Halve the amount and increase the drop by two percentage points", 5),
    ],
)
@pytest.mark.parametrize("provider", ["Agno", "offline", "wrong"])
def test_actual_edit_replay_and_explain(
    alex, monkeypatch, instruction, threshold, provider
):
    s = draft(alex)
    sid = s["strategy_id"]
    path = "strategies/" + sid
    rev = dict(strategy_id=sid, version=s["version"])
    report = post(alex, path + "/backtest", **rev)
    assert report["status"] == "AWAITING_CONFIRMATION"
    calls = []

    def model(schema, instructions, payload):
        if schema is not edits.Amendment:
            return None
        calls.append(payload)
        if provider == "offline":
            raise TimeoutError()
        return schema(
            amount_action="double" if provider == "wrong" else "halve",
            drop_change_pp=2 if threshold == 5 else None,
            unsupported=False,
        )

    monkeypatch.setattr(planner, "structured", model)
    result = post(alex, path + "/versions", **rev, instruction=instruction)
    assert calls == [
        dict(instruction=instruction, amount="100", entry=s["plan"]["entry"])
    ]
    assert result["edit_source"] == ("Agno" if provider == "Agno" else "Rules")
    assert result["version"] == 2 and result["status"] == "READY"
    assert result["plan"] == s["plan"] | {
        "amount": "50",
        "entry": s["plan"]["entry"] | {"value": threshold},
    }
    assert result["diff"]["amount"] == ["100", "50"]
    assert set(result["diff"]) == (
        {"amount", "entry"} if threshold == 5 else {"amount"}
    )
    detail = alex.get("/api/" + path).json()
    assert detail["backtest"] is None and detail["versions"][0]["plan"] == s["plan"]
    assert (
        alex.post(
            "/api/" + path + "/versions",
            json=rev | dict(request_id="stale", instruction=HALF),
        ).status_code
        == 409
    )
    rev["version"] = 2
    report = post(alex, path + "/backtest", **rev)
    assert report["allocation_usd"] == "50.00"
    assert report["portfolio_return_pct"] == report["account_impact_pp"]
    assert (
        report["requested_hold_minutes"] == 5
        and report["return_scope"] == "isolated_replay"
    )
    assert report["fill_count"] == report["entry_count"] + report["exit_count"]
    assert report["round_trip_count"] == report["exit_count"]
    why = post(alex, path + "/explain", **rev)
    assert "Funding rate" in why["analysis"]["indicators"]
    assert "biotech" not in str(why).lower()
    assert not alex.get("/api/portfolio").json()["orders"]


def test_invalid_compound_change_leaves_prior_version_intact(alex):
    s = draft(alex)
    path = "/api/strategies/" + s["strategy_id"]
    for words in (
        "把金额减半，把跌幅增加99个百分点",
        "把金额减半，顺便切到测试网",
        "把金额减半，把金额减半",
        "不要把金额减半",
    ):
        res = alex.post(
            path + "/versions",
            json=dict(
                strategy_id=s["strategy_id"],
                version=1,
                request_id=db.uid(),
                instruction=words,
            ),
        )
        assert res.status_code == 422
    assert len(alex.get(path).json()["versions"]) == 1


def test_cash_only_is_not_a_hypothetical_spy_holding(alex):
    idea = post(alex, "ideas", text="I'm nervous about the market this month.")
    path = "ideas/" + idea["idea_id"]
    answer = post(alex, path + "/answers", field="focus", answer="My portfolio")
    context = answer["portfolio_context"]
    assert context["cash"] == context["equity"] == "10000.00"
    assert context["gross_exposure"] == context["net_exposure"] == "0.00"
    assert answer["analysis"]["summary"].startswith(context["summary"])
    assert answer["question"]["question"].startswith(context["summary"])
    assert post(alex, path + "/research")["portfolio_context"] == context
    report = post(alex, path + "/comparison")
    assert all(r["loss"] == "0.00" for r in report["exposure"]["scenarios"])
    assert (
        report["exposure"]["amount"] == "0.00" and report["rows"][0]["symbol"] == "SPY"
    )
    user = alex.get("/api/me/home").json()["user"]["id"]
    with Session(db.engine) as session, session.begin():
        db.put(
            session,
            "positions",
            user,
            "A",
            dict(
                open=True,
                mode="Simulation",
                side="buy",
                quantity="2",
                price="200",
                mark="250",
            ),
        )
    assert (
        alex.get("/api/" + path).json()["portfolio_context"]["net_exposure"] == "500.00"
    )
    other = post(
        alex, path + "/answers", field="focus", answer="Hypothetical portfolio"
    )
    assert not other.get("portfolio_context")


@pytest.mark.parametrize(
    "text,indicator",
    [
        ("AI is a bubble", "AI revenue growth"),
        ("Anthropic is overvalued", "Enterprise renewal rate"),
        ("I'm nervous about the market", "Cash reserve"),
        (IDEA, "Funding rate"),
        ("Biotech is going to be massive.", "Clinical trial milestones"),
    ],
)
def test_soros_topics_on_real_routes(alex, text, indicator):
    d = post(alex, "ideas", text=text)
    assert indicator in d["analysis"]["indicators"]
    s = post(alex, "ideas/" + d["idea_id"] + "/strategies")["strategies"][0]
    why = post(
        alex,
        "strategies/" + s["strategy_id"] + "/explain",
        strategy_id=s["strategy_id"],
        version=1,
    )
    assert indicator in why["analysis"]["indicators"]
    assert "Biotech fund flows" not in str(why)


@pytest.mark.parametrize(
    "counter", ["No ending", "a" * 402 + ".", "Biotech fund flows are falling."]
)
def test_cut_or_off_topic_model_prose_replaced_as_a_unit(alex, monkeypatch, counter):
    def model(schema, *_):
        if schema is planner.ResearchNote:
            return schema(
                research_question="Is this the right question?", counterargument=counter
            )

    monkeypatch.setattr(planner, "structured", model)
    report = post(alex, "ideas", text="AI is a bubble")["analysis"]
    assert report["source"] == "Rules" and report["counterargument"].endswith(".")
    assert report["counterargument"] != counter


@pytest.mark.parametrize(
    "text",
    [
        "Buy $20 of ETH now, paper trade only.",
        "Buy $20 of ETH now, simulation only.",
        "买入20美元的ETH，只做模拟。",
    ],
)
def test_explicit_paper_execution_is_never_asked_again(alex, text):
    d = post(alex, "ideas", text=text)
    assert d["understood"]["mode"] == d["answers"]["mode"] == "Simulation"
    assert d["question"]["field"] == "exit"
    strategy = post(alex, "ideas/" + d["idea_id"] + "/strategies")["strategies"][0]
    assert (
        strategy["plan"]["mode"] == "Simulation" and strategy["plan"]["amount"] == "20"
    )


@pytest.mark.parametrize(
    "text",
    [
        "如果 ETH 今天下跌 3%，就买入 100 美元，仅限模拟。",
        "如果ETH今天跌了百分之三，我想买入100美元，只做模拟。",
        "如果ETH今天跌3个点，买100美元，仅模拟。",
        "如果 ETH 今天跌了 3%，我想买入 100 美元，只做模拟，不要真的下单。",
        "If ETH is down 3% today, buy $100 worth of ETH. Simulation only.",
        "Buy ETH if it drops by 3 percent today, simulation only.",
        "If ETH drops 3% today, buy $100. Only simulate, don't place a live order.",
    ],
)
def test_paper_drop_wording_retains_trigger(alex, text):
    d = post(alex, "ideas", text=text)
    assert d["answers"]["mode"] == "Simulation"
    assert d["understood"]["drop_pct"] == 3
    s = post(alex, "ideas/" + d["idea_id"] + "/strategies")["strategies"][0]
    assert s["plan"]["mode"] == "Simulation" and s["plan"]["entry"]["value"] == 3
    assert s["plan"]["entry"]["op"] == "drop" and s["plan"]["side"] == "buy"
