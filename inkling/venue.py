"""Only the demo worker has credentials. No alternative trading host."""

import hashlib
import json
import os
from decimal import ROUND_DOWN
from decimal import Decimal as D

import redis

from .market import TESTNET, info, now


def readiness(code="CONFIG_PENDING", leverage=None):
    return dict(
        ready=code == "READY", reason_code=code, leverage=leverage, checked_at=now()
    )


def cache():
    return redis.Redis.from_url(
        os.environ["REDIS_URL"], socket_timeout=2, socket_connect_timeout=2
    )


def status(side, amount):
    if not os.getenv("REDIS_URL"):
        return readiness()
    try:
        raw = cache().get("inkling:venue")
        if not raw:
            return readiness()
        data = json.loads(raw)
        check = data["check"]
        if check["ready"] and D(data[side]) < D(amount) * 2:
            return readiness("INSUFFICIENT_MARGIN", check["leverage"])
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
        code = "CONFIG_PENDING"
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
        audit_positions(details["positions"])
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
        os.getenv("PAUSE_NEW") == "1"
        or os.getenv("EMERGENCY_CLOSE") == "1"
        or (order["expiry"] and now() >= order["expiry"])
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


def reconcile(order):
    master = os.environ["HL_ACCOUNT_ADDRESS"]
    reply = info("orderStatus", user=master, oid=order["cloid"])
    if reply["status"] != "order":
        return "RECONCILING", []
    state = reply["order"]
    raw = state["order"]
    side = {"buy": "B", "sell": "A"}.get(order.get("side"))
    if (
        raw.get("coin") != "ETH"
        or raw.get("cloid") != order["cloid"]
        or (side and raw.get("side") != side)
        or ("reduceOnly" in raw and raw["reduceOnly"] != order.get("reduce_only"))
        or state["status"] == "open"
    ):
        return "RECONCILING", []
    original = D(raw["origSz"])
    remaining = D(raw["sz"])
    if (
        not original.is_finite()
        or not remaining.is_finite()
        or original <= 0
        or not 0 <= remaining <= original
        or (order.get("quantity") is not None and original != D(order["quantity"]))
    ):
        return "RECONCILING", []
    fills = [
        f
        for f in info("userFills", user=master)
        if f["oid"] == raw["oid"] and f["coin"] == "ETH"
    ]
    expected = original - remaining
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
        return "RECONCILING", []
    if (
        len({str(f["tid"]) for f in fills}) != len(fills)
        or any(
            (side and f.get("side") != side)
            or (f.get("cloid") and f["cloid"] != order["cloid"])
            or not all(D(f[k]).is_finite() for k in ("sz", "px", "fee"))
            or D(f["sz"]) <= 0
            or D(f["px"]) <= 0
            for f in fills
        )
        or sum(D(f["sz"]) for f in fills) != expected
        or (state["status"] == "filled" and remaining)
    ):
        return "RECONCILING", []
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
