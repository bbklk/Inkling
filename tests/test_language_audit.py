"""Offline checks that model interpretation cannot supply missing trade terms."""

import pytest

from inkling import planner


@pytest.fixture(autouse=True)
def conflicting_model(monkeypatch):
    prediction = planner.Interpretation(
        intent="Emotional",
        symbol="BTC",
        direction="sell",
        amount_usd=90,
        drop_pct=8,
        thesis="Sell $90 of BTC when it drops 8%.",
    )
    monkeypatch.setattr(planner, "interpret", lambda *_: prediction)


def draft(text, **answers):
    return {
        "text": text,
        "understood": planner.analyze(text, {}),
        "created_at": 100000,
        "answers": answers,
    }


def plan(text, **answers):
    return planner.suggestions(draft(text, **answers))[0]["plan"]


@pytest.mark.parametrize(
    "text", ["No idea", "Buy XYZ", "Watch ZZZ", "Buy DOGE, I'm nervous"]
)
def test_ungrounded_model_intent_cannot_choose_a_portfolio(text):
    idea = draft(text)
    u = idea["understood"]
    assert u["symbol"] is None and u["thesis"] == text
    assert planner.question(u, {})["field"] == "symbol"
    # Replaying a stale draft must also verify the original text.
    u.update(intent="Emotional", symbol="ETH", amount="100", side="buy")
    with pytest.raises(ValueError):
        planner.suggestions(idea)


@pytest.mark.parametrize(
    "text",
    [
        "Buy 2 ETH",
        "Buy two ETH",
        "Buy 0.5 BTC",
        "买入2个以太坊",
        "买入两个以太坊",
        "Buy ETH for $20k",
        "Buy -$20 of ETH",
        "Buy $20 or $40 of ETH",
        "Buy $20 ETH and DOGE",
        "Buy $20 ETH, SOL",
        "Buy DOGE using ETH",
        "Buy $20 ETH with a 4% stop",
        "Buy ETH when volume below 2x",
        "Buy ETH if RSI below 30 and MACD turns positive",
        "Buy ETH if RSI below 30 and volume below 2x",
        "Buy ETH if RSI below 30 and below $1,800",
        "Buy ETH if it drops 3% and is below $3000",
        "Buy ETH if it drops 3% or breaks out",
        "Buy ETH if it drops 3% and not on Friday",
        "Buy ETH if it drops 3% but only after earnings",
    ],
)
def test_unsupported_terms_cannot_be_partially_executed(text):
    with pytest.raises(ValueError):
        plan(text)


@pytest.mark.parametrize(
    "text", ["I won't buy ETH", "I wouldn’t sell ETH", "我不想买入以太坊"]
)
def test_negation_wins_over_conflicting_prediction_and_answers(text):
    assert plan(text, side="Buy", amount="$20", mode="Testnet")["mode"] == "Watch"


def test_explicit_order_terms_survive_model_outage(monkeypatch):
    text = "If ETH drops by 2.5% today, buy $1,000.25 of it."
    original = plan(text)
    assert original["entry"]["value"] == 2.5
    assert original["symbol"] == "ETH" and original["side"] == "buy"
    assert original["amount"] == "1000.25" and original["expires_at"] == 172800

    def unavailable(*_):
        raise TimeoutError("offline fixture")

    monkeypatch.setattr(planner, "interpret", unavailable)
    assert draft(text)["understood"]["source"] == "Rules"
    assert plan(text) == original


def test_direction_indicator_and_threshold_are_distinct():
    assert draft("A small bet on ETH")["understood"]["intent"] == "Market Opinion"
    p = plan("I want to buy $25 of ETH if RSI(9) is above 64 and volume doubles")
    assert p["mode"] == "Simulation" and p["amount"] == "25"
    assert [(c["op"], c["value"], c["period"]) for c in p["entry"]["children"]] == [
        ("rsi_above", 64, 9),
        ("volume", 2, 20),
    ]
    assert plan("ETH if RSI below 30")["mode"] == "Watch"
    priced = plan("Buy $20 of ETH when price above $2,100")
    assert priced["entry"]["value"] == 2100 and priced["amount"] == "20"
    assert plan("Buy $20 of ETH because biotech will boom")["symbol"] == "ETH"


@pytest.mark.parametrize(
    "text, answers, eligible",
    [
        ("ETH 接飞刀", {"focus": "RSI recovery", "side": "Buy"}, False),
        (
            "AI needs more electricity",
            {"focus": "XLU", "symbol": "ETH", "side": "Buy"},
            False,
        ),
        ("Buy ETH if RSI below 30", {}, False),
        ("Buy ETH below $1,800", {}, False),
        ("Buy ETH", {"amount": "$101"}, False),
        ("Buy ETH", {}, True),
        ("ETH looks expensive", {"side": "Sell"}, True),
    ],
)
def test_question_only_offers_supported_testnet_routes(text, answers, eligible):
    idea = draft(text, **({"amount": "$20"} | answers))
    q = planner.question(idea["understood"], idea["answers"])
    assert q["field"] == "mode" and ("Testnet" in q["options"]) is eligible


@pytest.mark.parametrize(
    "text",
    [
        "Buy $20 ETH DOGE",
        "Buy $20 ETH whenever markets dip",
        "Buy $20 ETH on green candles",
        "Buy $20 ETH but wait",
        "Buy $20 ETH never",
        "Buy $20 of DOGE because biotech will be massive",
        "Buy $20 of DOGE because Anthropic is overvalued",
    ],
)
def test_free_text_cannot_hide_a_second_asset_or_an_entry_condition(text):
    with pytest.raises(ValueError):
        plan(text)


@pytest.mark.parametrize(
    "claim",
    [
        "Order was submitted.",
        "The order filled.",
        "Guaranteed 40% upside.",
        "已成交。",
        "The stock is trading at $900.",
    ],
)
def test_research_cannot_invent_fills_prices_or_returns(monkeypatch, claim):
    note = planner.ResearchNote(
        research_question="What is the risk?", counterargument=claim
    )
    monkeypatch.setattr(planner, "structured", lambda *_: note)
    result = planner.guided_review(
        {"investor": "Warren Buffett"}, idea=draft("Biotech is going to be massive.")
    )
    assert result["source"] == "Rules" and claim not in result["counterargument"]
