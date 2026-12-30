"""Cross-check replay interpretation and the versioned execution evidence."""

from decimal import Decimal

import pytest
from conftest import signup
from sqlalchemy.orm import Session
from test_plans import candles, prepare

from inkling import db, strategies, worker
from inkling.history import DAY, MarketDataProvider, replay
from inkling.rules import Plan
from inkling.why import WhyEvidence

DROP = {"op": "drop", "value": 3}


@pytest.mark.parametrize("symbol", ["ETH", "BTC", "SPY"])
def test_trigger_days_are_independent_of_one_authorization(symbol):
    end = 20_500 * DAY
    bars, source = candles(symbol, 30, end)
    plan = Plan(symbol=symbol, entry=DROP, amount="100")
    run = replay(plan, 30, end, (bars, source))
    trading_days = {b.time // DAY for b in bars if b.time >= end - 30 * DAY}
    assert run["trigger_days"] == len(run["daily_first_hits"]) == len(trading_days)
    assert run["entry_count"] == run["exit_count"] == run["round_trip_count"] == 1
    assert run["fill_count"] == len(run["trades"]) == 2
    assert run["requested_hold_minutes"] == 5
    assert run["holding_rounded_up"] and run["holding_note"]
    assert (
        run["actual_hold_minutes"]
        == (run["trades"][1]["time"] - run["trades"][0]["time"]) // 60
    )
    assert run["portfolio_return_pct"] == run["account_impact_pp"] < 0
    assert run["allocation_return_pct"] == pytest.approx(
        float(run["account_impact_usd"]), abs=1e-8
    )
    assert run["allocation_return_pct"] == pytest.approx(
        100 * run["portfolio_return_pct"], abs=1e-6
    )
    note = " ".join(run["assumptions"])
    assert "low of each completed bar" in note and "brief touch" in note
    if symbol == "SPY":
        assert "daily close" in note and run["trigger_days"] < 30
        limited = replay(
            plan.model_copy(update={"expires_at": end + DAY}), 30, end, (bars, source)
        )
        # The next session's open is outside the one-day authorization.
        assert limited["trigger_days"] == run["trigger_days"]
        assert limited["fill_count"] == 0 and limited["position_status"] == "no_entry"
        assert limited["replay_entry_policy"] == "daily_until_first_entry"
        assert "next session" in limited["no_entry_reason"]
        assert limited["no_entry_reason"] in limited["holding_note"]
    else:
        assert "midpoint" in note and run["trigger_days"] == 30


def ask(client, path, body, question):
    r = client.post(path + "/explain", json=body | {"question": question})
    r.raise_for_status()
    WhyEvidence.model_validate(r.json()["evidence"])
    return r.json()


def test_why_uses_snapshot_and_matching_confirmation(monkeypatch):
    client = signup("Alex")
    user = client.get("/api/me/home").json()["user"]["id"]
    path, body = prepare(client, monkeypatch)
    sid = body["strategy_id"]
    assert signup("Sam").post(path + "/explain", json=body).status_code == 404
    assert client.post(path + "/explain", json=body | {"version": 1}).status_code == 409
    client.post(path + "/activate", json=body).raise_for_status()
    with Session(db.engine) as session, session.begin():
        snapshot = db.get(session, "strategy_versions", user, sid + ":2")
        head = db.get(session, "strategies", user, sid)
        head["assumptions"][0] = "Not the frozen explanation"
        db.put(session, "strategies", user, sid, head)
    reply = ask(client, path, body, "为什么建议这个策略？")
    evidence = reply["evidence"]
    assert evidence["question_kind"] == "recommendation"
    assert snapshot["assumptions"][0] in reply["reason"]
    assert "$40" in evidence["rule"] and evidence["version"] == 2
    assert "Not the frozen explanation" not in str(evidence)
    reviewed = client.get(path).json()["backtest"]
    assert evidence["historical"]["fill_count"] == reviewed["fill_count"] == 1
    assert (
        reviewed["position_status"] == "open"
        and reviewed["actual_hold_minutes"] is None
    )
    assert reviewed["holding_rounded_up"] is None and reviewed["round_trip_count"] == 0
    assert evidence["fill_count"] == 0 and "No sampled price" in evidence["execution"]
    with Session(db.engine) as session, session.begin():
        key = sid + ":2:30"
        run = db.get(session, "backtest_runs", user, key)
        db.put(session, "backtest_runs", user, key, run | {"data_version": "different"})
    reply = ask(client, path, body, "What did the backtest show?")
    assert reply["evidence"]["historical"] is None and "No verified" in reply["reason"]


@pytest.mark.parametrize("mode", ["Simulation", "Watch"])
def test_touch_during_replay_is_not_a_runtime_fill(monkeypatch, mode):
    client = signup("Alex")
    user = client.get("/api/me/home").json()["user"]["id"]
    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(candles))
    with Session(db.engine) as session, session.begin():
        strategy = strategies.save(
            session,
            user,
            "Wait for ETH",
            "Wait for ETH",
            "Wait for a discount.",
            Plan(mode=mode, entry=DROP),
        )
    sid = strategy["strategy_id"]
    path = "/api/strategies/" + sid
    body = {"strategy_id": sid, "version": 1, "request_id": "why"}
    client.post(path + "/backtest", json=body).raise_for_status()
    client.post(
        path + "/activate",
        json=body | {"idempotency_key": "test-only", "confirmed_version": 1},
    ).raise_for_status()
    bars, _ = candles("ETH", 1, 20_500 * DAY)

    def sample(price):
        monkeypatch.setattr(
            worker,
            "feed",
            lambda *_: (Decimal(price), bars, Decimal(100), bars[-1].time),
        )
        worker.tick()

    sample("98")
    reply = ask(client, path, body, "为什么还没买入？")
    evidence = reply["evidence"]
    assert evidence["question_kind"] == "pending"
    assert evidence["historical"]["trigger_days"] == 30
    assert evidence["historical"]["fill_count"] == (2 if mode == "Simulation" else 0)
    assert evidence["last_check_time"] == reply["last_check"]["time"]
    assert evidence["fill_count"] == 0
    assert all(
        word in reply["reason"] for word in ["$98", "$97", "missed", "brief touch"]
    )
    assert reply["reason"].startswith("When I last checked")
    assert reply["summary"].startswith(reply["reason"])
    sample("97")
    reply = ask(client, path, body, "Why did it buy?")
    evidence = reply["evidence"]
    if mode == "Watch":
        assert evidence["fill_count"] == 0
        assert reply["reason"].startswith("Your alert fired at ")
        assert "because ETH met your condition at $97.00" in reply["reason"]
        stale = ask(client, path, body, "Why haven't you alerted me yet?")
        assert stale["summary"].startswith(reply["reason"])
        assert stale["events"] == reply["events"]
        assert (
            "cannot submit orders" in reply["reason"]
            and "alert fired" in reply["reason"]
        )
    else:
        assert evidence["fill_count"] == 1
        receipt = next(e for e in reply["events"] if e["type"] == "FILLED")
        assert evidence["event_cursor"] == receipt["cursor"]
        assert (
            "Simulation buy fill" in reply["reason"]
            and "trigger price was $97." in reply["reason"]
        )
        assert reply["fills"][0]["price"] == "97.0485"
        assert "$97.05" in reply["reason"] and "fell at least 3%" in reply["reason"]
        assert "No sell fill" in ask(client, path, body, "为什么还没卖？")["reason"]


@pytest.mark.parametrize(
    "state, expected",
    [
        ("ORDER_SUBMITTED", "recorded locally"),
        ("RECONCILING", "may have filled all or part"),
    ],
)
def test_unconfirmed_order_never_claims_exchange_outcome(state, expected):
    client = signup("Alex")
    user = client.get("/api/me/home").json()["user"]["id"]
    with Session(db.engine) as session, session.begin():
        s = strategies.save(
            session, user, "Check ETH", "Check ETH", "Entry.", Plan(mode="Testnet")
        )
        sid = s["strategy_id"]
        db.put(session, "strategies", user, sid, s | {"status": state})
        cursor = db.record(session, user, state, strategy_id=sid, version=1)
    body = {"strategy_id": sid, "version": 1, "request_id": "why"}
    reply = ask(client, "/api/strategies/" + sid, body, "Has it filled?")
    assert expected in reply["reason"]
    assert "was submitted" not in reply["reason"] and "No fill" not in reply["reason"]
    assert reply["evidence"]["event_cursor"] == cursor and reply["fills"] == []


def test_demo_copy_needs_its_own_replay_and_matching_execution_mode(monkeypatch):
    client = signup("Alex")
    user = client.get("/api/me/home").json()["user"]["id"]
    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(candles))
    with Session(db.engine) as session, session.begin():
        s = strategies.save(
            session,
            user,
            "Which ETH rule?",
            "ETH rule",
            "Example gain 9999%",
            Plan(entry=DROP),
            provenance={"source_demo": True},
        )
        sid = s["strategy_id"]
        wrong = {"strategy_id": sid, "version": 1, "mode": "Testnet"}
        db.record(session, user, "FILLED", **wrong, reason="other mode")
        db.put(session, "fills", user, "unrelated", wrong | {"price": "12345"})
    path = "/api/strategies/" + sid
    body = {"strategy_id": sid, "version": 1, "request_id": "why"}
    reply = ask(client, path, body, "Why did you suggest this?")
    assert "copied from a demo" in reply["reason"] and "9999%" not in str(reply)
    assert reply["evidence"]["historical"] is None
    assert "other mode" not in str(reply) and reply["fills"] == []
    run = client.post(path + "/backtest", json=body).json()
    reply = ask(client, path, body, "回测")
    history = reply["evidence"]["historical"]
    assert history["source"] == "fixture"
    assert history["trigger_days"] == run["trigger_days"] == 30
    assert history["fill_count"] == run["fill_count"] == 2
    assert reply["evidence"]["fill_count"] == 0


def test_today_refreshes_legacy_drafts_but_retains_confirmed_evidence(monkeypatch):
    client = signup("Today")
    user = client.get("/api/me/home").json()["user"]["id"]
    monkeypatch.setattr(strategies, "info", lambda *_: {"ETH": "100"})
    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(candles))
    idea = client.post(
        "/api/ideas", json=dict(request_id="d", text="If ETH drops 3% today, buy $100.")
    ).json()
    url = "/api/ideas/" + idea["idea_id"]
    for k, v in [
        ("basis", "UTC open"),
        ("mode", "Simulation"),
        ("exit", "After 5 minutes"),
    ]:
        client.post(
            url + "/answers", json=dict(request_id=k, field=k, answer=v)
        ).raise_for_status()
    plan = client.post(url + "/strategies", json=dict(request_id="plan")).json()[
        "strategies"
    ][0]
    sid = plan["strategy_id"]
    path = "/api/strategies/" + sid
    ref = dict(request_id="one", strategy_id=sid, version=1)
    confirm = ref | dict(idempotency_key="one-only", confirmed_version=1)

    def legacy():
        with Session(db.engine) as session, session.begin():
            key = f"{sid}:1:30"
            saved = db.get(session, "backtest_runs", user, key)
            saved.pop("replay_entry_policy")
            db.put(session, "backtest_runs", user, key, saved)

    client.post(path + "/backtest", json=ref).raise_for_status()
    legacy()
    assert client.get(path).json()["backtest"] is None
    assert client.post(path + "/activate", json=confirm).status_code == 409
    fresh = client.post(
        path + "/backtest", json=ref | dict(request_id="refresh")
    ).json()
    assert fresh["replay_entry_policy"] == "daily_until_first_entry"
    why = ask(client, path, ref, "Explain the replay")
    assert "live deadline does not renew" in why["evidence"]["historical"]["note"]
    assert why["evidence"]["fill_count"] == 0
    active = client.post(path + "/activate", json=confirm).json()
    assert active["plan"]["expires_at"] == (idea["created_at"] // DAY + 1) * DAY
    legacy()
    assert "replay_entry_policy" not in client.get(path).json()["backtest"]
    assert "replay_entry_policy" not in client.post(path + "/backtest", json=ref).json()


def test_why_formats_immediate_fill_without_changing_the_receipt():
    client = signup("Alex")
    user = client.get("/api/me/home").json()["user"]["id"]
    with Session(db.engine) as session, session.begin():
        s = strategies.save(session, user, "Buy ETH", "ETH", "Immediate entry.", Plan())
        sid = s["strategy_id"]
        db.put(session, "strategies", user, sid, s | {"status": "MONITORING"})
        order = {"strategy_id": sid, "version": 1, "cloid": "first", "side": "buy"}
        fill = order | {
            "time": 1,
            "quantity": "0.0129",
            "price": "1538.919075",
            "fee": "0.008933425230375",
        }
        db.put(session, "fills", user, "first", fill)
        db.record(session, user, "FILLED", reason="now", **order)
    body = {"strategy_id": sid, "version": 1, "request_id": "why"}
    reply = ask(client, "/api/strategies/" + sid, body, "Why did you buy?")
    assert reply["fills"] == [fill]
    assert reply["summary"].startswith(reply["reason"])
    assert reply["reason"].startswith("The simulation bought 0.0129 ETH at $1,538.92")
    assert "00:00:01 UTC" in reply["reason"] and "$0.0089" in reply["reason"]
    assert "immediate entry" in reply["reason"] and "now" not in reply["reason"]
    assert reply["events"][-1]["reason"] == "now"
