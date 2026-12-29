from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from conftest import signup
from sqlalchemy.orm import Session

from inkling import db, drafts, strategies


@pytest.fixture
def alex(monkeypatch):
    monkeypatch.setattr(strategies, "info", lambda *_: {"ETH": "2000", "BTC": "75000"})
    return signup("Alex")


def create(client, text="Buy $20 of ETH now"):
    response = client.post("/api/ideas", json=dict(request_id="first", text=text))
    assert response.status_code == 200
    return response.json()


def test_creation_concurrent_and_conflict(alex, monkeypatch):
    original = strategies.analyze
    entered, release = Event(), Event()
    calls = []

    def slow(*args):
        calls.append(1)
        entered.set()
        assert release.wait(5)
        return original(*args)

    monkeypatch.setattr(strategies, "analyze", slow)
    with ThreadPoolExecutor() as pool:
        job = pool.submit(create, alex)
        assert entered.wait(3)
        try:
            retry = alex.post(
                "/api/ideas", json=dict(request_id="first", text="Buy $20 of ETH now")
            )
            assert retry.status_code == 409 and retry.headers["retry-after"] == "2"
        finally:
            release.set()
        idea = job.result()
    assert idea == create(alex) and calls == [1]
    assert (
        alex.post(
            "/api/ideas", json=dict(request_id="first", text="Buy BTC")
        ).status_code
        == 409
    )
    assert create(signup("Sam"))["idea_id"] != idea["idea_id"]
    assert len(alex.get("/api/me/home").json()["ideas"]) == 1


def test_revision_replay_and_backtrack(alex):
    idea = create(alex, "如果 ETH 今天跌了 3%，我想买入 100 美元，只做模拟。")
    url = "/api/ideas/" + idea["idea_id"]
    assert idea["idea_revision"] == 0 and idea["steps"] == []
    first = dict(
        request_id="q1", field="basis", answer="Instruction price", expected_revision=0
    )
    saved = alex.post(url + "/answers", json=first).json()
    assert saved["idea_revision"] == 1
    assert saved["steps"][0]["question"] == idea["question"]
    assert (
        alex.post(url + "/answers", json=first | {"answer": "UTC open"}).status_code
        == 409
    )
    second = dict(
        request_id="q2", field="exit", answer="After 5 minutes", expected_revision=1
    )
    assert alex.post(url + "/answers", json=second).json()["question"] is None
    assert alex.post(url + "/answers", json=first).json() == saved
    assert (
        alex.post(url + "/answers", json=second | {"request_id": "late"}).status_code
        == 409
    )
    assert (
        alex.post(
            url + "/strategies", json=dict(request_id="draft", expected_revision=1)
        ).status_code
        == 409
    )
    changed = alex.post(
        url + "/answers",
        json=dict(request_id="q3", field="symbol", answer="SPY", expected_revision=2),
    ).json()
    assert changed["answers"] == {"mode": "Simulation", "symbol": "SPY"}
    assert [s["valid"] for s in changed["steps"]] == [False, False, True]
    assert changed["question"]["field"] == "basis"
    assert (
        alex.post(
            url + "/answers", json=first | dict(request_id="q4", expected_revision=3)
        ).status_code
        == 422
    )
    assert alex.get(url).json()["steps"] == changed["steps"]
    assert alex.get("/api/me/home").json()["ideas"][0]["idea_revision"] == 3


def test_quote_time_and_original_version(alex, monkeypatch):
    clock = iter([1798554400, 1798554412])
    monkeypatch.setattr(strategies, "now", lambda: next(clock, 1798554430))
    idea = create(alex, "If ETH drops 3% today buy $100")
    assert idea["quote_time"] > idea["created_at"] and idea["quote_symbol"] == "ETH"
    url = "/api/ideas/" + idea["idea_id"]
    alex.post(
        url + "/answers",
        json=dict(request_id="basis", field="basis", answer="Instruction price"),
    ).raise_for_status()
    req = dict(request_id="options", expected_revision=1)
    proposal = alex.post(url + "/strategies", json=req).json()["strategies"][0]
    assert proposal["plan"]["reference_time"] == idea["quote_time"]
    assert proposal["plan"]["expires_at"] == (idea["created_at"] // 86400 + 1) * 86400
    sid = proposal["strategy_id"]
    path = "/api/strategies/" + sid
    change = dict(request_id="edit", strategy_id=sid, version=1, patch={"amount": "50"})
    assert alex.post(path + "/versions", json=change).json()["version"] == 2
    assert alex.post(url + "/strategies", json=req).json()["strategies"][0] == proposal
    assert alex.get(path).json()["strategy"]["version"] == 2
    assert (
        alex.post(url + "/strategies", json=req | {"expected_revision": 2}).status_code
        == 409
    )


def test_model_does_not_hold_lock_or_overwrite_newer_answer(alex, monkeypatch):
    alex.put("/api/me/profile", json={"investor": "Jim Simons"}).raise_for_status()
    idea = create(alex, "Buy ETH")
    url = "/api/ideas/" + idea["idea_id"]
    started, release = Event(), Event()

    def slow(profile, idea):
        if idea["idea_revision"] == 1:
            started.set()
            assert release.wait(5)
            return {"source": "Agno", "summary": "obsolete"}
        raise TimeoutError()

    monkeypatch.setattr(strategies, "guided_review", slow)
    first = dict(request_id="a", field="amount", answer="$20", expected_revision=0)
    with ThreadPoolExecutor() as pool:
        job = pool.submit(alex.post, url + "/answers", json=first)
        assert started.wait(3)
        try:
            r = alex.post(
                url + "/answers",
                json=first | dict(request_id="b", answer="$50", expected_revision=1),
            )
            assert r.status_code == 200 and r.json()["analysis"]["source"] == "Rules"
        finally:
            release.set()
        assert job.result().json()["analysis"]["source"] == "Rules"
    assert alex.get(url).json()["answers"]["amount"] == "$50"
    with Session(db.engine) as session:
        saved = db.get(
            session,
            "ideas",
            alex.get("/api/me/home").json()["user"]["id"],
            idea["idea_id"],
        )
        assert saved["idea_revision"] == 2 and saved["analysis"]["source"] == "Rules"
    assert (
        drafts.restore({"answers": {"amount": "$30"}})["steps"][0]["question"] is None
    )


def test_edit_receipt_and_superseded_proposal(alex):
    idea = create(alex)
    base = "/api/ideas/" + idea["idea_id"]
    s = alex.post(base + "/strategies", json={"request_id": "create"}).json()[
        "strategies"
    ][0]
    path = "/api/strategies/" + s["strategy_id"] + "/versions"
    body = dict(
        strategy_id=s["strategy_id"],
        version=1,
        instruction="把金额减半",
        request_id="halve",
    )
    edited = alex.post(path, json=body).json()
    assert edited["version"] == 2 and edited["plan"]["amount"] == "10"
    assert alex.post(path, json=body).json() == edited
    assert alex.post(path, json=body | {"instruction": "double"}).status_code == 409
    alex.post(
        base + "/answers", json=dict(request_id="revise", field="amount", answer="80")
    ).raise_for_status()
    late = alex.post(path, json=body | dict(version=2, request_id="late"))
    assert late.status_code == 409 and "idea changed" in late.json()["detail"]


def test_failed_and_abandoned_leases(alex, monkeypatch):
    original = strategies.analyze

    def interrupted(*args):
        raise TimeoutError("interrupted")

    monkeypatch.setattr(strategies, "analyze", interrupted)
    with pytest.raises(TimeoutError):
        create(alex)
    monkeypatch.setattr(strategies, "analyze", original)
    assert create(alex)["idea_revision"] == 0
    user = alex.get("/api/me/home").json()["user"]["id"]
    payload = {"request_id": "retry", "text": "Buy ETH"}
    with Session(db.engine) as session:
        _, token = drafts.claim(session, user, "create:retry", payload, 1)
        assert token
    assert alex.post("/api/ideas", json=payload).status_code == 200
    with Session(db.engine) as session:
        from fastapi import HTTPException

        with pytest.raises(HTTPException) as err:
            drafts.complete(
                session, user, "create:retry", payload, token, {"obsolete": True}
            )
        assert err.value.status_code == 409
