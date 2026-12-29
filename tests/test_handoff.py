"""API regressions from the US handoff. All accounts and market inputs are local fixtures."""

import pytest
from conftest import client, signup
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_plans import candles

from inkling import db, strategies
from inkling.history import MarketDataProvider

REQUEST = {"request_id": "retry"}
ORDER = "Buy $20 of ETH now"


@pytest.fixture
def alex(monkeypatch) -> TestClient:
    monkeypatch.setattr(strategies, "info", lambda *_: {"ETH": "100", "BTC": "500"})
    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(candles))
    monkeypatch.setattr(
        strategies.venue,
        "status",
        lambda *_: {
            "ready": True,
            "reason_code": "READY",
            "leverage": 1,
            "checked_at": 1,
        },
    )
    return signup("Alex")


def idea(c, text=ORDER):
    r = c.post("/api/ideas", json={"request_id": db.uid(), "text": text})
    assert r.status_code == 200, r.text
    return "/api/ideas/" + r.json()["idea_id"]


def answer(c, path, field, value, expected=200):
    r = c.post(
        path + "/answers",
        json={"request_id": db.uid(), "field": field, "answer": value},
    )
    assert r.status_code == expected, r.text
    return r.json()


def generate(c, path):
    r = c.post(path + "/strategies", json=REQUEST)
    assert r.status_code == 200, r.text
    return r.json()["strategies"]


def revision(strategy):
    sid = strategy["strategy_id"]
    return "/api/strategies/" + sid, {
        **REQUEST,
        "strategy_id": sid,
        "version": strategy["version"],
    }


def ids(items):
    return {item["strategy_id"] for item in items}


def test_a1_a2_retry_same_request_and_distinguish_identical_text(alex):
    first, second = idea(alex, "Gold will go up"), idea(alex, "Gold will go up")
    a = generate(alex, first)
    assert len(a) > 1 and ids(a) == ids(generate(alex, first))
    b = generate(alex, second)
    assert ids(a).isdisjoint(ids(b))
    home = alex.get("/api/me/home").json()
    assert len(home["strategies"]) == len(a) + len(b)
    ready = [e for e in home["since_last_visit"] if e["type"] == "READY"]
    assert len(ready) == len(a) + len(b) and ids(ready) == ids(a) | ids(b)
    for path, proposals in [(first, a), (second, b)]:
        saved = alex.get(path).json()
        assert ids(saved["strategies"]) == ids(proposals)
        assert all(p["idea_id"] == saved["idea_id"] for p in proposals)
        assert ids(
            p for p in home["strategies"] if p["idea_id"] == saved["idea_id"]
        ) == ids(proposals)
    assert signup("Sam").get(first).status_code == 404
    assert client().get(first).status_code == 401


def test_a2_older_than_home_page_still_opens(alex, monkeypatch):
    path = idea(alex)
    (proposal,) = generate(alex, path)
    saved = alex.get(path).json()
    monkeypatch.setattr(db, "now", lambda: saved["created_at"] + 10)
    with Session(db.engine) as session, session.begin():
        for n in range(100):
            key = f"newer-{n}"
            db.put(
                session,
                "ideas",
                proposal["user_id"],
                key,
                saved | {"idea_id": key},
                create=True,
            )
    home = alex.get("/api/me/home").json()
    assert len(home["ideas"]) == 100
    assert saved["idea_id"] not in {i["idea_id"] for i in home["ideas"]}
    assert ids(alex.get(path).json()["strategies"]) == ids([proposal])


def test_a3_cursor_requires_ack_and_cannot_skip_other_users_or_rewind(alex):
    def home():
        return alex.get("/api/me/home").json()

    def acknowledge(cursor):
        return alex.post("/api/me/visit", json={"cursor": cursor})

    assert acknowledge(0).json() == {"cursor": 0}
    generate(alex, idea(alex))
    first = home()
    cursor = first["since_last_visit_cursor"]
    assert first["since_last_visit"] == home()["since_last_visit"]
    assert cursor == first["since_last_visit"][-1]["cursor"]
    sam = signup("Sam")
    generate(sam, idea(sam))
    other = sam.get("/api/me/home").json()["since_last_visit_cursor"]
    assert acknowledge(other).status_code == 422
    assert acknowledge(-1).status_code == 422
    assert acknowledge(other + 1).status_code == 422
    generate(alex, idea(alex))
    assert acknowledge(cursor).json() == {"cursor": cursor}
    latest = home()
    end = latest["since_last_visit_cursor"]
    assert [e["cursor"] for e in latest["since_last_visit"]] == [end]
    assert end > other
    for ack in [end, end, cursor]:
        assert acknowledge(ack).json() == {"cursor": end}
        assert home()["since_last_visit"] == []
        assert home()["since_last_visit_cursor"] == end
    assert sam.get("/api/me/home").json()["since_last_visit"]


def test_a4_invalid_answers_do_not_advance_or_replace_prior_values(alex):
    path = idea(alex, "Buy ETH")
    original = answer(alex, path, "amount", "25美元")
    for field, invalid in [
        ("symbol", "unknown"),
        ("mode", "Live"),
        ("basis", "monthly"),
        ("unsupported", "yes"),
        ("entry", "100%"),
        ("entry", "-3%"),
        ("amount", "some"),
        ("amount", "0"),
        ("amount", "-20"),
        ("amount", "$20 or $30"),
        ("amount", "3%"),
        ("amount", "10000"),
        ("amount", "$2.345"),
        ("amount", "   "),
    ]:
        assert answer(alex, path, field, invalid, 422)["detail"]
    saved = alex.get(path).json()
    assert saved["answers"] == original["answers"] == {"amount": "25美元"}
    assert saved["question"] == original["question"]
    assert generate(alex, path)[0]["plan"]["amount"] == "25"


def test_a4_testnet_limits_checked_in_either_answer_order(alex):
    path = idea(alex, "Buy ETH")
    answer(alex, path, "amount", "$14")
    answer(alex, path, "mode", "Testnet", 422)
    answer(alex, path, "amount", "$15")
    answer(alex, path, "mode", "Testnet")
    answer(alex, path, "amount", "$100.01", 422)
    answer(alex, path, "symbol", "BTC", 422)
    answer(alex, path, "amount", "$100")
    plan = generate(alex, path)[0]["plan"]
    assert (plan["mode"], plan["amount"], plan["symbol"]) == ("Testnet", "100", "ETH")


def test_a5_daily_exit_choices_and_bearish_direction(alex):
    path = idea(alex, "Gold will fall")
    answer(alex, path, "focus", "Bullion proxy · GLD")
    answer(alex, path, "amount", "$50")
    q = answer(alex, path, "mode", "Simulation")["question"]
    assert q["field"] == "exit" and "After 5 minutes" not in q["options"]
    assert "7 days" in q["options"]
    answer(alex, path, "exit", "After 5 minutes", 422)
    answer(alex, path, "exit", "7 days")
    plans = [p["plan"] for p in generate(alex, path)]
    assert all(p["exit_minutes"] == 7 * 1440 and p["side"] == "sell" for p in plans)


def test_a5_metaphor_asks_for_side_and_honors_it(alex):
    path = idea(alex, "ETH 接飞刀")
    q = answer(alex, path, "focus", "RSI recovery")["question"]
    assert q["field"] == "side" and {"Buy", "Sell", "Watch"} <= set(q["options"])
    answer(alex, path, "side", "Sell")
    assert all(s["plan"]["side"] == "sell" for s in generate(alex, path))


def test_a6_whitespace_rejected_without_saving(alex):
    for text in ["", "   ", "\t\n", "　 "]:
        assert (
            alex.post(
                "/api/ideas", json={"request_id": db.uid(), "text": text}
            ).status_code
            == 422
        )
    assert not alex.get("/api/me/home").json()["ideas"]


def test_persona_is_private_and_updates_with_profile(alex):
    path = "/api/me/persona"
    assert client().get(path).status_code == 401
    default = alex.get(path).json()
    assert default["investor"] is None and default["risk_label"] == "Unspecified"
    examples = set()
    for name, reaction, risk in [
        ("Warren Buffett", "卖出", "Reduce exposure"),
        ("Jim Simons", "hold", "Hold and review"),
        ("Cathie Wood", "buy more", "Consider adding"),
    ]:
        update = {"investor": name, "reaction": reaction}
        alex.put("/api/me/profile", json=update).raise_for_status()
        persona = alex.get(path).json()
        assert persona["investor"] == name and persona["risk_label"] == risk
        assert persona["explanation"] and persona["first_idea"]
        examples.add(persona["first_idea"])
    assert len(examples) == 3 and signup("Sam").get(path).json() == default


def test_b4_saved_backtest_follows_version_and_ready_transition(alex):
    path, body = revision(generate(alex, idea(alex))[0])
    assert alex.get(path).json()["backtest"] is None
    short = alex.post(path + "/backtest", json={**body, "days": 7}).json()
    request = {**body, "request_id": "thirty-days", "days": 30}
    posted = alex.post(path + "/backtest", json=request).json()
    reopened = alex.get(path).json()
    for key, value in request.items():
        assert reopened["backtest"][key] == posted[key] == value
    assert short["status"] == "READY"
    assert reopened["strategy"]["status"] == posted["status"] == "AWAITING_CONFIRMATION"
    update = alex.post(path + "/versions", json={**body, "instruction": "safer"}).json()
    assert update["idea_id"] == reopened["strategy"]["idea_id"]
    assert alex.get(path).json()["backtest"] is None
    assert alex.post(path + "/backtest", json=body).status_code == 409


def test_legacy_testnet_cannot_activate_or_gain_validation_by_edit(alex):
    origin = idea(alex)
    answer(alex, origin, "mode", "Testnet")
    (strategy,) = generate(alex, origin)
    path, body = revision(strategy)
    # Model a pre-validation record in the disposable SQLite test database.
    with Session(db.engine) as session, session.begin():
        user, sid = strategy["user_id"], strategy["strategy_id"]
        for table, key in [("strategies", sid), ("strategy_versions", sid + ":1")]:
            saved = db.get(session, table, user, key)
            saved.pop("validated_testnet_origin", None)
            db.put(session, table, user, key, saved)
    alex.post(path + "/backtest", json=body).raise_for_status()
    activation = {**body, "confirmed_version": 1, "idempotency_key": "legacy-order"}
    assert alex.post(path + "/activate", json=activation).status_code == 409
    assert (
        alex.post(
            path + "/versions", json={**body, "patch": {"amount": "25"}}
        ).status_code
        == 422
    )
    assert alex.get(path).json()["strategy"]["status"] == "AWAITING_CONFIRMATION"


def test_unsupported_edits_and_testnet_upgrade_are_atomic(alex):
    (strategy,) = generate(alex, idea(alex))
    path, body = revision(strategy)
    for params in [
        {"instruction": "Change the color"},
        {"patch": {"amount": "20"}},
        {
            "patch": {
                "symbol": "ETH",
                "side": "buy",
                "amount": "20",
                "entry": {"op": "now"},
                "mode": "Testnet",
                "exit_minutes": 5,
            }
        },
    ]:
        assert (
            alex.post(
                path + "/versions", json=body | params | {"request_id": db.uid()}
            ).status_code
            == 422
        )
    assert len(alex.get(path).json()["versions"]) == 1


def test_unsupported_or_ambiguous_conditions_cannot_become_immediate_orders(alex):
    for text in [
        "Buy $20 of ETH tomorrow",
        "Buy ETH when RSI is below 40 or volume doubles",
        "Buy ETH when RSI is below 140",
        "Buy ETH when it moves below its 20 period moving average",
        "Buy ETH when below 100 and above 90",
        "Buy $20 of ETH after CPI release",
        "Buy ETH on Monday",
        "Buy ETH if RSI below 35 and price below $100",
    ]:
        path = idea(alex, text)
        result = alex.post(path + "/strategies", json=REQUEST)
        assert result.status_code == 422, (text, result.text)
        assert alex.get(path).json()["strategies"] == []


def test_non_ascii_budget_never_crashes_or_silently_changes_exposure(alex):
    path = idea(alex, "买入２０美元ETH")
    answer(alex, path, "mode", "Testnet")
    plan = generate(alex, path)[0]["plan"]
    assert plan["mode"] == "Testnet" and plan["amount"] == "20"
    path = idea(alex, "Buy ETH")
    answer(alex, path, "amount", "1２0")
    assert generate(alex, path)[0]["plan"]["amount"] == "120"
    answer(alex, path, "mode", "Testnet", 422)


def test_unsupported_timing_cannot_originate_testnet_order(alex):
    for text in [
        "Buy $20 of ETH after CPI release",
        "Buy $20 of ETH tomorrow",
        "Buy $20 of ETH at midnight",
        "Buy $20 of ETH every Monday",
        "Buy $20 of ETH if RSI is above 65",
    ]:
        path = idea(alex, text)
        mode = alex.post(
            path + "/answers", json={**REQUEST, "field": "mode", "answer": "Testnet"}
        )
        assert mode.status_code in (200, 422)
        if mode.status_code == 200:
            response = alex.post(path + "/strategies", json=REQUEST)
            assert response.status_code == 422, (text, response.text)
        assert alex.get(path).json()["strategies"] == []


def test_explicit_drop_survives_testnet_clarification(alex):
    path = idea(alex, "If ETH drops 3% today, buy $100 of it.")
    answer(alex, path, "basis", "UTC open")
    answer(alex, path, "mode", "Testnet")
    answer(alex, path, "exit", "After 5 minutes")
    plan = generate(alex, path)[0]["plan"]
    assert plan["mode"] == "Testnet" and plan["basis"] == "utc_open"
    assert plan["entry"]["op"] == "drop" and plan["entry"]["value"] == 3
    assert (
        plan["side"] == "buy" and plan["amount"] == "100" and plan["exit_minutes"] == 5
    )
    assert plan["expires_at"] % 86400 == 0


def test_testnet_edits_never_reverse_negation_or_substitute_a_stop(alex):
    origin = idea(alex)
    answer(alex, origin, "mode", "Testnet")
    path, body = revision(generate(alex, origin)[0])
    for instruction in [
        "Do not double the amount",
        "不要加倍",
        "Do not trade on Friday",
    ]:
        response = alex.post(
            path + "/versions",
            json={**body, "instruction": instruction, "request_id": db.uid()},
        )
        assert response.status_code == 422, (instruction, response.json().get("diff"))
    assert len(alex.get(path).json()["versions"]) == 1
    for instruction, pct in [("Set stop loss to 8%", 8), ("止损设为 7%", 7)]:
        response = alex.post(
            path + "/versions",
            json={**body, "instruction": instruction, "request_id": db.uid()},
        )
        assert response.status_code == 200, response.text
        assert response.json()["plan"]["stop_pct"] == pct
        body["version"] = response.json()["version"]


def test_a5_changing_instrument_cannot_silently_override_an_exit(alex):
    for text, exit_choice, new_asset in [
        ("Buy ETH", "After 5 minutes", "SPY"),
        ("Buy SPY", "7 days", "ETH"),
    ]:
        path = idea(alex, text)
        answer(alex, path, "amount", "20")
        answer(alex, path, "mode", "Simulation")
        answer(alex, path, "exit", exit_choice)
        answer(alex, path, "symbol", new_asset)
        saved = alex.get(path).json()
        assert not saved["answers"].get("exit")
        assert saved["question"]["field"] == "exit"
        assert exit_choice not in saved["question"]["options"]
