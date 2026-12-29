"""All state changes go through authenticated HTTP requests on disposable SQLite."""

from concurrent.futures import ThreadPoolExecutor
from decimal import ROUND_HALF_UP, Decimal

import pytest
from conftest import signup
from sqlalchemy.orm import Session
from test_plans import candles

from inkling import auth, community, db, history, strategies
from inkling.account_contracts import EarningsResponse

DAY = 86400
EARNINGS = "/api/creator/earnings"


@pytest.fixture
def clock(monkeypatch):
    assert db.engine.dialect.name == "sqlite"
    time = [21000 * DAY - 10]
    for module in (community, db, auth, history, strategies):
        monkeypatch.setattr(module, "now", lambda: time[0])
    monkeypatch.setattr(strategies, "info", lambda *_: {"ETH": "100"})
    monkeypatch.setattr(history.MarketDataProvider, "history", staticmethod(candles))
    return time


def post(client, path, key, **data):
    response = client.post(path, json={"request_id": key, **data})
    assert response.status_code == 200, response.text
    return response.json()


def publish(client, key="publish", rate="3.65"):
    idea = post(client, "/api/ideas", key, text="Buy $20 of ETH now")
    base = "/api/ideas/" + idea["idea_id"]
    post(client, base + "/answers", key, field="mode", answer="Simulation")
    plan = post(client, base + "/strategies", key)["strategies"][0]
    revision = {"strategy_id": plan["strategy_id"], "version": plan["version"]}
    path = "/api/strategies/" + plan["strategy_id"]
    post(client, path + "/backtest", key, **revision, days=30)
    details = {
        **revision,
        "title": key,
        "thesis": "Simulate a single entry",
        "fee_pct": rate,
    }
    record = post(client, "/api/community/publish", key, **details)
    assert post(client, "/api/community/publish", key, **details)["id"] == record["id"]
    return "/api/community/" + record["id"]


def earnings(client):
    response = client.get(EARNINGS)
    response.raise_for_status()
    data = response.json()
    EarningsResponse.model_validate(data)
    return data


def fixed(value):
    return format(value.quantize(Decimal("0.00000001"), rounding=ROUND_HALF_UP), "f")


def join(client, path, key="join", amount="1000"):
    return post(client, path + "/join", key, amount=amount, confirmed_version=1)


def test_utc_rollover_leave_rejoin_and_unpublish(clock):
    creator, reader = signup("Alice"), signup("Bruno")
    owner_id = creator.get("/api/me/home").json()["user"]["id"]
    reader_id = reader.get("/api/me/home").json()["user"]["id"]
    path = publish(creator)
    assert earnings(creator)["entries"] == []
    started = clock[0]
    first = join(reader, path)
    assert first["mode"] == "Simulation" and first["activation_required"]
    assert first["started_at"] == started
    assert join(reader, path) == join(reader, path, "equivalent", "1000.00") == first
    assert creator.get("/api/strategies/" + first["strategy_id"]).status_code == 404
    # 3.65% per year on $1,000 gives exactly $0.10 per day.
    day_rate = Decimal("0.10")
    clock[0] += 23
    active = earnings(creator)
    assert active["followers"] == 1 and active["aum"] == "1000.00"
    assert active["accrued"] == fixed(day_rate * 23 / DAY)
    assert active["today"] == fixed(day_rate * 13 / DAY)
    assert active["daily_fee"] == fixed(day_rate)
    assert len(active["entries"]) == 1
    stopped = post(reader, path + "/leave", "stop")
    assert stopped["stopped_at"] == started + 23 and stopped["status"] == "STOPPED"
    clock[0] += 7200
    assert (
        post(reader, path + "/leave", "stop")
        == post(reader, path + "/leave", "again")
        == stopped
    )
    frozen = earnings(creator)
    assert frozen["accrued"] == active["accrued"] and frozen["today"] == active["today"]
    assert frozen["aum"] == "0.00" and frozen["followers"] == 0
    assert Decimal(frozen["daily_fee"]) == 0
    prior = frozen["entries"][0]
    assert prior["status"] == "STOPPED" and prior["active_seconds"] == 23
    assert prior["accrued"] == active["accrued"] and prior["stopped_at"] == started + 23
    clock[0] += DAY
    assert Decimal(earnings(creator)["today"]) == 0
    # Delayed retries of the original join must not create a second subscription.
    join(reader, path)
    assert earnings(creator)["followers"] == 0
    wall = reader.get("/api/discover").json()
    assert wall["following"] == []
    public = [p for p in wall["posts"] if not p["demo"]]
    assert len(public) == 1 and public[0]["following_amount"] == "0.00"
    second = join(reader, path, "new", "2500.50")
    assert (
        second["started_at"] == clock[0]
        and second["strategy_id"] != first["strategy_id"]
    )
    post(reader, path + "/leave", "stop")
    assert earnings(creator)["aum"] == "2500.50"
    assert post(creator, path + "/unpublish", "hide")["published"] is False
    assert reader.get(path).status_code == 404
    wall = reader.get("/api/discover").json()
    assert wall["following"] == [second] and all(p["demo"] for p in wall["posts"])
    assert creator.get("/api/discover").json()["following"] == []
    clock[0] += DAY
    post(reader, path + "/leave", "second")
    final = earnings(creator)
    assert final["accrued"] == fixed(day_rate * 23 / DAY + Decimal("0.25005"))
    assert final["followers"] == 0 and len(final["entries"]) == 2
    assert prior in final["entries"]
    clock[0] += 2 * DAY
    later = earnings(creator)
    assert later["entries"] == final["entries"] and later["accrued"] == final["accrued"]
    assert Decimal(later["today"]) == 0
    assert earnings(reader)["entries"] == []
    for client in (creator, reader):
        portfolio = client.get("/api/portfolio").json()
        assert portfolio["orders"] == portfolio["positions"] == portfolio["fills"] == []
        assert portfolio["accounts"][0]["cash"] == "10000.00"
    with Session(db.engine) as session:
        ledger = db.rows(session, "fee_ledger", owner_id, limit=None)
        assert len(ledger) == 2 and all(x["status"] == "STOPPED" for x in ledger)
        assert db.rows(session, "fee_ledger", reader_id) == []
        assert len(db.rows(session, "subscriptions", reader_id)) == 1
        assert len(db.rows(session, "strategies", reader_id)) == 2
        assert [
            event["type"]
            for event in db.activity(session, owner_id)
            if event["type"] in ("FOLLOWED", "UNFOLLOWED")
        ] == ["FOLLOWED", "UNFOLLOWED"] * 2


def test_owner_isolation_distinct_followers_and_reserved_budget(clock):
    alice, bruno, chen = signup("Alice"), signup("Bruno"), signup("Chen")
    first, second = publish(alice), publish(alice, "other", "0")
    third = publish(bruno, rate="1")
    # Identical request IDs for different actors must not share receipts.
    a = join(chen, first, "join", "6000")
    b = join(bruno, first, "join", "4000")
    assert a["strategy_id"] != b["strategy_id"]
    assert alice.post(first + "/leave", json={"request_id": "stop"}).status_code == 404
    assert (
        chen.post(first + "/unpublish", json={"request_id": "hide"}).status_code == 404
    )
    assert alice.get("/api/strategies/" + b["strategy_id"]).status_code == 404
    assert bruno.get("/api/strategies/" + a["strategy_id"]).status_code == 404
    assert earnings(bruno)["entries"] == earnings(chen)["entries"] == []
    public = chen.get(first).json()["post"]
    assert public["follower_count"] == 2 and public["following_amount"] == "10000.00"
    assert a["strategy_id"] not in str(public) and b["strategy_id"] not in str(public)
    join(chen, second, "second", "4000")
    denied = chen.post(
        third + "/join",
        json={"request_id": "third", "amount": "1", "confirmed_version": 1},
    )
    assert denied.status_code == 409
    assert earnings(bruno)["entries"] == []
    clock[0] += DAY
    total = earnings(alice)
    assert total["followers"] == 2 and total["aum"] == "14000.00"
    assert total["accrued"] == "1.00000000" and len(total["entries"]) == 3
    post(chen, first + "/leave", "stop")
    join(chen, third, "third", "6000")
    clock[0] += DAY
    assert earnings(alice)["accrued"] == "1.40000000"
    assert earnings(alice)["aum"] == "8000.00"
    assert earnings(bruno)["accrued"] == fixed(Decimal(60) / 365)
    assert earnings(bruno)["followers"] == 1
    assert earnings(chen)["entries"] == []
    post(bruno, first + "/leave", "stop")
    assert (
        earnings(alice)["followers"] == 1
        and earnings(alice)["daily_fee"] == "0.00000000"
    )


def test_concurrent_retries_have_one_billable_interval(clock):
    creator, reader = signup("Alice"), signup("Bruno")
    path = publish(creator)
    with ThreadPoolExecutor(max_workers=3) as pool:
        joined = list(
            pool.map(lambda key: join(reader, path, key), ["j", "j", "retry"])
        )
        assert len({row["strategy_id"] for row in joined}) == 1
        clock[0] += DAY
        left = list(
            pool.map(
                lambda key: post(reader, path + "/leave", key), ["l", "l", "again"]
            )
        )
        assert left[0] == left[1] == left[2]
    clock[0] += DAY
    report = earnings(creator)
    assert report["accrued"] == "0.10000000"
    assert report["followers"] == 0 and len(report["entries"]) == 1
    assert report["entries"][0]["active_seconds"] == DAY
