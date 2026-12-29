"""Bilingual everyday-language rules, verified against the actual plan engine."""

import pytest

from inkling.expressions import choices, match
from inkling.market import Bar
from inkling.rules import Plan, matches

CASES = [
    ("panic", "Buy when everyone panics", "等大家都恐慌时买入"),
    ("knife", "Catch the falling knife", "以太坊接飞刀"),
    ("wave", "Ride the wave", "我想顺势而为"),
    ("train", "Don’t miss the train", "我不想踏空"),
    ("trim", "Take some money off the table", "想先落袋为安"),
    ("cool", "The market needs to cool down", "等市场降温"),
    ("wake", "Wake me up when things get interesting", "有动静就提醒我"),
    ("next", "Find the next big thing", "寻找下一个风口"),
    ("boring", "I want something boring", "想买点无聊的东西"),
    ("greed", "Everyone is getting greedy", "大家都贪婪了"),
    ("rumor", "Buy the rumor, sell the news", "买预期，卖事实"),
    ("sleep", "I want to sleep well at night", "我想晚上睡得安稳"),
]


@pytest.mark.parametrize("key,english,chinese", CASES)
def test_bilingual_interpretations_are_distinct_and_valid(key, english, chinese):
    assert match(english) == match(chinese) == key
    options = choices(key, "ETH")
    assert 2 <= len(options) <= 4
    assert len({title for title, _, _ in options}) == len(options)
    bars = [
        Bar(time=i * 900, open=100, high=101, low=99, close=100, volume=2)
        for i in range(100)
    ]
    rules = set()
    for title, rationale, patch in options:
        assert title and rationale and patch["symbol"] == "ETH"
        assert set(patch) <= {"symbol", "mode", "entry"}
        assert isinstance(patch["entry"], dict)
        plan = Plan(**patch)
        assert plan.entry.op != "now"
        rules.add(plan.entry.model_dump_json())
        assert matches(plan.entry, bars, 99, 100) in (True, False)
        if key in {"trim", "cool", "wake", "next", "boring", "greed", "rumor", "sleep"}:
            assert plan.mode == "Watch"
        else:
            assert plan.mode == "Simulation"
    assert len(rules) == len(options)


@pytest.mark.parametrize("symbol", [None, "UNKNOWN", ""])
def test_no_orders_on_implicit_or_unsupported_assets(symbol):
    for key, _, _ in CASES:
        for _, reason, patch in choices(key, symbol):
            assert "proxy" in reason and patch["mode"] == "Watch"
            assert Plan(**patch).symbol in {"QQQ", "SPY"}


def test_knife_preserves_previous_choices_and_periods():
    key = match("Buy ETH when it stops falling like a knife.")
    options = choices(key, "eth")
    assert [title for title, _, _ in options] == [
        "Bounce 3%",
        "RSI recovery",
        "Trend and volume",
    ]
    bounce, recovery, confirmation = [Plan(**item[2]).entry for item in options]
    assert (bounce.op, bounce.value, bounce.period) == ("bounce", 3, 96)
    assert (recovery.op, recovery.value, recovery.period) == ("rsi_recovery", 30, 14)
    assert confirmation.op == "all"
    assert [(c.op, c.period, c.value) for c in confirmation.children] == [
        ("above_sma", 20, 0),
        ("volume", 20, 1.5),
    ]
    assert "24 hours" in options[0][1]
    assert "96 sessions" in choices(key, "XBI")[0][1]
    options[2][2]["entry"]["children"].clear()
    assert len(choices(key, "ETH")[2][2]["entry"]["children"]) == 2


def test_restrictive_phrases_win_and_unrelated_orders_are_left_alone():
    assert match("Wake me up when everyone panics") == "wake"
    assert match("I want to buy when there's blood in the streets.") == "panic"
    assert match("If ETH drops 3% today, buy $100") is None
    assert match("Buy $20 of ETH now") is None
    assert match("Biotech is going to be massive") is None
    assert match("I'm nervous about the market this month") is None
    assert match("Anthropic is overvalued") is None
    assert choices("unknown", "ETH") == []


@pytest.mark.parametrize(
    "text, key",
    [
        ("我想先拿点利润出来", "trim"),
        ("别让我错过这波", "train"),
        ("行情有异动时通知我", "wake"),
        ("想睡个安稳觉", "sleep"),
        ("让我买点稳健的", "boring"),
        ("我想接住下跌的飞刀", "knife"),
        ("想买在传闻卖在事实", "rumor"),
        ("趁恐慌入场", "panic"),
        ("我想顺着趋势走", "wave"),
        ("市场该凉一凉了", "cool"),
        ("帮我找下一个大机会", "next"),
        ("大家都太贪心了", "greed"),
    ],
)
def test_colloquial_chinese(text, key):
    assert match(text) == key
