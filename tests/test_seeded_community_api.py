"""Exercise every seeded post through the API with offline OHLCV and the real replay engine."""

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from functools import lru_cache

import pytest
from conftest import client, signup
from sqlalchemy import select
from test_plans import candles

from inkling import account_contracts as contracts
from inkling import community, db, history, strategies
from inkling.rules import Plan

END = 20500 * history.DAY
SEEDS = {f"demo-{i}" for i in range(20)}
SIMULATED = ("follower_count", "following_amount", "remix_count", "creator_earnings")


@lru_cache(maxsize=32)
def prices(symbol, days, end):
    # Include two extra UTC days for the longest crypto indicator warmup.
    return candles(symbol, days + 2, end)


@pytest.fixture
def reader(monkeypatch):
    for module in (history, community):
        monkeypatch.setattr(module, "now", lambda: END + 60)
    monkeypatch.setattr(history.MarketDataProvider, "history", staticmethod(prices))

    def unexpected_venue_call(*args, **kwargs):
        pytest.fail("A simulated community action queried the venue")

    monkeypatch.setattr(strategies.venue, "status", unexpected_venue_call)
    monkeypatch.setattr(strategies, "info", unexpected_venue_call)
    return signup("SeedReader")


def discover(c):
    # The wall can return before its background replay jobs have finished.
    for _ in range(5):
        response = c.get("/api/discover")
        assert response.status_code == 200, response.text
        data = response.json()
        if all(p["replay"] is not None for p in data["posts"]):
            break
    contracts.DiscoverResponse.model_validate(data)
    posts = {p["id"]: p for p in data["posts"] if p["demo"]}
    assert set(posts) == SEEDS
    assert all(p["replay"] and not p["replay_error"] for p in posts.values())
    return posts, data["following"]


def submit(c, path, body):
    response = c.post(path, json=body)
    assert response.status_code == 200, (path, response.text[:300])
    return response.json()


def join_body(post, amount="25", suffix="join"):
    return {
        "request_id": f"{post['id']}-{suffix}",
        "amount": amount,
        "confirmed_version": post["version"],
    }


def check_private_copy(c, sid, public, amount):
    response = c.get("/api/strategies/" + sid)
    assert response.status_code == 200
    data = response.json()
    s = data["strategy"]
    assert s["plan"] == public["plan"] | {"amount": amount, "mode": "Simulation"}
    assert s["source_demo"] is True
    assert s["source_post_id"] == public["id"]
    assert s["source_creator"] == public["creator"]
    assert s["status"] == "READY" and s["confirmation"] is None
    assert s["execution_readiness"] is None
    assert data["backtest"] is None
    return s


def check_activity(post, followers, amount, remixes):
    registered = post["registered_activity"]
    assert registered["follower_count"] == followers
    assert Decimal(registered["following_amount"]) == amount
    assert registered["remix_count"] == remixes


def check_isolated(c):
    portfolio = c.get("/api/portfolio").json()
    assert portfolio["orders"] == portfolio["fills"] == portfolio["positions"] == []
    assert all(a["mode"] == "Simulation" for a in portfolio["accounts"])
    earnings = c.get("/api/creator/earnings").json()
    assert earnings["entries"] == [] and earnings["followers"] == 0
    assert all(Decimal(earnings[k]) == 0 for k in ("accrued", "daily_fee", "aum"))
    with db.engine.connect() as connection:
        assert not connection.execute(select(db.tables["fee_ledger"])).first()
        events = connection.scalars(select(db.events.c.body))
        assert not any(e["type"] in {"FOLLOWED", "UNFOLLOWED"} for e in events)


def test_all_twenty_support_independent_idempotent_join_and_remix(reader):
    posts, following = discover(reader)
    assert not following
    private_ids = set()
    subscriptions = {}
    for post_id, post in posts.items():
        base = f"/api/community/{post_id}"
        join = join_body(post)
        sub = submit(reader, base + "/join", join)
        contracts.SubscriptionResponse.model_validate(sub)
        assert sub == submit(reader, base + "/join", join)
        assert (
            sub["source_demo"] is True and sub["fee_recipient"] == "simulated_creator"
        )
        assert sub["post_id"] == post_id and sub["status"] == "FOLLOWING"
        assert sub["mode"] == "Simulation" and sub["activation_required"] is True
        assert Decimal(sub["amount"]) == 25
        subscriptions[post_id] = sub
        check_private_copy(reader, sub["strategy_id"], post, "25")

        remix = {"request_id": f"{post_id}-remix", "amount": "40"}
        copy = submit(reader, base + "/remix", remix)
        contracts.SavedStrategy.model_validate(copy)
        assert copy == submit(reader, base + "/remix", remix)
        assert copy["source_demo"] is True
        check_private_copy(reader, copy["strategy_id"], post, "40")
        private_ids.update([sub["strategy_id"], copy["strategy_id"]])

    assert len(private_ids) == 40
    saved = reader.get("/api/me/home").json()["strategies"]
    assert len(saved) == 40 and {s["strategy_id"] for s in saved} == private_ids
    updated, following = discover(reader)
    assert len(following) == 20
    assert {s["post_id"]: s for s in following} == subscriptions
    for post_id, current in updated.items():
        assert all(current[key] == posts[post_id][key] for key in SIMULATED)
        check_activity(current, 1, 25, 1)
        assert current["plan"] == posts[post_id]["plan"]
        assert current["simulated_activity"] is True and current["activity_label"]
        assert current["creator_profile"]["username"] == current["creator"]
    check_isolated(reader)


def test_discover_detail_and_remixed_backtest_share_real_calculation(reader):
    posts, _ = discover(reader)
    for post_id, post in posts.items():
        base = f"/api/community/{post_id}"
        plan = Plan.model_validate(post["plan"])
        expected = history.replay(plan, 30, END, prices(plan.symbol, 30, END))
        response = reader.get(base)
        assert response.status_code == 200, (post_id, response.text[:300])
        detail = response.json()
        contracts.CommunityDetailResponse.model_validate(detail)
        assert detail["post"]["id"] == post_id and detail["post"]["demo"] is True
        assert detail["post"]["plan"] == post["plan"]
        assert detail["post"]["replay"] == post["replay"]
        assert detail["backtest"] == expected, post_id
        assert post["replay"]["source"] == "fixture"
        for key, value in post["replay"].items():
            assert value == expected[key], (post_id, key)
        remix = submit(reader, base + "/remix", {"request_id": "verify-" + post_id})
        assert remix["plan"] == plan.model_dump()
        sid = remix["strategy_id"]
        backtest = submit(
            reader,
            f"/api/strategies/{sid}/backtest",
            {
                "request_id": "history-" + post_id,
                "strategy_id": sid,
                "days": 30,
                "version": remix["version"],
            },
        )
        for key, value in expected.items():
            assert backtest[key] == value, (post_id, key)
        assert backtest["status"] == "AWAITING_CONFIRMATION"
    check_isolated(reader)


def test_leave_and_rejoin_only_change_registered_activity(reader):
    post = discover(reader)[0]["demo-2"]
    base = "/api/community/demo-2"
    other = signup("OtherReader")
    join = join_body(post)
    sub = submit(reader, base + "/join", join)
    assert submit(reader, base + "/join", join | {"request_id": "retry"}) == sub
    second = submit(other, base + "/join", join)
    assert second["strategy_id"] != sub["strategy_id"]
    assert other.get("/api/strategies/" + sub["strategy_id"]).status_code == 404
    assert reader.get("/api/strategies/" + second["strategy_id"]).status_code == 404
    public = other.get(base).json()["post"]
    check_activity(public, 2, 50, 0)
    assert sub["strategy_id"] not in str(public) and "SeedReader" not in str(public)
    leave = {"request_id": "leave"}
    stopped = submit(reader, base + "/leave", leave)
    assert stopped["status"] == "STOPPED" and not stopped["activation_required"]
    assert not discover(reader)[1]
    check_activity(reader.get(base).json()["post"], 1, 25, 0)
    new = submit(reader, base + "/join", join_body(post, "75", "again"))
    assert new["strategy_id"] != sub["strategy_id"]
    assert submit(reader, base + "/leave", leave) == stopped
    updated = reader.get(base).json()["post"]
    check_activity(updated, 2, 100, 0)
    assert all(updated[key] == post[key] for key in SIMULATED)
    assert discover(reader)[1] == [new]
    assert discover(other)[1] == [second]
    check_isolated(reader)
    check_isolated(other)


def test_invalid_requests_are_atomic_and_retries_cannot_change_payload(reader):
    post = discover(reader)[0]["demo-0"]
    base = "/api/community/demo-0"
    join = join_body(post)
    remix = {"request_id": "remix", "amount": "20"}
    for route, body in [("/join", join), ("/remix", remix)]:
        assert client().post(base + route, json=body).status_code == 401
        assert (
            reader.post("/api/community/demo-999" + route, json=body).status_code == 404
        )
        assert (
            reader.post(base + route, json=body | {"amount": "-1"}).status_code == 422
        )
    assert (
        reader.post(
            base + "/join", json=join | {"confirmed_version": post["version"] + 1}
        ).status_code
        == 409
    )
    assert (
        reader.post(base + "/unpublish", json={"request_id": "withdraw"}).status_code
        == 404
    )
    assert reader.get("/api/me/home").json()["strategies"] == []
    for route, body in [("/join", join), ("/remix", remix)]:
        submit(reader, base + route, body)
        assert (
            reader.post(base + route, json=body | {"amount": "99"}).status_code == 409
        )
        assert (
            reader.post("/api/community/demo-1" + route, json=body).status_code == 409
        )
    assert (
        reader.post(base + "/join", json=join_body(post, "99", "change")).status_code
        == 409
    )
    assert (
        reader.post(
            "/api/community/demo-1/join", json=join_body(post, "9999", "large")
        ).status_code
        == 409
    )
    assert len(reader.get("/api/me/home").json()["strategies"]) == 2
    check_isolated(reader)


def test_edited_remix_retains_source_without_changing_seed(reader):
    seed = discover(reader)[0]["demo-2"]
    base = "/api/community/demo-2"
    remix = submit(reader, base + "/remix", {"request_id": "make-copy"})
    sid = remix["strategy_id"]
    path = f"/api/strategies/{sid}"
    changed = submit(
        reader,
        path + "/versions",
        {
            "strategy_id": sid,
            "request_id": "adjust-budget",
            "version": 1,
            "patch": {"amount": "37.50", "entry": {"op": "drop", "value": 5}},
        },
    )
    detail = reader.get(path).json()
    assert [s["version"] for s in detail["versions"]] == [1, 2]
    assert detail["versions"][0]["plan"] == seed["plan"]
    assert detail["versions"][1]["plan"] == changed["plan"]
    assert (
        changed["plan"]["amount"] == "37.50" and changed["plan"]["entry"]["value"] == 5
    )
    for saved in [
        remix,
        changed,
        detail["strategy"],
        *detail["versions"],
        reader.get("/api/me/home").json()["strategies"][0],
    ]:
        assert saved["source_demo"] is True and saved["source_post_id"] == seed["id"]
        assert saved["source_creator"] == seed["creator"]
        assert saved["plan"]["mode"] == "Simulation"
    original = reader.get(base).json()["post"]
    assert original["plan"] == seed["plan"] and original["replay"] == seed["replay"]
    check_activity(original, 0, 0, 1)
    check_isolated(reader)


def test_concurrent_seed_retries_create_one_follow_and_one_remix(reader):
    post = discover(reader)[0]["demo-0"]
    base = "/api/community/demo-0"
    ids = set()
    with ThreadPoolExecutor(max_workers=3) as pool:
        for action, payload in [
            ("/join", join_body(post)),
            ("/remix", {"request_id": "parallel-remix"}),
        ]:
            jobs = [
                pool.submit(submit, reader, base + action, payload) for _ in range(3)
            ]
            copies = [job.result(timeout=15) for job in jobs]
            assert copies[0] == copies[1] == copies[2]
            ids.add(copies[0]["strategy_id"])
    assert len(ids) == 2
    saved = reader.get("/api/me/home").json()["strategies"]
    assert {s["strategy_id"] for s in saved} == ids
    posts, following = discover(reader)
    assert len(following) == 1
    check_activity(posts[post["id"]], 1, 25, 1)
    check_isolated(reader)


def test_next_session_after_utc_midnight_preserves_creation_but_rolls_window(
    reader, monkeypatch
):
    first, _ = discover(reader)
    base = "/api/community/demo-2"
    previous = reader.get(base).json()
    assert previous["post"]["created_at"] == first["demo-2"]["created_at"]
    assert previous["backtest"]["end"] == END
    assert reader.post("/api/auth/logout").status_code == 200
    # Lose the in-process catalogue as well as the authenticated session.
    community.demo_posts.cache_clear()
    tomorrow = END + history.DAY
    for module in (history, community):
        monkeypatch.setattr(module, "now", lambda: tomorrow + 60)
    reopened = client()
    submit(
        reopened,
        "/api/auth/login",
        {"username": "SeedReader", "password": "example-only"},
    )
    latest, _ = discover(reopened)
    for post_id, post in latest.items():
        original = first[post_id]
        assert post["created_at"] == original["created_at"] < END
        assert post["plan"] == original["plan"]
        assert post["creator_profile"] == original["creator_profile"]
        assert post["activity_as_of"] == tomorrow
        assert (
            post["replay"]["end"] == original["replay"]["end"] + history.DAY == tomorrow
        )
        assert post["replay"]["start"] == original["replay"]["start"] + history.DAY
        current = reopened.get(f"/api/community/{post_id}").json()
        assert current["post"]["created_at"] == original["created_at"]
        assert current["post"]["replay"] == post["replay"]
        assert current["backtest"]["start"] == tomorrow - 30 * history.DAY
        assert current["backtest"]["end"] == tomorrow
        if post_id == "demo-2":
            assert (
                current["backtest"]["data_version"]
                != previous["backtest"]["data_version"]
            )
    check_isolated(reopened)
