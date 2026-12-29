"""Local execution lifecycle tests. All market and wallet I/O is replaced."""

from decimal import Decimal as D
from types import SimpleNamespace

import pytest
from conftest import signup
from sqlalchemy.orm import Session
from test_plans import candles

from inkling import db, strategies, venue, worker
from inkling.history import DAY
from inkling.market import Bar
from inkling.rules import Plan


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    instant = [20000 * DAY + 3600]
    for module in (db, strategies, venue, worker):
        monkeypatch.setattr(module, "now", lambda: instant[0])
    monkeypatch.setenv("HL_ACCOUNT_ADDRESS", "test-wallet")
    for flag in ("PAUSE_NEW", "EMERGENCY_CLOSE"):
        monkeypatch.delenv(flag, raising=False)

    def unavailable(*args, **kwargs):
        pytest.fail("Unexpected venue access")

    monkeypatch.setattr(venue, "info", unavailable)
    monkeypatch.setattr(venue, "check_account", unavailable)
    monkeypatch.setattr(venue, "status", lambda *args: venue.readiness("READY", 1))
    monkeypatch.setattr(worker, "info", lambda *args: {"ETH": "100"})
    bar = Bar(time=instant[0], open=100, high=100, low=100, close=100, volume=1)
    monkeypatch.setattr(
        worker, "feed", lambda *args: (D(100), [bar], D(100), instant[0])
    )
    return instant


def stored(user, table="strategies", key="same"):
    with Session(db.engine) as session:
        return db.get(session, table, user, key)


def seed(user, status="ACTIVE", **params):
    plan = Plan(**({"mode": "Testnet"} | params)).model_dump()
    identity = {"user_id": user, "strategy_id": "same", "version": 1, "plan": plan}
    strategy = {
        **identity,
        "status": status,
        "created_at": worker.now(),
        "validated_testnet_origin": True,
        "original_idea": "ETH",
        "thesis": "Test",
        "assumptions": [],
        "data_sources": [],
        "confirmation": {
            **identity,
            "confirmed_version": 1,
            "confirmed_at": worker.now(),
        },
    }
    if status == "READY":
        strategy["confirmation"] = None
    with Session(db.engine) as session, session.begin():
        db.put(session, "strategies", user, "same", strategy)
        db.put(session, "strategy_versions", user, "same:1", identity)
    return strategy


def test_duplicate_confirmation_timeout_restart_and_other_owner(monkeypatch, clock):
    client = signup("One")
    user = client.get("/api/me/home").json()["user"]["id"]
    seed(user, "READY")
    monkeypatch.setattr(worker.MarketDataProvider, "history", staticmethod(candles))
    body = {
        "request_id": "first",
        "strategy_id": "same",
        "version": 1,
        "confirmed_version": 1,
        "idempotency_key": "confirmed",
    }
    client.post("/api/strategies/same/backtest", json=body).raise_for_status()
    path = "/api/strategies/same/activate"
    for request in ("first", "retry"):
        client.post(path, json=body | {"request_id": request}).raise_for_status()
    assert (
        client.post(path, json=body | {"idempotency_key": "different"}).status_code
        == 409
    )
    sent = []

    def timeout(order):
        # The durable CLOID precedes the SDK call.
        assert stored(user, "orders", order["cloid"])["status"] == "ORDER_SUBMITTED"
        sent.append(order.copy())
        raise TimeoutError

    monkeypatch.setattr(venue, "send", timeout)
    worker.tick()
    assert stored(user)["status"] == "RECONCILING"
    other = signup("Two")
    owner = other.get("/api/me/home").json()["user"]["id"]
    seed(owner)
    monkeypatch.setattr(venue, "info", lambda *a, **kw: {"status": "unknownOid"})
    # Every tick reopens the database as on restart, without in-process receipts.
    worker.tick()
    worker.tick()
    assert len(sent) == 1 and stored(owner)["status"] == "REJECTED"
    assert stored(user)["status"] == "RECONCILING"
    monkeypatch.setenv("HL_ACCOUNT_ADDRESS", "different-wallet")
    monkeypatch.setattr(venue, "reconcile", lambda _: pytest.fail("wallet changed"))
    worker.tick()
    assert stored(user)["status"] == "RECONCILING"
    assert other.get("/api/portfolio").json()["orders"] == []


def fill(trade_id, quantity, time):
    return {
        "time": time,
        "quantity": quantity,
        "price": "100",
        "fee": "0.01",
        "oid": "17",
        "trade_id": str(trade_id),
    }


def test_partial_entry_timeout_duplicate_fills_and_residual_exit(monkeypatch, clock):
    seed("A")
    sent = []
    monkeypatch.setattr(
        venue, "send", lambda order: sent.append(order.copy()) or "RECONCILING"
    )
    worker.tick()
    first = clock[0]
    fills = [fill(2, "0.04", first + 4), fill(1, "0.06", first)]
    monkeypatch.setattr(venue, "reconcile", lambda order: ("PARTIALLY_FILLED", fills))
    worker.tick()
    position = stored("A", "positions")
    assert position["opened_at"] == first and D(position["quantity"]) == D("0.10")
    with Session(db.engine) as session, session.begin():
        strategy = stored("A")
        worker.book(session, strategy, sent[0], fills, "PARTIALLY_FILLED")
        assert strategy["entries"] == 1
        assert len(db.rows(session, "fills", "A")) == 2
        assert len(db.rows(session, "balance_ledger", "A")) == 2
    clock[0] += 300
    worker.tick()
    assert len(sent) == 2 and sent[1]["reduce_only"] and sent[1]["side"] == "sell"
    assert D(sent[1]["quantity"]) == D("0.10")
    fills[:] = [fill(3, "0.07", clock[0])]
    worker.tick()
    assert stored("A")["status"] == "CLOSING"
    worker.tick()
    assert (
        len(sent) == 3
        and sent[2]["reduce_only"]
        and D(sent[2]["quantity"]) == D("0.03")
    )
    assert len({o["cloid"] for o in sent}) == 3
    monkeypatch.setattr(
        venue, "reconcile", lambda _: ("FILLED", [fill(4, "0.03", clock[0])])
    )
    worker.tick()
    worker.tick()
    assert stored("A")["status"] == "CLOSED" and len(sent) == 3
    assert not stored("A", "positions")["open"]
    account = stored("A", "portfolios", "Testnet")
    assert D(account["fees"]) == D("0.04") and D(account["cash"]) == D("-0.04")


def test_unavailable_installment_keeps_exits_and_does_not_repeat_events(clock):
    seed(
        "A",
        mode="Simulation",
        amount="9999",
        installments=2,
        interval_days=1,
        exit_minutes=2880,
    )
    with Session(db.engine) as session, session.begin():
        db.put(
            session,
            "portfolios",
            "A",
            "Simulation",
            {"mode": "Simulation", "cash": "10000", "fees": "0", "realized": "0"},
        )
    worker.tick()
    assert stored("A")["entries"] == 1
    clock[0] += DAY
    worker.tick()
    worker.tick()
    state = stored("A")
    assert state["status"] == "MONITORING" and state["entries"] == 1
    with Session(db.engine) as session:
        assert (
            len(
                [
                    x
                    for x in db.activity(session, "A")
                    if "deferred" in x.get("reason", "")
                ]
            )
            == 1
        )
    clock[0] += DAY
    worker.tick()
    assert stored("A")["status"] == "CLOSED"
    assert not stored("A", "positions")["open"]


def test_missing_position_or_wrong_confirmation_cannot_open(monkeypatch):
    monkeypatch.setattr(venue, "send", lambda _: pytest.fail("unexpected dispatch"))
    seed("A", "MONITORING")
    worker.tick()
    assert stored("A")["status"] == "MONITORING"
    s = seed("A")
    s["confirmation"]["confirmed_version"] = 2
    with Session(db.engine) as session, session.begin():
        db.put(session, "strategies", "A", "same", s)
    worker.tick()
    with Session(db.engine) as session:
        assert not db.rows(session, "orders", "A")


def test_orphaned_wallet_exposure_blocks_entries():
    with Session(db.engine) as session, session.begin():
        db.put(session, "positions", "A", "same", {"mode": "Testnet", "open": True})
        assert not worker.capacity(session, "20")
        db.put(session, "positions", "A", "same", {"mode": "Testnet", "open": False})
        db.put(
            session,
            "orders",
            "B",
            "other",
            {"mode": "Testnet", "status": "RECONCILING", "reduce_only": False},
        )
        assert not worker.capacity(session, "20")


def test_reconciliation_checks_identity_and_waits_for_complete_ioc(monkeypatch):
    order = {"cloid": "one", "side": "buy", "quantity": "0.2", "reduce_only": False}
    raw = {
        "coin": "ETH",
        "oid": 7,
        "cloid": "one",
        "origSz": "0.2",
        "sz": "0.1",
        "side": "B",
        "reduceOnly": False,
    }
    trade = {
        "coin": "ETH",
        "oid": 7,
        "tid": 1,
        "sz": "0.06",
        "px": "100",
        "fee": "0.01",
        "time": 5000,
        "side": "B",
    }
    fills = [trade]

    def lookup(kind, **kw):
        if kind == "orderStatus":
            return {"status": "order", "order": {"order": raw, "status": "iocCancel"}}
        return fills

    monkeypatch.setattr(venue, "info", lookup)
    assert venue.reconcile(order) == ("RECONCILING", [])
    fills.append(trade | {"tid": 2, "sz": "0.04", "time": 3000})
    result, items = venue.reconcile(order)
    assert result == "PARTIALLY_FILLED" and [f["time"] for f in items] == [3, 5]
    for source, key, bad in (
        (raw, "cloid", "other"),
        (raw, "side", "A"),
        (raw, "reduceOnly", True),
        (order, "quantity", "0.4"),
        (trade, "side", "A"),
        (trade, "tid", 2),
        (trade, "px", "0"),
        (trade, "fee", "NaN"),
    ):
        previous = source[key]
        source[key] = bad
        assert venue.reconcile(order) == ("RECONCILING", [])
        source[key] = previous


def test_ioc_notional_expiry_drop_and_exact_reduce_only(monkeypatch, clock):
    from hyperliquid import exchange

    details = {"size": 4, "buy": "200", "sell": "200", "positions": [], "orders": []}
    monkeypatch.setattr(
        venue,
        "check_account",
        lambda **kwargs: (venue.readiness("READY", 1), object(), details),
    )
    monkeypatch.setattr(venue, "info", lambda *_: {"ETH": "1999.30"})
    expiries = []

    def mock_exchange(wallet, url, **kwargs):
        assert url == venue.TESTNET
        return SimpleNamespace(set_expires_after=expiries.append)

    monkeypatch.setattr(exchange, "Exchange", mock_exchange)
    order = {
        "mode": "Testnet",
        "symbol": "ETH",
        "side": "buy",
        "amount": "100",
        "reduce_only": False,
        "expiry": clock[0] + 10,
        "cloid": "0x" + "a" * 32,
    }
    _, arguments = venue._prepare(order)
    assert D(str(arguments["limit_px"])) * D(str(arguments["sz"])) <= 100
    assert arguments["order_type"] == {"limit": {"tif": "Ioc"}}
    assert expiries == [(clock[0] + 10) * 1000 - 1]
    for change in (
        {"amount": "100.01"},
        {"amount": "14.99"},
        {"drop_target": "1999.29"},
        {"expiry": clock[0]},
    ):
        assert venue._prepare(order | change) is None
    monkeypatch.setenv("PAUSE_NEW", "1")
    assert venue._prepare(order) is None
    details["positions"] = [{"coin": "ETH", "szi": "0.03"}]
    closing = order | {
        "side": "sell",
        "quantity": "0.03",
        "reduce_only": True,
        "expiry": clock[0] - 1,
    }
    assert venue._prepare(closing)[1]["reduce_only"]
    assert venue._prepare(closing | {"quantity": "0.01"}) is None
    assert venue._prepare(closing | {"side": "buy"}) is None


def test_restart_after_durable_intent_does_not_transmit_again(monkeypatch):
    s = seed("A")
    with Session(db.engine) as session, session.begin():
        order = worker.process(session, s)
        db.put(session, "strategies", "A", "same", s)
    # A crash could have happened on either side of the actual network call.
    monkeypatch.setattr(
        venue, "send", lambda _: pytest.fail("resubmitted after restart")
    )
    attempted = []

    def lookup(kind, **params):
        assert kind == "orderStatus"
        attempted.append(params["oid"])
        return {"status": "unknownOid"}

    monkeypatch.setattr(venue, "info", lookup)
    worker.tick()
    worker.tick()
    assert attempted == [order["cloid"]] * 2 and stored("A")["status"] == "RECONCILING"


def test_late_response_cannot_reopen_a_booked_order(monkeypatch, clock):
    seed("A")

    def late(order):
        worker.tick()
        assert stored("A")["status"] == "MONITORING"
        return "RECONCILING"

    monkeypatch.setattr(venue, "send", late)
    monkeypatch.setattr(
        venue, "reconcile", lambda _: ("FILLED", [fill(1, "0.19", clock[0])])
    )
    worker.tick()
    s = stored("A")
    assert s["status"] == "MONITORING" and s["entries"] == 1
    assert stored("A", "orders", s["cloid"])["status"] == "FILLED"


# Keep the function under test, while the autouse guard replaces all its I/O.
check_account = venue.check_account


def test_isolated_margin_cannot_open_and_exits_skip_entry_margin(monkeypatch, clock):
    from eth_account import Account

    monkeypatch.setenv("INKLING_SIGNER", "demo")
    monkeypatch.setenv("HL_API_WALLET_ADDRESS", "agent")
    monkeypatch.setenv("HL_API_PRIVATE_KEY", "fixture-only")
    monkeypatch.setattr(Account, "from_key", lambda _: SimpleNamespace(address="agent"))
    leverage = {"type": "isolated", "value": 1}
    responses = {
        "userRole": {"role": "agent", "data": {"user": "test-wallet"}},
        "extraAgents": [{"address": "agent", "validUntil": (clock[0] + 300) * 1000}],
        "userAbstraction": "unifiedAccount",
        "meta": {"universe": [{"name": "ETH", "szDecimals": 4}]},
        "clearinghouseState": {"assetPositions": []},
        "openOrders": [],
        "spotClearinghouseState": {
            "balances": [{"coin": "USDC", "token": 1, "total": "200", "hold": "0"}],
            "tokenToAvailableAfterMaintenance": [[1, "200"]],
        },
        "activeAssetData": {"leverage": leverage, "availableToTrade": ["200", "200"]},
    }
    monkeypatch.setattr(venue, "info", lambda name, **kw: responses[name])
    assert check_account()[0]["reason_code"] == "LEVERAGE_PENDING"
    leverage["type"] = "cross"
    assert check_account()[0]["ready"]
    del responses["spotClearinghouseState"]
    del responses["activeAssetData"]
    responses["clearinghouseState"]["assetPositions"] = [
        {"position": {"coin": "ETH", "szi": "0.1"}}
    ]
    _, _, data = check_account(closing=True)
    assert data["positions"] == [{"coin": "ETH", "szi": "0.1"}]


def test_wallet_audit_reports_changes_and_blocks_ambiguous_close(monkeypatch, clock):
    seed("A")
    monkeypatch.setattr(venue, "send", lambda order: "RECONCILING")
    monkeypatch.setattr(
        venue, "reconcile", lambda _: ("FILLED", [fill(1, "0.19", clock[0])])
    )
    worker.tick()
    worker.tick()
    positions = [{"coin": "ETH", "szi": "-0.19"}]
    monkeypatch.setattr(
        venue,
        "check_account",
        lambda: (venue.readiness(), None, {"positions": positions}),
    )
    venue.pulse(worker.audit_positions)
    venue.pulse(worker.audit_positions)
    assert stored("A")["position_mismatch"]
    positions[0]["szi"] = "0.19"
    venue.pulse(worker.audit_positions)
    assert not stored("A")["position_mismatch"]
    with Session(db.engine) as session, session.begin():
        events = [
            e for e in db.activity(session, "A") if e["type"].startswith("POSITION_")
        ]
        assert [e["type"] for e in events] == [
            "POSITION_MISMATCH",
            "POSITION_RECONCILED",
        ]
        assert "0.19" not in str(events)
        assert db.activity(session, "B") == []
        db.put(session, "positions", "B", "same", stored("A", "positions"))
    clock[0] += 300
    monkeypatch.setattr(venue, "send", lambda _: pytest.fail("Ambiguous close"))
    worker.tick()
    assert stored("A")["status"] == "MONITORING"


def test_unknown_wallet_position_stays_unowned_and_pending_close_is_skipped():
    unknown = [{"coin": "ETH", "szi": "1.50"}]
    worker.audit_positions(unknown)
    seed("A", "RECONCILING")
    with Session(db.engine) as session, session.begin():
        assert not db.rows(session, "positions", "A") and not db.rows(
            session, "orders", "A"
        )
        db.put(
            session,
            "positions",
            "A",
            "same",
            {
                "mode": "Testnet",
                "open": True,
                "side": "sell",
                "quantity": "0.02",
            },
        )
        db.put(
            session,
            "positions",
            "B",
            "same",
            {
                "mode": "Simulation",
                "open": True,
                "side": "buy",
                "quantity": "1.50",
            },
        )
    worker.audit_positions(unknown)
    worker.audit_positions([])
    with Session(db.engine) as session:
        assert db.activity(session, "A") == db.activity(session, "B") == []
        assert not db.rows(session, "orders", "A") and not db.rows(
            session, "orders", "B"
        )
        assert db.get(session, "positions", "A", "same")["quantity"] == "0.02"
