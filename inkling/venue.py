"""Only the demo worker has credentials. No alternative trading host."""

import hashlib
import json
import os
from concurrent.futures import ThreadPoolExecutor
from decimal import ROUND_DOWN
from decimal import Decimal as D

import redis
from sqlalchemy import select

from .market import TESTNET, info, now
from .schema1 import tables


def readiness(code="CONFIG_PENDING", leverage=None):
    # Keep the original closed enum compatible with older desktop builds.
    if code in ("ENTRIES_PAUSED", "WALLET_OCCUPIED", "DAILY_LIMIT_REACHED"):
        return dict(
            ready=False,
            reason_code="VENUE_UNAVAILABLE",
            blocking_reason=code,
            leverage=leverage,
            checked_at=now(),
        )
    return dict(
        ready=code == "READY", reason_code=code, leverage=leverage, checked_at=now()
    )


def cache():
    return redis.Redis.from_url(
        os.environ["REDIS_URL"], socket_timeout=2, socket_connect_timeout=2
    )


def entries_paused():
    return os.getenv("PAUSE_NEW") == "1" or os.getenv("EMERGENCY_CLOSE") == "1"


def capacity_reason(db):
    """Report shared limits without disclosing other owners or their orders."""
    for name, statuses in (
        ("orders", ("ORDER_SUBMITTED", "RECONCILING")),
        ("strategies", ("MONITORING", "CLOSING", "ORDER_SUBMITTED", "RECONCILING")),
    ):
        t = tables[name].c
        plan = t.body["plan"] if name == "strategies" else t.body
        if db.scalar(
            select(t.id)
            .where(
                plan["mode"].as_string() == "Testnet",
                t.body["status"].as_string().in_(statuses),
            )
            .limit(1)
        ):
            return "WALLET_OCCUPIED"
    pos = tables["positions"].c
    if db.scalar(
        select(pos.id)
        .where(
            pos.body["mode"].as_string() == "Testnet",
            pos.body["open"].as_boolean().is_(True),
        )
        .limit(1)
    ):
        return "WALLET_OCCUPIED"
    orders = tables["orders"].c
    daily = (
        select(orders.id)
        .where(
            orders.time >= now() // 86400 * 86400,
            orders.body["mode"].as_string() == "Testnet",
            orders.body["reduce_only"].as_boolean().is_(False),
            orders.body["status"].as_string().not_in(("REJECTED", "PRECHECK_FAILED")),
        )
        .limit(3)
    )
    if len(db.scalars(daily).all()) >= 3:
        return "DAILY_LIMIT_REACHED"
    return None


def status(side, amount, db=None):
    if entries_paused():
        return readiness("ENTRIES_PAUSED")
    if not os.getenv("REDIS_URL"):
        return readiness()
    try:
        raw = cache().get("inkling:venue")
        if not raw:
            return readiness()
        data = json.loads(raw)
        check = data["check"]
        if check["ready"]:
            # Activation rechecks the database in its own transaction. A
            # submission can consume the slot after the last heartbeat.
            if db is not None and (blocked := capacity_reason(db)):
                return readiness(blocked, check["leverage"])
            limit = min(D(100), D(data[side]) / 2).quantize(
                D(".01"), rounding=ROUND_DOWN
            )
            check["max_order_amount"] = format(limit if limit >= 15 else D("0.00"), "f")
            if limit < max(D(15), D(amount)):
                check.update(ready=False, reason_code="INSUFFICIENT_MARGIN")
        return check
    except redis.RedisError:
        return readiness("VENUE_UNAVAILABLE")


def account_reference():
    """Identify a wallet across worker restarts without storing its address."""
    master = os.getenv("HL_ACCOUNT_ADDRESS", "").strip().lower()
    return hashlib.sha256(master.encode()).hexdigest() if master else None


def check_account(*, closing=False):
    if os.getenv("INKLING_SIGNER") != "demo":
        return readiness(), None, {}
    from eth_account import Account

    master = os.getenv("HL_ACCOUNT_ADDRESS", "").lower()
    agent = os.getenv("HL_API_WALLET_ADDRESS", "").lower()
    key = os.getenv("HL_API_PRIVATE_KEY")
    if not (master and agent and key):
        return readiness(), None, {}
    try:
        wallet = Account.from_key(key)
    except ValueError:
        return readiness("AUTH_INVALID"), None, {}
    if wallet.address.lower() != agent or master == agent:
        return readiness("AUTH_INVALID"), None, {}
    role = info("userRole", user=agent)
    agents = info("extraAgents", user=master)
    if (
        role.get("role") != "agent"
        or role["data"]["user"].lower() != master
        or not any(
            a["address"].lower() == agent and a["validUntil"] > now() * 1000
            for a in agents
        )
    ):
        return readiness("AUTH_INVALID"), None, {}
    unified = info("userAbstraction", user=master)
    if unified != "unifiedAccount":
        return readiness("CONFIG_PENDING"), None, {}
    meta = next(x for x in info("meta")["universe"] if x["name"] == "ETH")
    pos = info("clearinghouseState", user=master)["assetPositions"]
    orders = info("openOrders", user=master)
    details = dict(
        size=meta["szDecimals"],
        positions=[x["position"] for x in pos if D(x["position"]["szi"])],
        orders=orders,
    )
    if closing:
        # A reduce-only exit does not require available entry margin.
        return readiness(), wallet, details
    spot = info("spotClearinghouseState", user=master)
    usdc = next(b for b in spot["balances"] if b["coin"] == "USDC")
    free = min(
        D(usdc["total"]) - D(usdc["hold"]),
        D(dict(spot["tokenToAvailableAfterMaintenance"])[usdc["token"]]),
    )
    active = info("activeAssetData", user=master, coin="ETH")
    leverage = int(active["leverage"]["value"])
    details.update(
        buy=str(min(free, D(active["availableToTrade"][0]))),
        sell=str(min(free, D(active["availableToTrade"][1]))),
    )
    if leverage != 1 or active["leverage"].get("type") != "cross":
        code = "LEVERAGE_PENDING"
    elif orders or details["positions"]:
        code = "WALLET_OCCUPIED"
    elif free < 30:
        code = "INSUFFICIENT_MARGIN"
    else:
        code = "READY"
    return readiness(code, leverage), wallet, details


def pulse(audit_positions=None):
    try:
        check, _, details = check_account()
    except Exception:
        check, details = readiness("VENUE_UNAVAILABLE"), {}
    if audit_positions and "positions" in details:
        blocked = audit_positions(details["positions"])
        if blocked and check["ready"]:
            check = readiness(blocked, check["leverage"])
    if entries_paused():
        check = readiness("ENTRIES_PAUSED", check["leverage"])
    if os.getenv("REDIS_URL"):
        cache().setex(
            "inkling:venue",
            45,
            json.dumps(
                dict(
                    check=check,
                    buy=details.get("buy", "0"),
                    sell=details.get("sell", "0"),
                )
            ),
        )
    return check


def send(order):
    # Only exceptions after the handoff to the SDK leave transmission uncertain.
    try:
        prepared = _prepare(order)
    except Exception:
        return "PRECHECK_FAILED"
    if prepared is None:
        return "PRECHECK_FAILED"
    exchange, arguments = prepared
    if "sz" in arguments:
        order["quantity"] = str(arguments["sz"])
    reply = exchange.order(**arguments)
    if reply["status"] == "err":
        return "REJECTED"
    if reply["status"] == "ok" and "error" in reply["response"]["data"]["statuses"][0]:
        return "REJECTED"
    return "RECONCILING"


def _prepare(order):
    from hyperliquid.exchange import Exchange
    from hyperliquid.utils.types import Cloid

    if (
        order["mode"] != "Testnet"
        or order["symbol"] != "ETH"
        or order["side"] not in ("buy", "sell")
    ):
        return None
    closing = order["reduce_only"]
    if not isinstance(closing, bool):
        return None
    check, wallet, d = check_account(closing=True) if closing else check_account()
    if wallet is None or not d:
        return None
    buy = order["side"] == "buy"
    master = os.environ["HL_ACCOUNT_ADDRESS"]
    if closing:
        pos = next((D(x["szi"]) for x in d["positions"] if x["coin"] == "ETH"), D(0))
        qty = D(order["quantity"])
        if (pos < 0) != buy or abs(pos) != qty or d["orders"]:
            return None
    else:
        amount = D(order["amount"])
        if (
            not check["ready"]
            or not 15 <= amount <= 100
            or amount * 2 > D(d[order["side"]])
        ):
            return None
    exchange = Exchange(wallet, TESTNET, account_address=master, timeout=8)
    mid = D(info("allMids")["ETH"])
    limit = round(
        float(f"{mid * (D('1.005') if buy else D('0.995')):.5g}"), 6 - d["size"]
    )
    if not closing:
        qty = (amount / max(D(str(limit)), mid * D("1.005"))).quantize(
            D(1).scaleb(-d["size"]), rounding=ROUND_DOWN
        )
    if not closing and (
        entries_paused() or (order["expiry"] and now() >= order["expiry"])
    ):
        return None
    if not closing and "drop_target" in order and mid > D(order["drop_target"]):
        return None
    if not qty.is_finite() or not mid.is_finite() or qty <= 0 or mid <= 0 or limit <= 0:
        return None
    if not closing and order["expiry"]:
        exchange.set_expires_after(1000 * order["expiry"] - 1)
    return exchange, dict(
        name="ETH",
        is_buy=buy,
        sz=float(qty),
        limit_px=limit,
        order_type={"limit": {"tif": "Ioc"}},
        reduce_only=closing,
        cloid=Cloid.from_str(order["cloid"]),
    )


REVIEW_AFTER = 60


def _pending(order, reason):
    order["reconciliation_reason"] = reason
    return "RECONCILING", []


def _settlement(order, state, trades):
    """Require a terminal status and the complete matching set of trades."""
    raw = state["order"]
    side = {"buy": "B", "sell": "A"}.get(order.get("side"))
    if (
        raw.get("coin") != "ETH"
        or raw.get("cloid") != order["cloid"]
        or (side and raw.get("side") != side)
        or ("reduceOnly" in raw and raw["reduceOnly"] != order.get("reduce_only"))
        or raw.get("oid") is None
    ):
        return _pending(order, "ORDER_IDENTITY_MISMATCH")
    if state["status"] not in (
        "filled",
        "rejected",
        "canceled",
        "iocCancel",
        "marginCanceled",
    ):
        return _pending(
            order, "ORDER_OPEN" if state["status"] == "open" else "NONFINAL_STATUS"
        )
    original = D(raw["origSz"])
    remaining = D(raw["sz"])
    if (
        not original.is_finite()
        or not remaining.is_finite()
        or original <= 0
        or not 0 <= remaining <= original
        or (order.get("quantity") is not None and original != D(order["quantity"]))
    ):
        return _pending(order, "ORDER_SIZE_MISMATCH")
    if not isinstance(trades, list):
        return _pending(order, "FILL_FEED_UNAVAILABLE")
    if any(
        (f["oid"] == raw["oid"] and f["coin"] != "ETH")
        or (f.get("cloid") == order["cloid"] and f["oid"] != raw["oid"])
        for f in trades
    ):
        return _pending(order, "FILL_IDENTITY_MISMATCH")
    fills = [f for f in trades if f["oid"] == raw["oid"]]
    expected = original - remaining
    if state["status"] == "rejected" and (expected or fills):
        return _pending(order, "CONFLICTING_REJECTION")
    # A canceled IOC can still have fills. Wait for the complete set before
    # changing the ledger or trying to close any residual position.
    if not fills:
        if expected == 0 and state["status"] in (
            "rejected",
            "canceled",
            "iocCancel",
            "marginCanceled",
        ):
            return "REJECTED", []
        return _pending(order, "AWAITING_FILLS")
    if (
        len({str(f["tid"]) for f in fills}) != len(fills)
        or any(
            f.get("tid") is None
            or (side and f.get("side") != side)
            or (f.get("cloid") and f["cloid"] != order["cloid"])
            or not all(D(f[k]).is_finite() for k in ("sz", "px", "fee"))
            or D(f["sz"]) <= 0
            or D(f["px"]) <= 0
            for f in fills
        )
        or sum(D(f["sz"]) for f in fills) != expected
        or (state["status"] == "filled" and remaining)
    ):
        return _pending(order, "FILL_MISMATCH")
    return ("FILLED" if not remaining else "PARTIALLY_FILLED"), [
        dict(
            oid=str(f["oid"]),
            trade_id=str(f["tid"]),
            time=f["time"] // 1000,
            quantity=f["sz"],
            price=f["px"],
            fee=f["fee"],
        )
        for f in sorted(fills, key=lambda row: row["time"])
    ]


def _extended_check(order, master, direct):
    """Only exact, corroborated evidence can resolve a missing order status."""
    checks = order["reconciliation_checks"] = {
        "orderStatus": "matched" if direct else order["reconciliation_reason"]
    }
    # Bound latency to one additional round of reads on the serial worker.
    kinds = ("historicalOrders", "userFills", "openOrders", "clearinghouseState")
    results = {}
    with ThreadPoolExecutor(max_workers=len(kinds)) as pool:
        pending = {key: pool.submit(info, key, user=master) for key in kinds}
        for key, task in pending.items():
            if task.exception() is not None:
                checks[key] = "unavailable"
                continue
            data = task.result()
            if key == "clearinghouseState":
                data = data.get("assetPositions") if isinstance(data, dict) else None
            if isinstance(data, list):
                results[key] = data
                checks[key] = "checked"
            else:
                checks[key] = "invalid"
    if len(results) != len(kinds):
        return _pending(order, "INCOMPLETE_EVIDENCE")

    matches = [
        state
        for state in results["historicalOrders"]
        if state["order"].get("cloid") == order["cloid"]
    ]
    checks["historicalOrders"] = "matched" if matches else "not_found"
    if len(matches) > 1 or (
        direct
        and matches
        and direct["order"].get("oid") != matches[0]["order"].get("oid")
    ):
        checks["historicalOrders"] = "conflict"
        return _pending(order, "CONFLICTING_HISTORY")
    if results["openOrders"]:
        checks["openOrders"] = "unsettled"
        return _pending(order, "OPEN_ORDERS_REQUIRE_REVIEW")
    if not direct and not matches:
        # A flat wallet and absent history cannot prove a rejection. Likewise,
        # wallet size alone cannot identify a user's order.
        return _pending(order, order["reconciliation_reason"])
    state = direct or matches[0]
    order["reconciliation_source"] = "orderStatus" if direct else "historicalOrders"
    result, fills = _settlement(order, state, results["userFills"])
    if result == "RECONCILING":
        return result, fills
    if (
        direct
        and matches
        and _settlement(order, matches[0], results["userFills"]) != (result, fills)
    ):
        return _pending(order, "CONFLICTING_HISTORY")
    checks["userFills"] = "verified"
    quantity = sum((D(f["quantity"]) for f in fills), D(0))
    if order["reduce_only"]:
        quantity -= D(order["quantity"])
    expected = quantity if order["side"] == "buy" else -quantity
    positions = [
        D(x["position"]["szi"])
        for x in results["clearinghouseState"]
        if x["position"]["coin"] == "ETH" and D(x["position"]["szi"])
    ]
    if positions != ([expected] if expected else []):
        checks["clearinghouseState"] = "conflict"
        return _pending(order, "WALLET_POSITION_MISMATCH")
    checks["clearinghouseState"] = "verified"
    return result, fills


def reconcile(order):
    master = os.environ["HL_ACCOUNT_ADDRESS"]
    order["reconciliation_source"] = "orderStatus"
    direct = None
    try:
        reply = info("orderStatus", user=master, oid=order["cloid"])
        if reply["status"] == "order":
            direct = reply["order"]
        else:
            order["reconciliation_reason"] = "UNKNOWN_CLOID"
    except Exception:
        # A failed lookup is distinct from an exchange-confirmed rejection.
        order["reconciliation_reason"] = "ORDER_STATUS_UNAVAILABLE"
    if (
        now() - order.get("reconciliation_started_at", now()) > REVIEW_AFTER
        or order.get("manual_review_requested_at") is not None
    ):
        return _extended_check(order, master, direct)
    if not direct:
        return "RECONCILING", []
    if direct["status"] == "open":
        return _pending(order, "ORDER_OPEN")
    return _settlement(order, direct, info("userFills", user=master))
