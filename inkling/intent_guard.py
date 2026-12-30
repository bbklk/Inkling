"""Only a fully recognized order grammar can originate a testnet proposal."""

import re
from unicodedata import normalize

from .rules import Asset, Condition

_DOLLARS = r"(?:\$\s*\d+(?:\.\d+)?|usd\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:usd|美元|刀))"
_BUDGET = re.compile(
    r"(?<![-−\d.,])(?:(?:\$|usd)\s*(\d+(?:\.\d+)?)(?!\d|[.,]\d|[a-z])"
    r"|(\d+(?:\.\d+)?)\s*(?:美元|usd\b|刀))",
    re.IGNORECASE,
)
_ETH = r"(?:eth|ethereum|以太坊|以太)"
_ACTION = rf"(?:(?:buy|sell|买入?|卖出?)\s*(?:(?:{_DOLLARS})\s*(?:of|的)?\s*(?:{_ETH}|it)?|{_ETH}(?:\s*(?:for\s*)?{_DOLLARS})?))"
_DROP = rf"(?:if|when|如果|当)?\s*(?:{_ETH}|it)?\s*(?:drops?|falls?|跌|下跌|回落)\s*\d+(?:\.\d+)?%\s*(?:today|今天|今日|时)?"
_ORDERS = re.compile(
    rf"(?:please\s+)?(?:today |今天|今日)?(?:{_ACTION}(?:\s*(?:now|立即|现在|today))?|{_DROP}[\s,]*{_ACTION}|{_ACTION}[\s,]*{_DROP})"
)
_ETH_VIEW = re.compile(
    rf"{_ETH}\s*(?:(?:is |looks |is getting )?(?:too )?expensive|太贵了?)?"
)
_PERCENT = r"(?<![\d.,-])(\d+(?:\.\d+)?)\s*%"
_MOVE = r"(?:\bdrops?\b|\bfalls?\b|\bpullback\b|\bdown\b|下?跌了?|回落了?|回调了?)"
_DROP_TERM = re.compile(rf"(?:{_MOVE}\s*(?:by |of )?{_PERCENT}|{_PERCENT}\s*{_MOVE})")
_SYMBOL = re.compile(
    r"(?<![a-z0-9])(?:"
    + "|".join(Asset.__args__)
    + r"|ethereum|bitcoin)(?![a-z0-9])|以太坊?|比特币",
    re.IGNORECASE,
)


def drop_threshold(text):
    matches = list(_DROP_TERM.finditer(text))
    if len(matches) == 1:
        value = float(matches[0][1] or matches[0][2])
        if 0 < value < 100:
            return value
    return None


def dollar_amount(text):
    amounts = _BUDGET.findall(text)
    return "".join(amounts[0]) if len(amounts) == 1 else None


def testnet_eligible(text):
    t = text.strip().rstrip(".。!！").strip()
    return bool(_ORDERS.fullmatch(t) or _ETH_VIEW.fullmatch(t)) and (
        "%" not in t or drop_threshold(t) is not None
    )


def _check_clause(text, *, drop=False, friday=False, limit=False, conditional=True):
    """Reject leftover constraints instead of silently simplifying an order."""
    if drop:
        text = _DROP_TERM.sub(" ", text, count=1)
    if friday:
        text = re.sub(r"\bfriday\b|周五", " ", text)
    if limit:
        text = re.sub(r"(below|above|低于|高于)\s*\$?\d+(?:\.\d+)?", " ", text, count=1)
    text = _BUDGET.sub(" ", text, count=1)
    if re.search(r"[\d$%<>≤≥]|\busd\b|美元", text):
        raise ValueError("Specify one USD budget and only supported entry conditions")
    # A second instrument, an unsupported condition or a negation cannot be
    # discarded just because one part of a compound instruction was parsed.
    if not conditional and _ETH_VIEW.fullmatch(text.strip(" .。")):
        return
    # Only a narrow, non-conditional rationale may follow an immediate order.
    if not conditional:
        text = re.sub(
            r"\bbecause (?:biotech|technology|ai|the market) (?:will|may) (?:boom|grow|rise|fall)[.!]?$",
            "",
            text,
        )
    rest = _SYMBOL.sub(" ", text)
    rest = re.sub(
        r"\b(?:please|i|want|to|buy|sell|short|of|for|it|now|today|if|when|is|its|price|and|on|only|the|a|with|worth)\b"
        r"|我想|就|买入?|卖出?|做多|做空|现在|今天|今日|如果|当|时|则|且|价格|的|在|立即",
        " ",
        rest,
    )
    if re.search(r"[^\s,.!。、]", rest):
        raise ValueError("Specify one asset and supported entry conditions only")


def check_order(text, entry):
    # These are timing synonyms for a proposed immediate entry only. Keep the
    # original text intact for Testnet eligibility and origin verification.
    if entry.op == "now":
        text, immediate = re.subn(
            r"\b(?:right\s+(?:away|now)|immediately)\b|马上|立刻|立即", " ", text
        )
        if immediate and len(_SYMBOL.findall(text)) > 1:
            raise ValueError("Specify one asset for an immediate order")
    terms = entry.children if entry.op == "all" else [entry]
    ops = {term.op for term in terms}
    _check_clause(
        text,
        drop="drop" in ops,
        friday="friday" in ops,
        limit=bool(ops & {"below", "above"}),
        conditional=entry.op != "now" and not _ETH_VIEW.fullmatch(text.strip(" .。")),
    )


def crowd_opinion(text):
    """A contrarian view supplies context, never a side or an entry signal."""
    return bool(
        re.fullmatch(
            r"(?:每?当)?(?:大家|所有人|别人|人们)(?:都)?(?:在)?(?:抢着|争着|争相|急着|纷纷)?上车"
            r"(?:的时候|时)?,?(?:我)?(?:想|宁愿|更愿意|打算)?(?:先)?下车"
            r"(?:等一等|等等|等一下|等一会儿?)?[。.!]?",
            re.sub(r"\s+", "", text),
        )
    )


def check_origin(text, answers, drop):
    t = normalize("NFKC", text).strip().lower().rstrip(".。!！").strip()
    if set(answers) - {"mode", "side", "symbol", "amount", "entry", "basis", "exit"}:
        raise ValueError(
            "Review additional conditions in Simulation before creating a precise Testnet order"
        )
    if answers.get("exit") not in (
        None,
        "After 5 minutes",
        "At a 3% stop or time limit",
    ):
        raise ValueError("Choose an explicit five-minute Testnet exit")
    if answers.get("side", "").casefold() not in (
        "",
        "buy",
        "sell",
        "wait for a pullback",
        "买入",
        "卖出",
        "买",
        "卖",
    ):
        raise ValueError("Select a precise side")
    if "entry" in answers and "pullback" not in answers.get("side", "").lower():
        raise ValueError("Use the pullback clarification for a percentage entry")
    if _ORDERS.fullmatch(t):
        if "%" in t and not drop:
            raise ValueError("Missing drop threshold")
        return
    if _ETH_VIEW.fullmatch(t) and answers.get("side"):
        return
    raise ValueError(
        "Testnet needs an explicit ETH order or percentage drop. Review other conditions in Simulation."
    )


def indicators(text, drop):
    """Translate supported comparisons without silently replacing thresholds."""
    if re.search(r"\bor\b|或者|或是|\bnot\b|[<>]=|>=|<=", text):
        raise ValueError("Use a structured any/not rule to specify this combination")
    terms = []
    if drop:
        terms.append(Condition(op="drop", value=drop))
    if "rsi" in text:
        m = re.search(
            r"rsi(?:\s*\((\d+)\))?\s*(?:is\s*)?(cross(?:es)?(?: back)? (?:above|over)|上穿|above|高于|>|below|低于|<)\s*(\d+(?:\.\d+)?)",
            text,
        )
        if not m or text.count("rsi") != 1:
            raise ValueError("Specify an RSI threshold, such as RSI below 30")
        relation = m[2]
        op = (
            "rsi_recovery"
            if relation.startswith("cross") or relation == "上穿"
            else "rsi_above"
            if relation in ("above", "高于", ">")
            else "rsi_below"
        )
        terms.append(Condition(op=op, period=int(m[1] or 14), value=float(m[3])))
        text = text[: m.start()] + " " + text[m.end() :]
    if re.search(
        r"(?:price|eth|btc|价格)\s*(?:is\s*)?(?:above|below|低于|高于)\s*[$]?[0-9]+(?![.0-9])(?!(?:\s*)(?:sma|period|day|日|均线|moving average))",
        text,
    ):
        raise ValueError(
            "Use a structured condition for price bounds combined with indicators"
        )
    if re.search("average|sma|均线", text):
        m = re.search(
            r"(?:above|高于|>)\s*(?:its\s*)?(?:sma\s*(\d+)|(\d+)\s*(?:(?:period|day|日|周期)\s*)?(?:sma|moving average|均线))",
            text,
        )
        if not m:
            raise ValueError("Specify the moving average period")
        if re.search(
            r"(?:below|低于|下穿)\s*(?:its\s*)?(?:sma|\d+\s*(?:日|期|周期|period|day)?\s*(?:sma|moving average|均线))",
            text,
        ):
            raise ValueError(
                "Use a structured rule for a moving average downside signal"
            )
        terms.append(Condition(op="above_sma", period=int(m[1] or m[2])))
        text = text[: m.start()] + " " + text[m.end() :]
    if re.search("volume|成交量", text):
        m = re.search(
            r"(?:volume|成交量)\s*(?:is\s*)?(?:above|高于|超过|>)?\s*"
            r"(?:(\d+(?:\.\d+)?)\s*(?:x|×|times|倍)|doubles?|翻倍|两倍)",
            text,
        )
        if not m:
            raise ValueError("Specify a volume multiple")
        terms.append(Condition(op="volume", period=20, value=float(m[1] or 2)))
        text = text[: m.start()] + " " + text[m.end() :]
    if re.search(r"friday|周五", text):
        terms.append(Condition(op="friday"))
    if not terms:
        raise ValueError("Specify an entry condition")
    _check_clause(text, drop=bool(drop), friday=any(t.op == "friday" for t in terms))
    return Condition(op="all", children=terms)


_SIMULATION = re.compile(
    r"(?:只(?:做|用|允许|进行|要)?|仅(?:做|用|限|允许|进行)?|使用)?模拟(?:交易|盘)?(?:即可)?"
    r"|\b(?:only )?(?:paper[ -]trad(?:e|ing)|simulation|simulate)(?: only)?\b",
    re.I,
)


def simulation_only(text):
    match = _SIMULATION.search(text)
    if not match:
        return False
    prefix = text[: match.start()].rstrip()
    return not re.search(r"(?:不要|不想|不做|不|别|\bnot|\bno|\bdon't)$", prefix, re.I)


def normalize_phrasing(text):
    text = re.sub(r"(\d)\s*percent\b(?!\s+points?)", r"\1%", text)
    text = re.sub(r"((?:下?跌|回落|回调)了?\s*\d+(?:\.\d+)?)\s*个点", r"\1%", text)

    def chinese_percent(match):
        raw = match[1]
        if raw.isdecimal():
            return raw + "%"
        digits = "零一二三四五六七八九"
        if raw in digits and len(raw) == 1:
            return str(digits.index(raw)) + "%"
        if raw == "两":
            return "2%"
        if re.fullmatch("[一二三四五六七八九]?十[一二三四五六七八九]?", raw):
            tens, units = raw.split("十")
            return (
                str(
                    (digits.index(tens) if tens else 1) * 10
                    + (digits.index(units) if units else 0)
                )
                + "%"
            )
        return match[0]

    text = re.sub(
        r"百分之\s*(\d+|[零一二两三四五六七八九十百]+)(?![\d.点零一二两三四五六七八九十百])",
        chinese_percent,
        text,
    )
    if simulation_only(text):
        # A ban on real orders can accompany an explicit paper-trade request.
        # A ban on buying/selling itself still forces watch mode.
        text = re.sub(
            r"不要(?:真的|实际|真实|实盘)下单|(?:do not|don['’]t) place (?:a )?(?:live|real) orders?\b",
            "",
            text,
        )
    return text


def without_mode(text):
    if simulation_only(text):
        return _SIMULATION.sub(" ", text).strip(" .,。")
    return text
