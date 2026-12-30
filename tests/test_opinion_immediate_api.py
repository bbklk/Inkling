"""Offline regression for the two frontend proposal handoffs."""

import pytest
from conftest import signup

from inkling import planner, strategies

VIEW = "大家都在抢着上车的时候，我想先下车等一等。"
END = {"mode": "Simulation", "exit": "After 5 minutes"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(strategies, "info", lambda *_: {"ETH": "2400"})
    monkeypatch.setattr(planner, "interpret", lambda *_: None)
    return signup("opiniondemo")


def post(client, path, **data):
    response = client.post(path, json=data)
    assert response.status_code == 200, response.text
    return response.json()


def propose(client, text, intent, answers, eligible=False):
    idea = post(client, "/api/ideas", request_id="start", text=text)
    assert idea["intent"] == intent
    assert idea["understood"]["testnet_eligible"] is eligible
    if intent == "Market Opinion":
        assert not any(idea["understood"][k] for k in ("side", "expression", "symbol"))
    base = "/api/ideas/" + idea["idea_id"]
    for rev, (field, answer) in enumerate(answers.items()):
        assert idea["idea_revision"] == rev
        assert idea["question"]["field"] == field
        if field == "mode":
            assert ("Testnet" in idea["question"]["options"]) is eligible
            if not eligible:
                denied = client.post(
                    base + "/answers",
                    json={
                        "request_id": "denied",
                        "expected_revision": rev,
                        "field": field,
                        "answer": "Testnet",
                    },
                )
                assert denied.status_code == 422
        idea = post(
            client,
            base + "/answers",
            request_id=field,
            expected_revision=rev,
            field=field,
            answer=answer,
        )
    assert idea["question"] is None
    result = post(
        client, base + "/strategies", request_id="plans", expected_revision=len(answers)
    )
    (only,) = result["strategies"]
    assert only["status"] == "READY" and only["execution_readiness"] is None
    assert only["original_idea"] == text
    return only["plan"]


@pytest.mark.parametrize(
    "text",
    [
        "Buy $20 of ETH right away.",
        "Buy $20 of ETH right now.",
        "Buy $20 of ETH immediately.",
        "马上买入 20 美元 ETH",
        "立刻买入 20 美元 ETH",
        "立即买入 20 美元 ETH",
        "Buy $20 of ETH now.",
        "现在就买 20 美元的 ETH。",
    ],
)
def test_immediate(client, text):
    p = propose(
        client, text, "Direct Order", END, eligible=text == "Buy $20 of ETH now."
    )
    assert (p["side"], p["symbol"], p["amount"]) == ("buy", "ETH", "20")
    assert (p["mode"], p["entry"]["op"], p["exit_minutes"]) == ("Simulation", "now", 5)


@pytest.mark.parametrize("side", ["Buy", "Sell", "Wait for a pullback", "Watch"])
def test_opinion(client, side):
    answers = {"symbol": "ETH", "side": side}
    waiting = side == "Wait for a pullback"
    if waiting:
        answers.update(entry="3%", basis="UTC open")
    if side != "Watch":
        answers.update(amount="$20", **END)
    p = propose(client, VIEW, "Market Opinion", answers)
    assert p["symbol"] == "ETH"
    if side == "Watch":
        assert p["mode"] == "Watch"
        return
    assert p["mode"] == "Simulation" and p["exit_minutes"] == 5 and p["amount"] == "20"
    assert p["side"] == ("sell" if side == "Sell" else "buy")
    assert p["entry"]["op"] == ("drop" if waiting else "now")
    if waiting:
        assert p["entry"]["value"] == 3 and p["basis"] == "utc_open"


@pytest.mark.parametrize(
    "text",
    [
        VIEW + " 只在利好消息后。",
        "马上买入 20 美元 ETH 和 BTC",
        "Buy $20 of ETH and BTC right now.",
        "Buy $20 of ETH right now but wait for the news",
        "Buy $20 of ETH immediately with a 4% stop",
    ],
)
def test_unrecognized_conditions_remain_blocked(text):
    with pytest.raises(ValueError):
        planner.suggestions(
            {
                "text": text,
                "answers": dict(symbol="ETH", side="Buy", amount="$20", **END),
            }
        )


def test_incomplete_opinion_never_uses_default_budget():
    with pytest.raises(ValueError, match="amount"):
        planner.suggestions(
            {"text": VIEW, "answers": dict(symbol="ETH", side="Buy", **END)}
        )
