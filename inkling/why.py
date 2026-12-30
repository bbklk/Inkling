"""Explain one authorized revision from stored evidence without fetching quotes."""

import re
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from pydantic import BaseModel, ValidationError
from sqlalchemy import select

from .db import get
from .history import CRYPTO, DAY, sampling_note
from .rules import Plan
from .schema1 import events, tables

_UNRESOLVED_ORDER = {
    "ORDER_SUBMITTED": "An order was recorded locally. Exchange receipt and any fills still need verification.",
    "RECONCILING": "Reconciliation is pending. The exchange may have filled all or part of the order.",
}


class WhyHistory(BaseModel):
    start: int
    end: int
    source: str
    trigger_days: int
    fill_count: int
    entry_count: int
    exit_count: int
    round_trip_count: int
    note: str


class WhyEvidence(BaseModel):
    question_kind: Literal["recommendation", "pending", "execution", "history"]
    version: int
    mode: str
    symbol: str
    recommendation: str
    rule: str
    execution: str
    historical: WhyHistory | None
    event_cursor: int | None
    fill_count: int
    last_check_time: int | None


def _question(text):
    q = (text or "").casefold()
    if re.search(
        r"还没|没[有能]?买|未成交|为什么没|尚未|没卖|未触发|没触发|hasn['’]t|didn['’]t|\b(?:no|not|yet|pending|waiting)\b",
        q,
    ):
        return "pending"
    if re.search(r"\balert(?:ed|s)?\b|提醒", q) and not re.search(
        r"建议|推荐|recommend|suggest|replay|backtest|回测", q
    ):
        return "execution"
    if re.search(
        r"建议|推荐|选[择了]|依据|理由|recommend|suggest|propos|rationale|choose|chose|why this",
        q,
    ):
        return "recommendation"
    if re.search(r"回测|历史|触发日|backtest|replay|historical|trigger days", q):
        return "history"
    return "execution"


def _usd(value, places=2):
    amount = Decimal(str(value)).quantize(
        Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP
    )
    return f"${amount:,.{places}f}"


def _condition(c, base):
    if c.op in ("all", "any"):
        join = " and " if c.op == "all" else " or "
        return "(" + join.join(_condition(x, base) for x in c.children) + ")"
    if c.op == "not":
        return "not (" + _condition(c.children[0], base) + ")"
    v, n = f"{c.value:g}", c.period
    return {
        "now": "the next eligible check",
        "drop": f"price falls at least {v}% from {base}",
        "below": f"price is at or below {_usd(c.value)}",
        "above": f"price is at or above {_usd(c.value)}",
        "rsi_below": f"RSI({n}) is below {v}",
        "rsi_above": f"RSI({n}) is above {v}",
        "rsi_recovery": f"RSI({n}) crosses up to or above {v}",
        "bounce": f"price is at least {v}% above the {n}-bar low",
        "above_sma": f"price exceeds the {n}-bar moving average",
        "volume": f"volume exceeds {v} times the prior {n}-bar average",
        "breakout": f"price exceeds the prior {n}-bar high",
        "friday": "the bar falls on Friday UTC",
    }[c.op]


def _basis(p):
    if p.basis == "instruction":
        return "the instruction quote"
    return "the UTC open" if p.symbol in CRYPTO else "the session open"


def _rule(p):
    condition = _condition(p.entry, _basis(p))
    if p.mode == "Watch":
        return f"Alert only for {p.symbol}. Condition is {condition}."
    rule = f"{p.side.capitalize()} ${p.amount} of {p.symbol}. Entry condition is {condition}."
    if p.installments > 1:
        rule += (
            f" Split across {p.installments} installments every {p.interval_days} days."
        )
    rule += f" Holding limit is {p.exit_minutes} minutes from the first fill."
    if p.stop_pct:
        rule += f" Stop loss at {p.stop_pct:g}%."
    if p.take_pct:
        rule += f" Take profit at {p.take_pct:g}%."
    return rule


def _review(db, user, s, p):
    sid, v = s["strategy_id"], s["version"]
    key = f"{sid}:{v}"
    snap = get(db, "strategy_versions", user, key, None)
    if (
        not snap
        or any(snap.get(k) != s[k] for k in ("strategy_id", "version", "plan"))
        or snap.get("user_id") != user
    ):
        return (
            "The original recommendation could not be verified for this version.",
            None,
            None,
        )
    rationale = (
        snap.get("assumptions") or ["No recommendation rationale was stored."]
    )[0]
    if snap.get("source_demo"):
        rationale = "This rule was copied from a demo. Its example activity is excluded from this strategy's records."
    elif v > 1:
        rationale = f"Original proposal rationale before edits. {rationale}"
    run = get(db, "backtest_runs", user, key + ":30", None)
    confirmation = s.get("confirmation") or {}
    receipt = confirmation.get("replay") or {}
    if (
        not run
        or run.get("reviewed_plan") != snap["plan"]
        or run.get("strategy_id") != sid
        or run.get("version") != v
        or run.get("symbol") != p.symbol
        or run.get("days") != 30
        or run.get("replay_version") != 2
        or not run.get("data_version")
        or not run.get("request_id")
        or (
            confirmation
            and any(
                receipt.get(k) != run.get(k)
                for k in (
                    "request_id",
                    "data_version",
                    "start",
                    "end",
                    "replay_version",
                )
            )
        )
    ):
        return rationale, None, None
    try:
        history = WhyHistory.model_validate(run | {"note": ""})
    except ValidationError:
        return rationale, None, None
    if (
        history.end - history.start != 30 * DAY
        or history.fill_count != history.entry_count + history.exit_count
        or history.fill_count != len(run.get("trades") or [])
        or history.trigger_days != len(run.get("daily_first_hits") or [])
        or history.trigger_days != len(set(run.get("trigger_dates") or []))
    ):
        return rationale, None, None
    history.note = (
        f"Across 30 historical days the rule matched on {history.trigger_days} distinct UTC days. "
        f"One hypothetical run produced {history.fill_count} simulated fills. "
        + sampling_note(p.symbol)
    )
    if run.get("replay_entry_policy") == "daily_until_first_entry":
        history.note += " The replay checks each UTC day until the first eligible entry. The live deadline does not renew."
        if run.get("no_entry_reason"):
            history.note += " " + run["no_entry_reason"]
    elif (
        p.expires_at is not None
        and p.mode != "Watch"
        and not run.get("replay_entry_policy")
    ):
        history.note += " This saved replay used only the first UTC day for entry."
    return rationale, history, run


def _when(row):
    if not isinstance(row.get("time"), int):
        return ""
    return datetime.fromtimestamp(row["time"], UTC).strftime(
        " at %H:%M:%S UTC on %Y-%m-%d"
    )


def _last_sample(p, check):
    if not check:
        return f"I'm still waiting for the first price check for {p.symbol}. No sampled price is recorded yet."
    px = Decimal(check["price"])
    message = f"When I last checked{_when(check)}, {p.symbol} was {_usd(px)}"
    if p.entry.op in ("drop", "below", "above"):
        target = Decimal(str(p.entry.value))
        basis = ""
        if p.entry.op == "drop":
            if not check.get("reference"):
                return message + ". The reference price is missing."
            base = Decimal(check["reference"])
            target = base * (1 - target / 100)
            basis = f" for a {p.entry.value:g}% drop from {_basis(p)} of {_usd(base)}"
        above = p.entry.op == "above"
        met = px >= target if above else px <= target
        direction = "at or above" if above else "at or below"
        if met:
            message += f", which met your threshold{basis}. Your rule requires a price {direction} {_usd(target)}."
        else:
            message += f", so it missed your {_usd(target)} threshold{basis}. Your rule requires a price {direction} that level."
        if p.entry.op == "drop":
            message += " " + sampling_note(p.symbol)
        return message
    if p.entry.op == "now":
        return message + "."
    return message + ", but the price alone cannot verify your full rule."


def _fill_cause(p, receipt):
    reason = (receipt or {}).get("reason")
    if reason == p.entry.op:
        if reason == "drop":
            return (
                f" because {p.symbol} fell at least {p.entry.value:g}% from {_basis(p)}"
            )
        if reason == "now":
            return " because your rule called for an immediate entry"
        return " because your entry condition was met"
    return {
        "Requested close": " because a close was requested",
        "Holding limit": " because your holding limit was reached",
        "Stop loss": " because your stop loss triggered",
        "Take profit": " because your take-profit target was reached",
        "Scheduled entry": " because the next scheduled installment was due",
    }.get(reason, "")


def _execution(s, p, trail, fills, question):
    q = (question or "").casefold()
    buy = bool(re.search(r"\b(?:buy|bought|buying)\b|买", q))
    sell = bool(re.search(r"\b(?:sell|sold|selling)\b|卖", q))
    side = ("buy" if buy else "sell") if buy != sell else None
    last = next((f for f in reversed(fills) if not side or f["side"] == side), None)
    if last:
        receipt = next(
            (
                e
                for e in reversed(trail)
                if e["type"] in ("FILLED", "PARTIALLY_FILLED")
                and e.get("cloid")
                and e["cloid"] == last.get("cloid")
                and e.get("side", last["side"]) == last["side"]
            ),
            None,
        )
        actor = "The simulation" if p.mode == "Simulation" else "Your testnet order"
        verb = "bought" if last["side"] == "buy" else "sold"
        text = (
            f"{actor} {verb} {last['quantity']} {p.symbol} at {_usd(last['price'])}"
            f"{_when(last)}{_fill_cause(p, receipt)}. "
            f"The fee for this {p.mode} {last['side']} fill was {_usd(last['fee'], 4)}."
        )
        if receipt and receipt.get("reason"):
            if receipt["reason"] == p.entry.op:
                text += " " + _rule(p)
            elif receipt["reason"] == "Requested close" or not _fill_cause(p, receipt):
                text += f" Recorded reason was {receipt['reason']}."
            # Simulation records the trigger immediately before booking. Testnet
            # records it immediately before submission of the matching order.
            match = (
                receipt
                if p.mode == "Simulation"
                else next(
                    (
                        e
                        for e in reversed(trail)
                        if e["type"] == "ORDER_SUBMITTED"
                        and e.get("cloid") == last["cloid"]
                        and e["cursor"] < receipt["cursor"]
                    ),
                    None,
                )
            )
            if match:
                trigger = next(
                    (e for e in reversed(trail) if e["cursor"] < match["cursor"]), None
                )
                if (
                    trigger
                    and trigger["type"] == "TRIGGERED"
                    and trigger.get("reason") == receipt["reason"]
                    and trigger.get("cloid", last["cloid"]) == last["cloid"]
                    and trigger.get("price")
                ):
                    text += f" The sampled trigger price was {_usd(trigger['price'])}."
        else:
            text += " No matching execution reason was recorded."
        if receipt and receipt["type"] == "PARTIALLY_FILLED":
            text += " The order was partially filled."
        if s["status"] in _UNRESOLVED_ORDER:
            text += " " + _UNRESOLVED_ORDER[s["status"]]
        return text, receipt
    state = s["status"]
    event = next((e for e in reversed(trail) if e["type"] == state), None)
    if state in _UNRESOLVED_ORDER:
        return _UNRESOLVED_ORDER[state], event
    prefix = f"No {side + ' ' if side else ''}fill is recorded for this version."
    if p.mode == "Watch":
        prefix = "This rule only watches prices and cannot submit orders."
        if state == "CLOSED" and event and event.get("action") == "alert":
            price = f" at {_usd(event['price'])}" if event.get("price") else ""
            return (
                f"Your alert fired{_when(event)} because {p.symbol} met your condition{price}. {prefix}",
                event,
            )
    if state == "ACTIVE":
        return f"{_last_sample(p, s.get('last_check'))} {prefix} {_rule(p)}", event
    message = {
        "READY": "Review and replay this version before confirming it.",
        "AWAITING_CONFIRMATION": "This version still needs confirmation.",
        "PAUSED": "Monitoring is paused.",
        "CANCELLED": "This version was cancelled.",
        "EXPIRED": "The entry deadline passed.",
        "REJECTED": "The order was rejected.",
        "TRIGGERED": "The rule triggered. This alone does not verify a fill.",
        "CLOSING": "A close is pending.",
        "MONITORING": "The open position is being monitored. " + _rule(p),
    }.get(state, "No further execution reason was verified.")
    if event and state in ("REJECTED", "EXPIRED") and event.get("reason"):
        message += f" Recorded reason was {event['reason']}."
    return f"{message} {prefix}", event


def explain_version(db, user, s, question):
    """Caller has already checked ownership and the requested head version."""
    p = Plan(**s["plan"])
    sid, version = s["strategy_id"], s["version"]

    def scoped(table):
        c = table.c
        return (
            c.user_id == user,
            c.body["strategy_id"].as_string() == sid,
            c.body["version"].as_integer() == version,
        )

    def compatible(row):
        return (
            row.get("mode", p.mode) == p.mode
            and row.get("symbol", p.symbol) == p.symbol
        )

    trail = [
        dict(time=r.time, cursor=r.cursor, **r.body)
        for r in db.execute(
            select(events).where(*scoped(events)).order_by(events.c.cursor)
        )
        if compatible(r.body)
    ]
    t = tables["fills"]
    fills = [
        f
        for f in db.scalars(
            select(t.c.body).where(*scoped(t)).order_by(t.c.time, t.c.id)
        )
        if compatible(f) and p.mode != "Watch"
    ]
    # A simulation can enter and exit in the same second.
    sequence = {
        e["cloid"]: e["cursor"]
        for e in trail
        if e.get("cloid") and e["type"] in ("FILLED", "PARTIALLY_FILLED")
    }
    fills.sort(key=lambda f: (f["time"], sequence.get(f.get("cloid"), 0)))
    kind = _question(question)
    rationale, history, run = _review(db, user, s, p)
    execution, event = _execution(s, p, trail, fills, question)
    rule = _rule(p)
    reason = execution
    if kind == "recommendation":
        reason = f"{rationale} {rule}"
    elif kind == "history":
        reason = (
            history.note
            if history
            else "No verified 30-day replay is available for this version."
        )
    evidence = WhyEvidence(
        question_kind=kind,
        version=version,
        mode=p.mode,
        symbol=p.symbol,
        recommendation=rationale,
        rule=rule,
        execution=execution,
        historical=history,
        event_cursor=event["cursor"] if event else None,
        fill_count=len(fills),
        last_check_time=(s.get("last_check") or {}).get("time"),
    )
    summary = reason
    if kind in ("recommendation", "history"):
        summary += " " + execution
    summary += f" Version {version} in {p.mode} has {len(fills)} recorded {'fill' if len(fills) == 1 else 'fills'}."
    return {
        "status": s["status"],
        "reason": reason,
        "entry": s["plan"]["entry"],
        "last_check": s.get("last_check"),
        "events": trail,
        "fills": fills,
        "evidence": evidence.model_dump(),
        "summary": summary,
    }, run
