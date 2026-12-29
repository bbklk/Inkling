"""Only a fully recognized order grammar can originate a testnet proposal."""

import re
from unicodedata import normalize

from .rules import Condition

_DOLLARS = r"(?:\$\s*\d+(?:\.\d+)?|usd\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:usd|美元|刀))"
_ETH = r"(?:eth|ethereum|以太坊|以太)"
_ACTION = rf"(?:(?:buy|sell|买入?|卖出?)\s*(?:(?:{_DOLLARS})\s*(?:of|的)?\s*(?:{_ETH}|it)?|{_ETH}(?:\s*(?:for\s*)?{_DOLLARS})?))"
_DROP = rf"(?:if|when|如果|当)?\s*(?:{_ETH}|it)?\s*(?:drops?|falls?|跌|下跌|回落)\s*\d+(?:\.\d+)?%\s*(?:today|今天|今日|时)?"
_ORDERS = re.compile(
    rf"(?:please\s+)?(?:today |今天|今日)?(?:{_ACTION}(?:\s*(?:now|立即|现在|today))?|{_DROP}[\s,]*{_ACTION}|{_ACTION}[\s,]*{_DROP})"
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
    if re.fullmatch(
        rf"{_ETH}\s*(?:(?:is |looks |is getting )?(?:too )?expensive|太贵了?)?", t
    ) and answers.get("side"):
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
    if re.search(
        r"(?:price|eth|btc|价格)\s*(?:is\s*)?(?:above|below|低于|高于)\s*[$]?[0-9]+(?![.0-9])(?!(?:\s*)(?:sma|period|day|日|均线|moving average))",
        text,
    ):
        raise ValueError(
            "Use a structured condition for price bounds combined with indicators"
        )
    if re.search("average|sma|均线", text):
        m = re.search(
            r"(?:sma\s*(\d+)|(\d+)\s*(?:(?:period|day|日|周期)\s*)?(?:sma|moving average|均线))",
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
    if re.search("volume|成交量", text):
        m = re.search(r"(\d+(?:\.\d+)?)\s*(?:x|×|times|倍)", text)
        if not m and not re.search("double|翻倍|两倍", text):
            raise ValueError("Specify a volume multiple")
        terms.append(Condition(op="volume", period=20, value=float(m[1]) if m else 2))
    if re.search(r"friday|周五", text):
        terms.append(Condition(op="friday"))
    if not terms:
        raise ValueError("Specify an entry condition")
    return Condition(op="all", children=terms)
