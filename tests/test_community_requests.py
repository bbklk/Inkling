from concurrent.futures import ThreadPoolExecutor, wait
from decimal import Decimal

from conftest import signup
from fastapi import HTTPException
from test_plans import candles, prepare

from inkling import account_contracts as contracts
from inkling import community
from inkling.history import DAY, MarketDataProvider

PUBLISH = "/api/community/publish"
EARNINGS = "/api/creator/earnings"
REQUEST = {"request_id": "public"}
JOIN = {**REQUEST, "amount": "1000", "confirmed_version": 2}


def published(monkeypatch):
    creator = signup("Creator")
    reader = signup("Reader")
    _, body = prepare(creator, monkeypatch)
    request = {**body, "title": "Dip", "thesis": "Testing dips"}
    post = creator.post(PUBLISH, json=request).json()
    contracts.PublishedPost.model_validate(post)
    return creator, reader, request, post, "/api/community/" + post["id"]


def test_publish_remix_and_follow_counts(monkeypatch):
    creator, reader, request, post, path = published(monkeypatch)
    assert creator.post(PUBLISH, json=request).json() == post
    changed = request | {"title": "Changed"}
    assert creator.post(PUBLISH, json=changed).status_code == 409
    assert post["strategy_id"] == request["strategy_id"]
    assert post["is_owner"] and post["theme"] == "Crypto"
    replay = post["replay"]
    assert replay["initial_capital"] == "10000.00"
    assert replay["benchmark_return_pct"] == 0
    # Flat $100 market, one open lot. Calculate the loss before cent rounding.
    cost = Decimal("0.3998") * (Decimal("0.05") + Decimal("100.05") * Decimal("0.00045"))
    assert replay["allocation_return_pct"] == round(float(-100 * cost / 40), 8)
    assert "user_id" not in post and "original_idea" not in post
    own = creator.post(path + "/join", json=JOIN)
    stale = reader.post(path + "/join", json=JOIN | {"confirmed_version": 1})
    assert own.status_code == stale.status_code == 409
    assert own.json()["detail"] != stale.json()["detail"]
    assert creator.post(path + "/remix", json=REQUEST).status_code == 409
    remix = reader.post(path + "/remix", json=REQUEST).json()
    assert reader.post(path + "/remix", json=REQUEST).json() == remix
    assert remix["status"] == "READY" and remix["plan"]["mode"] == "Simulation"
    assert (
        reader.post(path + "/remix", json={**REQUEST, "amount": "12"}).status_code
        == 409
    )
    sub = reader.post(path + "/join", json=JOIN).json()
    assert sub["strategy_id"] != remix["strategy_id"]
    assert (
        reader.post(path + "/join", json=JOIN | {"request_id": "retry"}).json() == sub
    )
    assert (
        reader.post(
            path + "/join", json=JOIN | {"request_id": "change", "amount": "1"}
        ).status_code
        == 409
    )
    assert reader.get("/api/strategies/" + request["strategy_id"]).status_code == 404
    assert creator.get("/api/strategies/" + sub["strategy_id"]).status_code == 404
    detail = reader.get(path).json()
    contracts.CommunityDetailResponse.model_validate(detail)
    public = detail["post"]
    assert public["follower_count"] == public["remix_count"] == 1
    assert public["following_amount"] == "1000.00" and not public["is_owner"]
    assert "Reader" not in str(public) and sub["strategy_id"] not in str(public)
    assert reader.get("/api/portfolio").json()["orders"] == []


def test_leave_rejoin_and_unpublish(monkeypatch):
    ts = 20000 * DAY
    monkeypatch.setattr(community, "now", lambda: ts)
    creator, reader, request, post, path = published(monkeypatch)
    sub = reader.post(path + "/join", json=JOIN).json()
    ts += 60
    earnings = creator.get(EARNINGS).json()
    contracts.EarningsResponse.model_validate(earnings)
    entry = earnings["entries"][0]
    assert entry["started_at"] == ts - 60 and entry["title"] == post["title"]
    assert entry["accrued"] == earnings["accrued"] and Decimal(entry["accrued"]) > 0
    assert entry["daily_fee"] == "0.02739726"
    assert earnings["profit_share_preview"] is None and earnings["unavailable_reason"]
    assert reader.post(path + "/unpublish", json=REQUEST).status_code == 404
    left = reader.post(path + "/leave", json=REQUEST).json()
    assert left["status"] == "STOPPED" and left["stopped_at"] == ts
    assert reader.get("/api/discover").json()["following"] == []
    ts += DAY
    after = creator.get(EARNINGS).json()
    assert after["accrued"] == earnings["accrued"]
    assert Decimal(after["today"]) == Decimal(after["daily_fee"]) == 0
    assert after["followers"] == 0 and after["aum"] == "0.00"
    new = reader.post(
        path + "/join", json=JOIN | {"amount": "9900", "request_id": "new"}
    ).json()
    assert new["strategy_id"] != sub["strategy_id"]
    assert reader.post(path + "/leave", json=REQUEST).json() == left
    withdrawn = creator.post(path + "/unpublish", json=REQUEST).json()
    assert not withdrawn["published"]
    assert not creator.post(PUBLISH, json=request).json()["published"]
    assert reader.get(path).status_code == 404
    assert reader.post(path + "/remix", json=REQUEST).status_code == 404
    assert (
        reader.post(path + "/join", json=JOIN | {"request_id": "hidden"}).status_code
        == 404
    )
    discover = reader.get("/api/discover").json()
    assert discover["following"] == [new]
    assert all(p["demo"] for p in discover["posts"])
    assert creator.get(EARNINGS).json()["aum"] == "9900.00"
    ts += DAY
    assert (
        reader.post(path + "/leave", json={"request_id": "second"}).json()["status"]
        == "STOPPED"
    )
    final = creator.get(EARNINGS).json()
    assert final["followers"] == 0 and len(final["entries"]) == 2
    assert Decimal(final["accrued"]) > Decimal(after["accrued"])
    assert (
        reader.get("/api/strategies/" + new["strategy_id"]).json()["strategy"]["status"]
        == "READY"
    )


def test_demo_summaries_cached_and_partial_failure(monkeypatch):
    calls = []

    def provider(symbol, days, end):
        calls.append(symbol)
        if symbol == "SPY":
            raise HTTPException(503, "Unavailable")
        return candles(symbol, days + 1, end)

    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(provider))
    ts = 20000 * DAY
    monkeypatch.setattr(community, "now", lambda: ts)
    reader = signup("Reader")
    reader.get("/api/discover").raise_for_status()
    wait(community.demo_batch(ts, ts // 300, provider))
    result = reader.get("/api/discover").json()
    contracts.DiscoverResponse.model_validate(result)
    assert len(result["posts"]) == 20
    assert sorted(calls) == sorted({row[1] for row in community.DEMO})
    for post in result["posts"]:
        assert post["demo"] and post["thesis"] and post["theme"]
        if post["plan"]["symbol"] == "SPY":
            assert post["replay"] is None and post["replay_error"]
        else:
            assert post["replay"]["source"] == "fixture"
    assert reader.post("/api/community/demo-999/remix", json=REQUEST).status_code == 404


def test_parallel_retries_make_one_copy(monkeypatch):
    creator, reader, _request, _post, path = published(monkeypatch)
    with ThreadPoolExecutor(max_workers=3) as pool:
        copies = list(
            pool.map(
                lambda _: reader.post(path + "/remix", json=REQUEST).json(), range(3)
            )
        )
    assert len({s["strategy_id"] for s in copies}) == 1
    assert creator.get(path).json()["post"]["remix_count"] == 1
