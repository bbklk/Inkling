"""Conservative bilingual routing for opinions, separate from order parsing."""

import re
import unicodedata


def _words(pattern: str) -> str:
    # A Chinese character can touch a ticker. Unicode \b misses that boundary.
    return rf"(?<![a-z0-9])(?:{pattern})(?![a-z0-9])"


_OTHER = re.compile(
    r"anthropic|bio\s*tech|生物科|生物医|生技|生物制药|"
    + _words(
        r"eth|ethereum|spy|xbi|ibb|qqq|amzn|googl|gld|xlu|tlt|smh|xle|uup|vrtx|regn"
    )
    + r"|以太坊"
)
_ORDER = re.compile(
    _words(
        r"buy(?:ing)?|sell(?:ing)?|purchase|trade|order|invest|long(?! term)|short(?! term)|"
        r"enter|exit|hedge|dca|stop|limit|take profit|position|add to|close|open|allocate|"
        r"if|when|once|unless|until|below|above|under|over(?= \d)|at(?= \d)|"
        r"rsi|sma|ema|moving average|breakout|pullback|volume"
    )
    + r"|买|卖|做多|做空|开仓|平仓|下单|挂单|加仓|减仓|仓位|交易|定投|建仓|"
    r"止损|止盈|限价|入场|出场|如果|假如|一旦|若|等到|当.{0,20}时|低于|高于|"
    r"跌到|涨到|跌至|涨至|均线|成交量|突破|回调|[$¥%<>≤≥]|[0-9]\s*(?:美元|刀|usd)"
)
_UNCERTAIN = re.compile(
    _words(
        r"no|not|never|without|neither|unlikely|doubt|deny|disagree|[a-z]+n['’]t|dont|wont|isnt|arent|cannot"
    )
    + r"|不(?!断)|没|并非|未必|否认|怀疑|[?]"
)
_UP = re.compile(
    _words(
        r"bullish|upside|appreciate|head(?:ing)? up|(?:go|going|goes|move|moving) up|higher|ris(?:e|es|ing)|"
        r"grow(?:th|s|ing)?|increase[sd]?|increasing|surge[sd]?|surging|rally(?:ing)?|"
        r"soar(?:s|ing)?|gain(?:s|ing)?|climb(?:s|ing)?|boom(?:s|ing)?|"
        r"dominat(?:e|es|ing)|outperform|lead|the future|massive|accelerat(?:e|es|ing)|"
        r"expand(?:s|ing)?|widen(?:s|ing)?|take off|explode|skyrocket"
    )
    + r"|看好|看多|看涨|上涨|要涨|会涨|将涨|还涨|大涨|走高|上行|上升|走强|变贵|升值|飙升|创新高|"
    r"增长|增多|增加|提高|提升|攀升|扩大|扩张|加速|主导|称霸|统治|爆发|崛起|是未来|领涨|领先|占据主流"
)
_DOWN = re.compile(
    _words(
        r"bearish|downside|(?:go|going|goes|move|moving) down|lower|fall(?:s|ing)?|"
        r"drop(?:s|ping)?|declin(?:e|es|ing)|crash(?:es|ing)?|sink(?:s|ing)?|"
        r"slump|plunge|shrink(?:s|ing)?|weaken(?:s|ing)?|fade|slow(?:s|ing)?|"
        r"contract(?:s|ing)?|lose ground|cool(?:s|ing)?|underperform|overvalued"
    )
    + r"|看空|看跌|下跌|要跌|会跌|将跌|还跌|大跌|暴跌|走低|下行|下降|下滑|走弱|回落|贬值|"
    r"减少|减缓|放缓|减速|萎缩|收缩|退潮|衰退|崩盘|过热|高估|泡沫"
)
_AI = re.compile(
    _words(r"ai|artificial intelligence|genai|generative ai") + r"|人工智能|大模型"
)
_HYPE = re.compile(
    _words(
        r"over ?hyped|over ?heat(?:ed|ing)|over ?valued|overrated|bubble|frothy|too expensive|"
        r"all hype|too much hype|just hype|priced for perfection|hype (?:has )?gone too far"
    )
    + r"|过热|太热|过度炒作|炒作过度|炒过头|炒作过头|炒得太热|炒得太高|泡沫|高估|估值过高|估值太高|太贵|吹过头|吹得太过"
)
_POWER = re.compile(
    _words(
        r"(?:need\w*|require\w*|consum\w*|use\w*|demand\w*|hungry for) (?:\w+ ){0,3}(?<!computing )(?<!processing )(?<!political )(?:electricity|power|energy)|"
        r"(?:electricity|power|energy) hungry|more (?:electricity|power)|"
        r"(?:electricity|power|energy) (?:use|consumption|demand)|demand for (?:electricity|power|energy)"
    )
    + r"|(?:需要|消耗|耗费|拉动|推高|带动|刺激|增加).{0,8}(?:电力|能源|用电|更多的?电)|"
    r"用电(?:量|需求|大户|越来越多)|电力需求|耗电|吃电|缺电|电荒|越来越费电|越来越多的?电"
)
_GOLD = re.compile(
    _words(r"gold(?! (?:medal|standard|miners?|mines?|jewelry|rush))")
    + r"|黄金(?!周|时代|时段)|金价"
)
_BTC = re.compile(_words(r"btc|bitcoin") + r"|比特币")
_ADOPTION = re.compile(
    _words(
        r"adoption|usage|us(?:e|ing|ers?|ed)|accept(?:ance|ed)|adopt(?:ed|ing)?|mainstream"
    )
    + r"|普及|采用|使用|用户|接受|应用|主流"
)
_WIDER = re.compile(
    r"(?:go|going|become|becoming) mainstream|more (?:widely|people|users)|mass adoption|"
    r"越来越(?:多|普及|广泛)|更加普及|成为主流|更多人|会普及|将普及|广泛(?:使用|采用|接受)"
)
_CHIPS = re.compile(
    _words(
        r"semiconductors?|semis|chip ?makers?|chip (?:industry|sector|stocks|companies)|chips(?! and fries)"
    )
    + r"|半导体|芯片"
)
_RATES = re.compile(
    _words(r"interest rates?|policy rates?|fed funds(?: rates?)?|rate (?:cut|hike)s?")
    + r"|^(?:(?:i think|i believe|us|u\.s\.) )?rates (?:are |will |could |may |seem |going |to |should |might )*"
    r"(?:rise|risin|fall|drop|go |higher|lower|declin|increas|head|com(?:e|ing) down)"
    + r"|利率|降息|加息"
)
_BANK = re.compile(_words(r"fed(?:eral reserve)?|central bank") + r"|美联储|央行")
_CUT = re.compile(
    _words(
        r"cuts?|cutting|easing|ease|lower(?:ing)?|reductions?|com(?:e|ing) down|go down"
    )
    + r"|降息|下调|宽松|降低"
)
_HIKE = re.compile(
    _words(r"hikes?|hiking|tighten(?:ing)?|raises?|raising|going up")
    + r"|加息|上调|收紧|提高"
)


def match(text: str) -> str | None:
    """Abstain on orders, ambiguous directions and competing theses."""
    t = re.sub(
        r"[\s‐‑–—-]+", " ", unicodedata.normalize("NFKC", text).casefold()
    ).strip()
    if _OTHER.search(t) or _ORDER.search(t) or _UNCERTAIN.search(t):
        return None
    up, down = bool(_UP.search(t)), bool(_DOWN.search(t))
    ai = bool(_AI.search(t))
    power = bool(_POWER.search(t)) and (
        ai or bool(re.search(r"data cent(?:er|re)s?|数据中心", t))
    )
    gold, btc = bool(_GOLD.search(t)), bool(_BTC.search(t))
    chips = bool(_CHIPS.search(t)) and not re.search(
        r"potato|poker|tortilla|fish and|chocolate|blue chips", t
    )
    bank_action = _BANK.search(t) and (_CUT.search(t) or _HIKE.search(t))
    rates = bool(_RATES.search(t) or bank_action) and not re.search(
        r"exchange rates?|mortgage rates?|inflation rates?|tax rates?|unemployment rates?|adoption rates?|汇率|失业率",
        t,
    )
    # Count the subjects before picking a direction. "Gold falls as rates rise"
    # cannot safely be reduced to a single trade by word order.
    if sum([ai or power, gold, btc, chips, rates]) != 1:
        return None
    if ai and _HYPE.search(t):
        return "ai_overheated" if not (up or power) else None
    if power:
        if down or re.search(
            r"less|fewer|computing power|compute power|processing power|political power|节电|节能|更少",
            t,
        ):
            return None
        return "ai_power"
    if rates:
        up = up or bool(_HIKE.search(t))
        down = down or bool(_CUT.search(t))
        return None if up == down else ("rate_hikes" if up else "rate_cuts")
    if btc and _ADOPTION.search(t):
        up = up or bool(_WIDER.search(t))
        key = "btc_adoption"
    elif gold:
        key = "gold"
    elif chips:
        key = "semiconductors"
    else:
        return None
    return None if up == down else (key if up else key + "_down")


# Rationale describes exposure, not live availability, which is checked separately.
_EXPOSURE = {
    "ai_overheated": (
        "QQQ",
        "Nasdaq-100 proxy",
        "QQQ includes large AI investors. Its other holdings and changes in interest rates can outweigh an AI repricing.",
        "SMH",
        "Chip supplier proxy",
        "Slower AI spending could weigh on chip suppliers in SMH. Demand from other industries could offset that effect.",
    ),
    "ai_power": (
        "XLU",
        "Utility proxy",
        "XLU holds utilities that may supply data centers. Regulation and grid costs can limit the benefit of higher demand.",
        "XLU",
        "Utility trend",
        "Check whether utility shares are strengthening. XLU can rise on lower borrowing costs even if electricity demand is flat.",
    ),
    "gold": (
        "GLD",
        "Bullion proxy",
        "GLD tracks gold bullion less expenses. Fund shares can trade away from the value of their gold.",
        "GLD",
        "Bullion trend",
        "GLD prices offer a second way to test the gold thesis. A trend signal can arrive late or reverse.",
    ),
    "btc_adoption": (
        "BTC",
        "Bitcoin price",
        "BTC is the asset in the thesis. Its testnet perpetual price can diverge from spot and cannot measure adoption.",
        "BTC",
        "Bitcoin trend",
        "Check whether BTC price follows the adoption thesis. Speculation can move price independently of usage.",
    ),
    "semiconductors": (
        "SMH",
        "Chip sector ETF",
        "SMH holds semiconductor companies. Large holdings can drive the result even when other chip stocks move differently.",
        "QQQ",
        "Nasdaq-100 proxy",
        "QQQ includes chip companies alongside other large firms. Unrelated businesses dilute the semiconductor exposure.",
    ),
    "rate_cuts": (
        "TLT",
        "Long Treasury proxy",
        "TLT can gain when long Treasury yields fall. Policy cuts may already be priced in or leave long yields unchanged.",
        "XLU",
        "Utility proxy",
        "Lower borrowing costs may help utilities in XLU. Regulation and financing schedules can delay or offset the effect.",
    ),
    "rate_hikes": (
        "TLT",
        "Long Treasury proxy",
        "TLT can lose value when long Treasury yields rise. A policy hike need not lift long yields.",
        "XLU",
        "Utility proxy",
        "Rising borrowing costs may weigh on utilities in XLU. Fixed-rate debt and regulated tariffs can cushion the impact.",
    ),
}


def choices(key: str) -> list[tuple[str, str, dict]]:
    """Return fresh partial Plans. The caller supplies budget, mode and exit."""
    exposure = _EXPOSURE.get(key.removesuffix("_down"))
    if not exposure or (
        key.endswith("_down")
        and key not in {"gold_down", "btc_adoption_down", "semiconductors_down"}
    ):
        return []
    symbol, label, why, alt, alt_label, alt_why = exposure
    bearish = key in {"ai_overheated", "rate_hikes"} or key.endswith("_down")
    side = "sell" if bearish else "buy"
    trend = {"op": "above_sma", "period": 20}
    if bearish:
        trend = {"op": "not", "children": [trend]}
    trigger = "at or below" if bearish else "above"
    return [
        (
            f"{label} · {symbol}",
            why,
            {"symbol": symbol, "side": side, "entry": {"op": "now"}},
        ),
        (
            f"{alt_label} · {alt}",
            f"Wait for {alt} {trigger} its 20-bar average. {alt_why}",
            {"symbol": alt, "side": side, "entry": trend},
        ),
        (
            f"Watch {symbol} volume",
            f"Alert when {symbol} volume exceeds twice its prior 20-bar average. Unusual activity alone cannot confirm the thesis or direction.",
            {
                "symbol": symbol,
                "side": side,
                "mode": "Watch",
                "entry": {"op": "volume", "period": 20, "value": 2},
            },
        ),
    ]
