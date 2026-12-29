"""Serial consumer. Commit the client ID before transmission. Never resubmit unknown orders."""

import logging
import os
import time
from decimal import ROUND_DOWN
from decimal import Decimal as D
from functools import lru_cache

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from . import venue
from .db import engine, get, put, record, uid
from .history import CRYPTO, DAY, MarketDataProvider
from .market import candles, info, now
from .rules import Plan, matches
from .schema1 import tables


@lru_cache(maxsize=32)
def feed(symbol, bucket):
    end = bucket * 5
    if symbol in CRYPTO:
        cutoff = end // 900 * 900
        bars = candles(symbol, cutoff - 210 * 900, cutoff)
        if not bars or bars[-1].time != cutoff - 900:
            raise ValueError("Stale quote")
        current = end // DAY * DAY
        if cutoff == current:
            raw = info(
                "candleSnapshot",
                req={
                    "coin": symbol,
                    "interval": "15m",
                    "startTime": current * 1000,
                    "endTime": end * 1000,
                },
            )
            if not raw or raw[0]["t"] != current * 1000:
                raise ValueError("Missing UTC open")
            opening = raw[0]["o"]
        else:
            opening = next(b.open for b in bars if b.time == current)
        return D(info("allMids")[symbol]), bars, D(str(opening)), end
    bars, _ = MarketDataProvider.history(symbol, 30, end // DAY * DAY)
    last = bars[-1]
    if last.time < end - 5 * DAY:
        raise ValueError("Stale daily data")
    return D(str(last.close)), bars, D(str(last.open)), last.time


def transition(db, s, state, **details):
    s["status"] = state
    record(
        db,
        s["user_id"],
        state,
        strategy_id=s["strategy_id"],
        version=s["version"],
        mode=s["plan"]["mode"],
        symbol=s["plan"]["symbol"],
        side=details.pop("side", s["plan"]["side"]),
        **details,
    )


def _position_matches(position, s, plan):
    return (
        position["version"] == s["version"]
        and position["mode"] == plan.mode
        and position.get("strategy_id", s["strategy_id"]) == s["strategy_id"]
        and position.get("symbol", plan.symbol) == plan.symbol
        and position.get("side", plan.side) == plan.side
        and D(position["quantity"]) > 0
        and D(position["price"]) > 0
    )


def _check_wallet(db, s, *, opening=False):
    # Keep the account binding private. It must outlive the signer process
    # and must not appear in public strategy, order or position responses.
    account = venue.account_reference()
    if not account:
        return  # The signer itself refuses missing account configuration.
    key = f"wallet:{s['strategy_id']}:{s['version']}"
    binding = get(db, "agent_messages", s["user_id"], key, None)
    if binding is not None and binding["account"] != account:
        raise ValueError("Testnet account changed")
    if opening and binding is None:
        put(db, "agent_messages", s["user_id"], key, {"account": account}, create=True)


def book(db, s, order, fills, outcome):
    user = s["user_id"]
    sid = s["strategy_id"]
    plan = Plan(**s["plan"])
    position = get(db, "positions", user, sid, None)
    if position and position["open"] and not _position_matches(position, s, plan):
        raise ValueError("Position mismatch")
    new_fills = 0
    new_size = new_value = new_fees = D(0)
    account = get(
        db,
        "portfolios",
        user,
        plan.mode,
        dict(mode=plan.mode, cash="0", realized="0", fees="0"),
        lock=True,
    )
    for f in sorted(fills, key=lambda row: row["time"]):
        key = order["cloid"] + ":" + f["trade_id"]
        if get(db, "fills", user, key, None):
            continue
        new_fills += 1
        fill = dict(
            **f,
            strategy_id=sid,
            version=s["version"],
            symbol=plan.symbol,
            mode=plan.mode,
            side=order["side"],
            cloid=order["cloid"],
        )
        put(db, "fills", user, key, fill, create=True)
        size = D(f["quantity"])
        px = D(f["price"])
        fee = D(f["fee"])
        if not all(v.is_finite() for v in (size, px, fee)) or size <= 0 or px <= 0:
            raise ValueError("Invalid execution amounts")
        new_size += size
        new_value += px * size
        new_fees += fee
        if position is None or not position["open"]:
            if order["reduce_only"]:
                raise ValueError("No matching position to close")
            position = dict(
                open=True,
                strategy_id=sid,
                version=s["version"],
                mode=plan.mode,
                side=plan.side,
                symbol=plan.symbol,
                quantity="0",
                price="0",
                opened_at=f["time"],
            )
        existing = D(position["quantity"])
        entry = D(position["price"])
        if order["reduce_only"]:
            if size > existing:
                raise ValueError("Excess close")
            pnl = (px - entry) * size * (1 if plan.side == "buy" else -1)
            account["realized"] = str(D(account["realized"]) + pnl)
            position.update(quantity=str(existing - size), open=existing > size)
        else:
            position.update(
                price=str((entry * existing + px * size) / (existing + size)),
                quantity=str(existing + size),
            )
        account["fees"] = str(D(account["fees"]) + fee)
        account["cash"] = str(
            D(account["cash"])
            + px * size * (1 if order["side"] == "sell" else -1)
            - fee
        )
        put(
            db,
            "balance_ledger",
            user,
            key,
            dict(**account, time=f["time"], strategy_id=sid),
            create=True,
        )
    if not new_fills:
        return
    if not position["open"]:
        s.pop("position_mismatch", None)
    put(db, "positions", user, sid, position)
    put(db, "portfolios", user, plan.mode, account)
    transition(
        db,
        s,
        outcome,
        cloid=order["cloid"],
        reason=order["reason"],
        side=order["side"],
        quantity=str(new_size),
        price=str(new_value / new_size),
        fee=str(new_fees),
        fill_count=new_fills,
        reduce_only=order["reduce_only"],
    )
    if not order["reduce_only"]:
        s["entries"] = s.get("entries", 0) + 1
    if position["open"] and order["reduce_only"]:
        transition(db, s, "CLOSING", reason="Residual quantity after partial close")
    else:
        transition(db, s, "MONITORING" if position["open"] else "CLOSED")
    order.update(status=outcome)
    put(db, "orders", user, order["cloid"], order)


def _open_positions():
    t = tables["positions"].c
    return select(t.user_id, t.key, t.body).where(
        t.body["mode"].as_string() == "Testnet",
        t.body["open"].as_boolean().is_(True),
    )


def audit_positions(wallet_positions):
    """Compare settled positions using the existing readiness snapshot.

    Never assign an external position to a user. Emit only state changes,
    with no wallet quantities or other account information in user events.
    """
    actual = [D(pos["szi"]) for pos in wallet_positions if pos["coin"] == "ETH"]
    with Session(engine) as db, db.begin():
        tracked = db.execute(_open_positions()).all()
        for user, sid, pos in tracked:
            s = get(db, "strategies", user, sid, None, lock=True)
            if not s or s["status"] not in ("MONITORING", "CLOSING"):
                continue
            expected = D(pos["quantity"]) * (1 if pos["side"] == "buy" else -1)
            mismatch = len(tracked) != 1 or actual != [expected]
            try:
                _check_wallet(db, s)
            except ValueError:
                mismatch = True
            if mismatch == s.get("position_mismatch", False):
                continue
            s["position_mismatch"] = mismatch
            put(db, "strategies", user, sid, s)
            record(
                db,
                user,
                "POSITION_MISMATCH" if mismatch else "POSITION_RECONCILED",
                strategy_id=sid,
                version=s["version"],
                mode="Testnet",
            )


def capacity(db, amount):
    # The wallet is shared. A stranded position or an uncertain submission
    # blocks entries even if the strategy row itself is no longer active.
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(1873622)"))
    if db.scalar(_open_positions().limit(1)):
        return False
    t = tables["orders"]
    if db.scalar(
        select(t.c.id)
        .where(
            t.c.body["mode"].as_string() == "Testnet",
            t.c.body["status"].as_string().in_(("ORDER_SUBMITTED", "RECONCILING")),
        )
        .limit(1)
    ):
        return False
    recent = db.scalars(select(t.c.body).where(t.c.time >= now() // DAY * DAY))
    opens = [
        o
        for o in recent
        if o["mode"] == "Testnet"
        and not o["reduce_only"]
        and o["status"] not in ("REJECTED", "PRECHECK_FAILED")
    ]
    if len(opens) >= 3:
        return False
    t = tables["strategies"]
    states = ["MONITORING", "CLOSING", "ORDER_SUBMITTED", "RECONCILING"]
    if db.scalar(
        select(t.c.id)
        .where(
            t.c.body["status"].as_string().in_(states),
            t.c.body["plan"]["mode"].as_string() == "Testnet",
        )
        .limit(1)
    ):
        return False
    return D(amount) <= 200


def process(db, s):
    user = s["user_id"]
    sid = s["strategy_id"]
    p = Plan(**s["plan"])
    if (
        s["confirmation"]["user_id"] != user
        or s["confirmation"]["strategy_id"] != sid
        or s["confirmation"]["plan"] != s["plan"]
        or s["confirmation"]["version"] != s["version"]
        or s["confirmation"].get("confirmed_version", s["version"]) != s["version"]
    ):
        raise ValueError("Version mismatch")
    if s["status"] in ("ORDER_SUBMITTED", "RECONCILING"):
        o = get(db, "orders", user, s["cloid"])
        if (
            o["strategy_id"] != sid
            or o["version"] != s["version"]
            or o["cloid"] != s["cloid"]
            or o["mode"] != p.mode
            or p.mode != "Testnet"
            or o["symbol"] != p.symbol
            or D(o["amount"]) != D(p.amount)
            or not isinstance(o["reduce_only"], bool)
            or o["side"]
            != (("sell" if p.side == "buy" else "buy") if o["reduce_only"] else p.side)
        ):
            raise ValueError("Order mismatch")
        _check_wallet(db, s)
        result, fills = venue.reconcile(o)
        if fills and result in ("FILLED", "PARTIALLY_FILLED"):
            book(db, s, o, fills, result)
        elif result == "REJECTED":
            o["status"] = result
            put(db, "orders", user, s["cloid"], o)
            if o["reduce_only"]:
                s["retry_after"] = now() + 20
            transition(
                db,
                s,
                "CLOSING" if o["reduce_only"] else result,
                reason="Venue rejected the order",
            )
        elif s["status"] != "RECONCILING":
            transition(db, s, "RECONCILING")
        return
    pos = get(db, "positions", user, sid, None)
    holding = bool(pos and pos["open"])
    if not holding and (
        s["status"] != "ACTIVE"
        or s.get("entries")
        or (pos and pos["version"] == s["version"])
    ):
        raise ValueError("Missing position for a previously triggered strategy")
    if not holding and p.expires_at and now() >= p.expires_at:
        transition(db, s, "EXPIRED")
        return
    halted = os.getenv("PAUSE_NEW") == "1" or os.getenv("EMERGENCY_CLOSE") == "1"
    if (
        not holding
        and p.mode == "Testnet"
        and p.entry.op == "now"
        and now() - s["confirmation"]["confirmed_at"] > 60
    ):
        transition(db, s, "EXPIRED", reason="Immediate order window elapsed")
        return
    if halted and not holding:
        return
    if holding and not _position_matches(pos, s, p):
        raise ValueError("Position mismatch")
    if holding and p.mode == "Testnet":
        _check_wallet(db, s)
        # Protective exits need a fresh quote, not the historical candle feed.
        px, stamp = D(info("allMids")[p.symbol]), now()
        base = D(s.get("last_check", {}).get("reference", str(px)))
    else:
        px, bars, opening, stamp = feed(p.symbol, now() // 5)
        base = D(p.reference) if p.basis == "instruction" else opening
    if not px.is_finite() or not base.is_finite() or px <= 0 or base <= 0:
        raise ValueError("Invalid price")
    s["last_check"] = dict(
        time=now(), price=str(px), market_time=stamp, reference=str(base)
    )
    if p.entry.op == "drop":
        target = base * (1 - D(str(p.entry.value)) / 100)
        s["last_check"].update(
            target=str(target), distance_pct=round(float((px / target - 1) * 100), 5)
        )
    close = False
    reason = p.entry.op
    if holding:
        sign = 1 if p.side == "buy" else -1
        move = sign * 100 * (px / D(pos["price"]) - 1)
        pos.update(
            mark=str(px),
            unrealized=str(sign * (px - D(pos["price"])) * D(pos["quantity"])),
            market_time=stamp,
        )
        put(db, "positions", user, sid, pos)
        if s["status"] == "CLOSING" or os.getenv("EMERGENCY_CLOSE") == "1":
            reason = "Requested close"
        elif now() >= pos["opened_at"] + p.exit_minutes * 60:
            reason = "Holding limit"
        elif p.stop_pct and move <= D(str(-p.stop_pct)):
            reason = "Stop loss"
        elif p.take_pct and move >= D(str(p.take_pct)):
            reason = "Take profit"
        elif (
            not halted
            and s["entries"] < p.installments
            and now() >= pos["opened_at"] + s["entries"] * p.interval_days * DAY
        ):
            reason = "Scheduled entry"
        else:
            return
        close = reason != "Scheduled entry"
    elif not matches(p.entry, bars, len(bars) - 1, float(base), float(px)):
        return
    if p.mode == "Watch":
        transition(
            db, s, "CLOSED", reason="Alert triggered", action="alert", price=str(px)
        )
        return
    if p.mode == "Testnet" and not close and not capacity(db, p.amount):
        transition(db, s, "REJECTED", reason="Shared wallet capacity")
        return
    side = ("sell" if p.side == "buy" else "buy") if close else p.side
    cloid = "0x" + uid()
    order = dict(
        strategy_id=sid,
        version=s["version"],
        mode=p.mode,
        cloid=cloid,
        side=side,
        symbol=p.symbol,
        amount=p.amount,
        quantity=pos["quantity"] if close else None,
        expiry=(
            min(p.expires_at or 2**62, s["confirmation"]["confirmed_at"] + 60)
            if p.mode == "Testnet" and not close and p.entry.op == "now"
            else p.expires_at
        ),
        reduce_only=close,
        status="ORDER_SUBMITTED",
        time=now(),
        reason=reason,
    )
    if p.mode == "Simulation":
        price = px * (D("1.0005") if side == "buy" else D("0.9995"))
        unit = {"ETH": "0.0001", "BTC": "0.00001"}.get(p.symbol, "0.000001")
        size = (
            D(pos["quantity"])
            if close
            else (D(p.amount) / p.installments / price).quantize(
                D(unit), rounding=ROUND_DOWN
            )
        )
        fee = price * size * D("0.00045" if p.symbol in CRYPTO else "0.0001")
        if not close:
            account = get(db, "portfolios", user, p.mode, lock=True)
            t = tables["positions"]
            reserved = sum(
                D(r["quantity"]) * D(r["price"])
                for r in db.scalars(select(t.c.body).where(t.c.user_id == user))
                if r["open"] and r["mode"] == p.mode
            )
            if not size or reserved + price * size + fee > 10000 + D(
                account["realized"]
            ) - D(account["fees"]):
                if holding:
                    if not s.get("installment_deferred"):
                        s["installment_deferred"] = True
                        transition(
                            db,
                            s,
                            "MONITORING",
                            reason="Installment deferred by simulation budget",
                        )
                else:
                    transition(db, s, "REJECTED", reason="Simulation budget")
                return
        s.pop("installment_deferred", None)
        transition(db, s, "TRIGGERED", reason=reason, price=str(px))
        book(
            db,
            s,
            order,
            [
                dict(
                    oid="sim-" + uid(),
                    trade_id=uid(),
                    time=now(),
                    price=str(price),
                    quantity=str(size),
                    fee=str(fee),
                )
            ],
            "FILLED",
        )
        return
    if not close:
        _check_wallet(db, s, opening=True)
        if p.entry.op == "drop":
            order["drop_target"] = s["last_check"]["target"]
    transition(db, s, "TRIGGERED", reason=reason, price=str(px))
    s["cloid"] = cloid
    put(db, "orders", user, cloid, order, create=True)
    transition(db, s, "ORDER_SUBMITTED", cloid=cloid, side=side, reduce_only=close)
    return order


def tick():
    t = tables["strategies"]
    with Session(engine) as db:
        jobs = db.execute(
            select(t.c.user_id, t.c.key).where(
                t.c.body["status"]
                .as_string()
                .in_(
                    [
                        "ACTIVE",
                        "CLOSING",
                        "MONITORING",
                        "ORDER_SUBMITTED",
                        "RECONCILING",
                    ]
                )
            )
        ).all()
    for user, sid in jobs:
        try:
            with Session(engine) as db, db.begin():
                s = get(db, "strategies", user, sid, lock=True)
                if s["status"] not in (
                    "ACTIVE",
                    "CLOSING",
                    "MONITORING",
                    "ORDER_SUBMITTED",
                    "RECONCILING",
                ):
                    continue
                if s["user_id"] != user or s["strategy_id"] != sid:
                    raise ValueError("Strategy owner mismatch")
                if s.get("retry_after", 0) > now():
                    continue
                order = process(db, s)
                if order and order["reduce_only"]:
                    owners = [
                        (u, key) for u, key, _ in db.execute(_open_positions().limit(2))
                    ]
                    if owners != [(user, sid)]:
                        raise ValueError("Ambiguous position ownership")
                put(db, "strategies", user, sid, s)
            if order:
                try:
                    outcome = venue.send(order)
                except Exception as exc:
                    logging.warning("Uncertain venue response: %s", type(exc).__name__)
                    outcome = "RECONCILING"
                with Session(engine) as db, db.begin():
                    s = get(db, "strategies", user, sid, lock=True)
                    if s["cloid"] != order["cloid"] or s["version"] != order["version"]:
                        raise ValueError("Submission mismatch")
                    if s["status"] != "ORDER_SUBMITTED":
                        # A new worker may have already reconciled this CLOID.
                        continue
                    order["status"] = outcome
                    put(db, "orders", user, order["cloid"], order)
                    if outcome in ("REJECTED", "PRECHECK_FAILED"):
                        if order["reduce_only"]:
                            s["retry_after"] = now() + 20
                            transition(db, s, "CLOSING", reason=outcome)
                        else:
                            transition(db, s, "REJECTED", reason=outcome)
                    else:
                        transition(db, s, outcome)
                    put(db, "strategies", user, sid, s)
        except Exception as exc:
            logging.warning("Order cycle deferred: %s", type(exc).__name__)


def main():
    with engine.connect() as conn:
        if conn.dialect.name == "postgresql":
            if not conn.scalar(text("SELECT pg_try_advisory_lock(1873621)")):
                raise RuntimeError("Worker already running")
            conn.commit()
        refresh = 0
        while True:
            conn.execute(text("SELECT 1"))
            conn.commit()
            if now() >= refresh:
                try:
                    venue.pulse(audit_positions)
                except Exception as exc:
                    logging.warning("Readiness unavailable: %s", type(exc).__name__)
                refresh = now() + 20
            tick()
            time.sleep(4)


if __name__ == "__main__":
    main()
