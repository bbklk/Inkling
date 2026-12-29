"""The plan reviewed by the user must be the one that can run."""

import pytest
from conftest import signup
from sqlalchemy.orm import Session
from test_plans import prepare

from inkling import db, strategies


@pytest.fixture
def reviewed(monkeypatch):
    client = signup("Alex")
    user = client.get("/api/me/home").json()["user"]["id"]
    path, body = prepare(client, monkeypatch)
    return client, user, path, body


@pytest.mark.parametrize(
    "field",
    [
        "reviewed_plan",
        "data_version",
        "version",
        "request_id",
        "end",
        "replay_version",
        "snapshot",
    ],
)
def test_mismatched_review_cannot_activate(reviewed, field):
    client, user, path, body = reviewed
    sid = body["strategy_id"]
    table, key = (
        ("strategy_versions", sid + ":2")
        if field == "snapshot"
        else ("backtest_runs", sid + ":2:30")
    )
    with Session(db.engine) as s, s.begin():
        row = db.get(s, table, user, key)
        if field in {"snapshot", "reviewed_plan"}:
            row["plan" if field == "snapshot" else field]["amount"] = "123"
        else:
            row.pop(field)
        db.put(s, table, user, key, row)
    assert client.post(path + "/activate", json=body).status_code == 409
    assert client.get(path).json()["strategy"]["status"] == "AWAITING_CONFIRMATION"


def test_confirmed_replay_is_immutable_and_resume_rechecks_cooldown(
    reviewed, monkeypatch
):
    client, user, path, body = reviewed
    saved = client.get(path).json()["backtest"]
    assert "reviewed_plan" not in saved
    act = client.post(path + "/activate", json=body).json()
    assert act["confirmation"]["replay"] == {
        k: saved[k]
        for k in ("request_id", "start", "end", "data_version", "replay_version")
    }

    def unexpected(*args):
        pytest.fail("overwrote reviewed history")

    monkeypatch.setattr(strategies, "replay", unexpected)
    replay = client.post(
        path + "/backtest", json=body | {"request_id": "refresh"}
    ).json()
    assert replay["request_id"] == "refresh" and "reviewed_plan" not in replay
    assert client.get(path).json()["backtest"] == saved
    client.post(path + "/pause", json=body).raise_for_status()
    with Session(db.engine) as s, s.begin():
        db.put(
            s,
            "investor_profiles",
            user,
            "profile",
            {"cooldown_until": strategies.now() + 300},
        )
    assert client.post(path + "/resume", json=body).status_code == 409


def test_explanation_uses_owner_version_and_all_fills(reviewed, monkeypatch):
    client, user, path, body = reviewed
    other = signup("Sam").get("/api/me/home").json()["user"]["id"]
    sid = body["strategy_id"]
    fill = dict(
        strategy_id=sid,
        version=2,
        time=1,
        side="buy",
        price="10",
        quantity="3",
        fee="0.02",
        cloid="entry",
    )
    with Session(db.engine) as s, s.begin():
        db.put(s, "fills", user, "first", fill)
        db.put(s, "fills", user, "old", fill | {"version": 1})
        db.put(s, "fills", other, "first", fill | {"price": "777"})
        db.record(s, user, "CHECK", strategy_id=sid, version=1, reason="superseded")
        db.record(s, other, "CHECK", strategy_id=sid, version=2, reason="private")
        db.record(
            s,
            user,
            "FILLED",
            strategy_id=sid,
            version=2,
            reason="filled",
            cloid="entry",
        )
        db.record(s, user, "CHECK", strategy_id=sid, version=2, reason="unrelated")
        monkeypatch.setattr(db, "now", lambda: strategies.now() + 100)
        for i in range(110):
            db.put(s, "fills", user, str(i), fill | {"strategy_id": str(i)})
    reply = client.post(path + "/explain", json=body).json()
    assert reply["fills"] == [fill]
    assert "3 ETH at $10" in reply["reason"] and "filled" in reply["reason"]
    assert all(
        event.get("reason") not in {"superseded", "private"}
        for event in reply["events"]
    )


def test_cannot_replace_exposed_position_or_mix_restore_and_edit(reviewed):
    client, user, path, body = reviewed
    edit = body | {"patch": {"amount": "30"}}
    assert (
        client.post(
            path + "/versions",
            json=edit | {"restore_version": 1, "request_id": "incorrect-restore"},
        ).status_code
        == 422
    )
    with Session(db.engine) as s, s.begin():
        db.put(s, "positions", user, body["strategy_id"], {"open": True})
    assert client.post(path + "/versions", json=edit).status_code == 409


def test_context_updates_clear_stale_constraints_and_refuse_unsupported_answers(
    monkeypatch,
):
    client = signup("Alex")
    monkeypatch.setattr(strategies, "info", lambda *_: {})
    idea = client.post(
        "/api/ideas", json={"request_id": "idea", "text": "Buy $20 of ETH now"}
    ).json()

    def answer(field, value):
        return client.post(
            "/api/ideas/" + idea["idea_id"] + "/answers",
            json={"field": field, "answer": value, "request_id": field + "-" + value},
        )

    for field, value in [
        ("side", "maybe"),
        ("risk", "low"),
        ("frequency", "hourly"),
        ("basis", "Instruction price"),
        ("entry", "3%"),
    ]:
        assert answer(field, value).status_code == 422
    answer("side", "等待回调").raise_for_status()
    answer("entry", "4%").raise_for_status()
    assert answer("side", "卖出").json()["answers"] == {"side": "Sell"}
