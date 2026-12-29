"""Opinion routing must never silently turn an explicit order into a proxy."""

from types import SimpleNamespace

import pytest

from inkling.rules import Plan, matches
from inkling.themes import choices, match


@pytest.mark.parametrize(
    ("key", "examples"),
    [
        (
            "ai_overheated",
            [
                "I think AI is overhyped.",
                "AI investment is overheating",
                "AI被炒作过度了",
                "Artificial intelligence is a bubble.",
                "AI valuations are too expensive",
                "人工智能泡沫太大",
                "我觉得ＡＩ行业过热",
                "大模型被高估了",
            ],
        ),
        (
            "ai_power",
            [
                "AI needs more electricity",
                "Power-hungry AI",
                "Data centers require much more power",
                "人工智能需要更多的电力",
                "AI会推高用电需求",
                "数据中心太耗电了",
            ],
        ),
        (
            "gold",
            [
                "Gold will go up",
                "I'm bullish on gold",
                "黄金会涨",
                "看好金价",
                "金价将继续走高",
            ],
        ),
        (
            "gold_down",
            [
                "Gold prices will fall",
                "I'm bearish on gold",
                "黄金将下跌",
                "金价要走弱",
            ],
        ),
        (
            "btc_adoption",
            [
                "Bitcoin adoption will grow",
                "More people will adopt Bitcoin",
                "比特币会被广泛使用",
                "比特币的采用率会不断提升",
                "BTC is going mainstream",
                "Bitcoin adoption rates are rising",
                "越来越多人使用BTC",
                "比特币普及率会上升",
            ],
        ),
        (
            "btc_adoption_down",
            ["Bitcoin adoption is slowing", "使用比特币的人将减少", "BTC采用率下降"],
        ),
        (
            "semiconductors",
            [
                "Semiconductors will dominate",
                "Chipmakers will outperform",
                "半导体会主导未来",
                "看好芯片行业",
            ],
        ),
        (
            "semiconductors_down",
            ["Semiconductor stocks will slump", "看空半导体", "芯片需求将下降"],
        ),
        (
            "rate_cuts",
            [
                "Interest rates will fall next year.",
                "Fed rate cuts",
                "Rates will fall",
                "Interest rates are coming down",
                "The central bank is easing",
                "美联储明年降息",
                "利率将下行",
            ],
        ),
        (
            "rate_hikes",
            [
                "Interest rates are rising",
                "Fed rate hikes",
                "美联储可能加息",
                "央行上调利率",
            ],
        ),
    ],
)
def test_opinions(key, examples):
    for text in examples:
        assert match(text) == key, text


@pytest.mark.parametrize(
    "text",
    [
        "",
        "buy gold",
        "BUY gold because it will go up",
        "sell if gold falls",
        "short semiconductors, they will crash",
        "AI is overhyped, buy $20 of ETH",
        "When interest rates fall, alert me",
        "If BTC adoption grows, buy BTC",
        "AI is overhyped, go short",
        "Gold will go up above 3000",
        "gold will rise 3%",
        "利率下降后卖掉黄金",
        "如果美联储降息就提醒我",
        "黄金涨到3000",
        "做空过热的AI",
        "看好芯片，买入SMH",
        "看空黄金，等RSI超卖",
        "看好芯片，定投100美元",
        "Anthropic and AI are overhyped",
        "biotech will outperform semiconductors",
        "人工智能和生物科技都有泡沫",
        "Gold is not going up",
        "AI isn't overhyped",
        "黄金不会上涨",
        "AI没有泡沫",
        "比特币采用率未必会上升",
        "Gold may rise or fall",
        "Gold and semiconductors will lead",
        "Gold falls as rates rise",
        "AI will consume less electricity",
        "AI needs more computing power",
        "The power of AI",
        "I need more electricity",
        "Goldfish prices are rising",
        "Potato chips will dominate",
        "Exchange rates will rise",
        "Tax rates will fall",
        "Growth rates are rising",
        "Shipping rates are falling",
        "The Fed expects growth",
        "美联储预计经济增长",
        "AI needs more compute power",
        "我并不看好金价",
        "Bitcoin adoption",
        "BTC will go up",
        "BTC $20",
        "下周黄金",
        "芯片",
        "利率",
        "Oil demand will grow",
        "AI is powerful",
        "Chairs are overhyped",
        "黄金周游客增长",
    ],
)
def test_abstains(text):
    assert match(text) is None


@pytest.mark.parametrize(
    ("key", "side", "symbols"),
    [
        ("ai_overheated", "sell", ["QQQ", "SMH"]),
        ("ai_power", "buy", ["XLU", "XLU"]),
        ("gold", "buy", ["GLD", "GLD"]),
        ("gold_down", "sell", ["GLD", "GLD"]),
        ("btc_adoption", "buy", ["BTC", "BTC"]),
        ("btc_adoption_down", "sell", ["BTC", "BTC"]),
        ("semiconductors", "buy", ["SMH", "QQQ"]),
        ("semiconductors_down", "sell", ["SMH", "QQQ"]),
        ("rate_cuts", "buy", ["TLT", "XLU"]),
        ("rate_hikes", "sell", ["TLT", "XLU"]),
    ],
)
def test_variants(key, side, symbols):
    variants = choices(key)
    assert len({title for title, _, _ in variants}) == len(variants) == 3
    plans = []
    for title, why, params in variants:
        assert title and why and params["symbol"] in title
        assert isinstance(params["entry"], dict)
        assert set(params) <= {"symbol", "side", "mode", "entry"}
        plans.append(Plan.model_validate(params))
    direct, signal, watch = plans
    assert [direct.symbol, signal.symbol] == symbols
    assert direct.side == signal.side == watch.side == side
    assert direct.mode == signal.mode == "Simulation"
    assert direct.entry.op == "now"
    trend = signal.entry
    if side == "sell":
        assert trend.op == "not"
        (trend,) = trend.children
    assert trend.op == "above_sma" and trend.period == 20
    assert watch.mode == "Watch" and watch.symbol == direct.symbol
    assert watch.entry.op == "volume" and watch.entry.value == 2
    variants[1][2]["entry"]["op"] = "now"
    assert choices(key)[1][2]["entry"]["op"] != "now"


def test_unknown_has_no_fallback():
    assert choices("unknown") == []
    assert choices("ai_power_down") == []


@pytest.mark.parametrize(("key", "rising"), [("gold", True), ("gold_down", False)])
def test_signal_timing_and_alert_threshold(key, rising):
    _, signal, watch = [Plan.model_validate(params) for _, _, params in choices(key)]
    bars = [SimpleNamespace(close=100 + i, volume=10) for i in range(21)]
    assert not matches(signal.entry, bars, 18, 100)
    assert matches(signal.entry, bars, 19, 100) == rising
    bars[-1].close = 80
    assert matches(signal.entry, bars, 20, 100) != rising
    bars[-1].volume = 20
    assert not matches(watch.entry, bars, 20, 100)
    bars[-1].volume = 21
    assert matches(watch.entry, bars, 20, 100)
