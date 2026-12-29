"""Map everyday language to alternative, inspectable rules. No order authority."""

import re
from copy import deepcopy
from typing import get_args
from unicodedata import normalize

from .rules import Asset

# Prefer the more restrictive interpretation when a sentence includes several cues.
_PATTERNS = {
    "rumor": r"buy (?:the )?rumou?rs?.{0,36}sell (?:the )?news|买(?:在)?(?:传闻|谣言|预期|消息).{0,10}卖(?:在)?(?:事实|新闻|消息|兑现)|利好兑现",
    "trim": r"(?:take|taking).{0,32}off the table|lock in (?:some )?(?:gains|profits)|落袋为安|落袋一部分|部分止盈|分批止盈|先收回(?:点|部分)?本金|减点仓|拿点利润|先套现|收回部分利润",
    "wake": r"wake me (?:up )?when|(?:ping|alert|notify) me when things get interesting|(?:有大?动静|有意思|有看头|有行情|热闹|异动|有趣).{0,10}(?:叫醒|叫|提醒|通知)我",
    "sleep": r"sleep (?:well|better|soundly|easy|at night)|睡得(?:着|好|安稳|踏实|安心)|安心睡|睡个(?:好|安稳|踏实)觉|夜里能睡|睡不着",
    "boring": r"\bboring\b|steady and (?:slow|safe)|slow and steady|无聊(?:的|点|些)|稳稳的|稳当点|稳健的|稳健?一?点|省心(?:的|点)|不想折腾",
    "cool": r"(?:cool|cooling|cools) (?:off|down)|(?:market|prices?) needs? (?:a )?breather|(?:市场|行情|价格|大盘|股市|等).{0,8}(?:冷静|降温|冷却|凉一凉|消消火)",
    "greed": r"\bgreed(?:y|ier)?\b|\beuphoria\b|贪婪|贪心|市场狂热|全民狂热|人都疯了",
    "next": r"next big thing|next (?:big )?(?:trend|winner|breakthrough)|下(?:一)?个(?:大)?(?:风口|热点|机会|爆款|趋势|潜力股|大事件)|下一个大热|新风口",
    "knife": r"falling (?:like (?:a |the )?)?kni(?:fe|ves)|catch.{0,18}(?:the |a )?knife|接住?(?:下落的|下跌的|掉下来的)?飞刀|空手接刀|止跌反弹|抄底",
    "panic": r"\bpanic(?:s|king|ked)?\b|blood in the streets?|恐慌|血流成河|血流满街|满街是血|哀鸿遍野|人心惶惶",
    "train": r"miss(?:ing)? (?:out on )?(?:the |this |that )?(?:train|boat)|\bfomo\b|错过.{0,8}(?:车|船|行情|机会|这波)|踏空|赶上.{0,6}(?:车|船)|别落下我|赶紧上车",
    "wave": r"rid(?:e|ing) (?:the |this |a )?wave|follow the trend|乘风破浪|顺势而为|顺势而上|乘势而上|跟(?:着|上)?(?:这波)?(?:趋势|浪潮)|乘风而上|顺着趋势|乘着浪|骑浪|冲浪",
}


def match(text: str) -> str | None:
    """Recognize a phrase without inferring an asset, side or order size."""
    clean = normalize("NFKC", text).casefold().replace("’", "'")
    clean = " ".join(clean.split())
    return next(
        (key for key, pattern in _PATTERNS.items() if re.search(pattern, clean)), None
    )


def _volume(multiplier):
    return {"op": "volume", "value": multiplier, "period": 20}


def _breakout(period):
    return {"op": "breakout", "period": period}


def _all(*terms):
    return {"op": "all", "children": list(terms)}


def _not(term):
    return {"op": "not", "children": [term]}


_sma20 = {"op": "above_sma", "period": 20}
_hot = _not({"op": "rsi_below", "value": 70, "period": 14})
_drop3 = {"op": "drop", "value": 3}

# Thresholds are candidate assumptions. The monitor and replay interpret the
# same condition vocabulary. Each delivery gets independent mutable objects.
_HYPOTHESES = {
    "panic": [
        (
            "Oversold",
            "RSI(14) below 30 flags persistent selling. A weak market can stay oversold.",
            {"op": "rsi_below", "value": 30},
        ),
        (
            "Opening shock",
            "A fall of at least 3% from the session open measures a sudden loss. A gap before the open is outside this test.",
            _drop3,
        ),
        (
            "Heavy selling",
            "Volume above 2× its previous 20-bar average with RSI(14) below 40 suggests pressure. Volume alone cannot identify sellers.",
            _all(_volume(2), {"op": "rsi_below", "value": 40}),
        ),
    ],
    "knife": [
        (
            "Bounce 3%",
            "A 3% rebound from the lowest price in 96 bars tests a bounce. A fresh low can follow.",
            {"op": "bounce", "value": 3, "period": 96},
        ),
        (
            "RSI recovery",
            "RSI(14) crossing up through 30 tests fading selling pressure. A single crossing can reverse.",
            {"op": "rsi_recovery", "value": 30},
        ),
        (
            "Trend and volume",
            "Price above its 20-bar average with volume above 1.5× the previous 20-bar average tests participation. The signal can arrive late.",
            _all(_sma20, _volume(1.5)),
        ),
    ],
    "wave": [
        (
            "Two trend windows",
            "Price above both 20-bar and 50-bar averages suggests strength across horizons. The averages can still slope down.",
            _all(_sma20, {"op": "above_sma", "period": 50}),
        ),
        (
            "Trend breakout",
            "Trading above the highest high of the previous 20 bars tests continuation. A brief spike can trigger it.",
            _breakout(20),
        ),
    ],
    "train": [
        (
            "Early breakout",
            "Price above the prior 10-bar high can catch a move early. Short windows can produce false starts.",
            _breakout(10),
        ),
        (
            "Breakout with participation",
            "A prior 20-bar high cleared on more than 2× average volume over the prior 20 bars adds confirmation. Waiting may miss the move.",
            _all(_breakout(20), _volume(2)),
        ),
    ],
    "trim": [
        (
            "Review gains",
            "RSI(14) at or above 70 prompts a profit review. Cost basis and holdings are unknown, so no gain or sale is assumed.",
            _hot,
        ),
        (
            "Review concentration",
            "A new high above the previous 20 bars prompts a sizing review. Confirm held units and a reduction fraction before considering a sale.",
            _breakout(20),
        ),
    ],
    "cool": [
        (
            "Momentum cools",
            "RSI(14) below 50 identifies weak momentum. The signal can persist during a decline.",
            {"op": "rsi_below", "value": 50},
        ),
        (
            "Back to average",
            "Price at or below the 20-bar average identifies a potential reset. The rule does not verify a prior rally.",
            _not(_sma20),
        ),
    ],
    "wake": [
        (
            "Unusual activity",
            "Volume above 2× the prior 20-bar average flags attention. It gives no direction.",
            _volume(2),
        ),
        (
            "Sharp decline",
            "A 3% fall from the session open flags downside movement. This proxy omits intraday reversals and other volatility.",
            _drop3,
        ),
        (
            "Range break",
            "Price above the prior 20-bar high flags upside movement. A thin market can exaggerate the signal.",
            _breakout(20),
        ),
    ],
    "next": [
        (
            "Emerging strength",
            "A breakout above the previous 50-bar high is a research lead. Verify the underlying theme and dated news separately.",
            _breakout(50),
        ),
        (
            "Growing attention",
            "Volume above 2× its prior 20-bar average with price above its 20-bar average flags activity. Verify adoption and revenue independently.",
            _all(_volume(2), _sma20),
        ),
    ],
    "boring": [
        (
            "Downside budget",
            "A 2% decline from the session open prompts a loss-budget review. Historical quiet cannot guarantee low risk.",
            {"op": "drop", "value": 2},
        ),
        (
            "Scheduled review",
            "On Fridays, review diversification and a weekly contribution budget. This reminder does not place recurring orders.",
            {"op": "friday"},
        ),
        (
            "Activity risk",
            "Volume above 2× its previous 20-bar average flags unusual activity. Portfolio volatility and diversification require separate estimates.",
            _volume(2),
        ),
    ],
    "greed": [
        (
            "Stretched momentum",
            "RSI(14) at or above 70 flags stretched momentum. Strong trends can sustain this level.",
            _hot,
        ),
        (
            "Crowded move",
            "A 10-bar breakout with volume above 2× the previous 20-bar average flags unusual demand. Investor positioning is unverified.",
            _all(_breakout(10), _volume(2)),
        ),
    ],
    "rumor": [
        (
            "Attention before a catalyst",
            "Volume above 2× its prior 20-bar average is an attention proxy. No verified event timestamp is available to establish a pre-event window.",
            _volume(2),
        ),
        (
            "Possible reversal",
            "A 3% drop from the session open flags potential weakness. A dated release and verified holdings are required to evaluate a post-event sale.",
            _drop3,
        ),
    ],
    "sleep": [
        (
            "Loss-budget alert",
            "A 1% decline from the session open flags exposure for review. Actual portfolio loss depends on position sizes.",
            {"op": "drop", "value": 1},
        ),
        (
            "Longer trend alert",
            "Price at or below the 50-bar average prompts a concentration review. No hedge or automatic exit is assumed.",
            _not({"op": "above_sma", "period": 50}),
        ),
    ],
}


def choices(key: str, symbol: str | None) -> list[tuple[str, str, dict]]:
    """Return plan overrides. The caller must also check explicit user intent."""
    selected = (symbol or "").strip().upper()
    proxy = selected not in get_args(Asset)
    if proxy:
        selected = "QQQ" if key == "next" else "SPY"
    observe = proxy or key not in {"panic", "knife", "wave", "train"}
    result = []
    for title, why, entry in _HYPOTHESES.get(key, []):
        overrides = {"symbol": selected, "entry": deepcopy(entry)}
        if observe:
            overrides["mode"] = "Watch"
        if proxy:
            why += f" {selected} is an illustrative proxy. The intended exposure is unverified."
        if key == "knife" and entry["op"] == "bounce":
            why += (
                " The 96 bars cover 24 hours on a 15-minute feed."
                if selected in {"ETH", "BTC"}
                else " On daily data this covers 96 sessions."
            )
        result.append((title, why, overrides))
    return result
