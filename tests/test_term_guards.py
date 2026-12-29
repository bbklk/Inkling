import pytest

from inkling import planner


@pytest.fixture(autouse=True)
def untrusted_prediction(monkeypatch):
    model = planner.Interpretation(
        intent="Market Opinion",
        symbol="ETH",
        direction="sell",
        amount_usd=90,
        drop_pct=4,
        thesis="Possible price pressure",
    )
    monkeypatch.setattr(planner, "interpret", lambda *_: model)


def draft(text, **answers):
    return dict(
        text=text,
        understood=planner.analyze(text, {"investor": "Custom"}),
        answers=answers,
        created_at=1000000,
    )


def test_research_fields_only():
    u = draft("Overpriced assets worry me.")["understood"]
    assert u["source"] == "Agno" and u["thesis"] == "Possible price pressure"
    assert "commentary" not in u
    assert all(u[field] is None for field in ("symbol", "side", "amount", "drop_pct"))
    assert planner.question(u, {})["field"] == "symbol"
    assert planner.question(u, {"symbol": "ETH"})["field"] == "side"
    assert planner.question(u, {"symbol": "ETH", "side": "Buy"})["field"] == "amount"


@pytest.mark.parametrize(
    "text",
    [
        "Do not buy $20 of ETH.",
        "Don't sell ETH",
        "I only want to watch ETH",
        "不要买ETH，只观察，不下单",
        "暂时别买以太坊",
        "只观察 Anthropic 的估值",
        "Watch Anthropic without trading",
    ],
)
def test_no_trade_overrides_conflicting_answers(text):
    idea = draft(text, mode="Testnet", side="Buy", symbol="ETH", amount="$20")
    assert idea["understood"]["side"] == "watch"
    assert planner.question(idea["understood"], idea["answers"]) is None
    assert all(o["plan"]["mode"] == "Watch" for o in planner.suggestions(idea))


@pytest.mark.parametrize(
    "answer",
    [{"mode": "Watch"}, {"side": "Watch"}, {"focus": "Valuation watch"}],
)
def test_all_proxies_honor_watch(answer):
    options = planner.suggestions(draft("Anthropic is overvalued", **answer))
    assert len(options) == 4
    assert all(o["plan"]["mode"] == "Watch" for o in options)


@pytest.mark.parametrize(
    "text",
    [
        "Buy $20 now",
        "Buy ETH",
        "ETH looks expensive",
        "ETH for $20",
        "Buy ETH below $90",
        "Buy $20 of ETH and BTC",
        "Buy or sell $20 of ETH",
        "If ETH drops 3% today, buy $100",
    ],
)
def test_no_default_testnet_order_even_from_older_draft(text):
    idea = draft(text, mode="Testnet")
    idea["understood"].update(symbol="ETH", amount="90", side="sell")
    with pytest.raises(ValueError):
        planner.suggestions(idea)


@pytest.mark.parametrize("answer", ["-20", "$20 or $30", "20%"])
def test_no_lossy_amount_conversion(answer):
    with pytest.raises(ValueError):
        planner.suggestions(draft("Buy ETH", amount=answer, mode="Testnet"))


def test_explicit_terms_and_clarifications():
    order = draft("If ETH drops 3% today, buy $100", mode="Testnet", basis="UTC open")
    plan = planner.suggestions(order)[0]["plan"]
    assert plan["mode"] == "Testnet" and plan["amount"] == "100"
    assert plan["entry"]["op"] == "drop" and plan["entry"]["value"] == 3
    assert plan["side"] == "buy" and plan["symbol"] == "ETH"
    revised = draft("ETH looks expensive", mode="Testnet", amount="25美元", side="卖出")
    plan = planner.suggestions(revised)[0]["plan"]
    assert plan["mode"] == "Testnet" and plan["amount"] == "25"
    assert plan["side"] == "sell" and plan["symbol"] == "ETH"


def test_unparsed_pullback_never_opens_immediately():
    idea = draft("Buy $20 of ETH on a three percent pullback", mode="Testnet")
    assert planner.suggestions(idea)[0]["plan"]["mode"] == "Watch"


def test_waiting_for_pullback_needs_an_explicit_threshold():
    idea = draft("ETH looks expensive", side="Wait for a pullback")
    u = idea["understood"]
    a = idea["answers"]
    assert planner.question(u, a)["field"] == "entry"
    a.update(amount="20", mode="Testnet")
    with pytest.raises(ValueError):
        planner.suggestions(idea)
    a["entry"] = "3%"
    assert planner.question(u, a)["field"] == "basis"
    a["basis"] = "UTC open"
    plan = planner.suggestions(idea)[0]["plan"]
    assert plan["entry"]["op"] == "drop" and plan["entry"]["value"] == 3


def test_limit_request_does_not_turn_into_a_market_order():
    idea = draft("Buy $20 of ETH at $1500", mode="Testnet")
    assert planner.suggestions(idea)[0]["plan"]["mode"] == "Watch"
