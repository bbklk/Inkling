"""Durability drills with a deterministic, disconnected Testnet double."""

import socket
from collections import Counter
from decimal import Decimal as D

import pytest
from conftest import signup
from sqlalchemy.orm import Session
from test_execution_audit import seed, stored

from inkling import auth, db, venue, worker
from inkling.history import DAY
from inkling.market import Bar


class Exchange:
    def __init__(self):
        self.time = 21000 * DAY + 60
        self.sent = []
        self.lookups = []
        self.outcome = "RECONCILING"
        self.data = {
            "orderStatus": {"status": "unknownOid"},
            "historicalOrders": [],
            "userFills": [],
            "openOrders": [],
            "clearinghouseState": {"assetPositions": []},
        }

    def send(self, order):
        self.sent.append(order.copy())
        if not order["reduce_only"]:
            order["quantity"] = "0.19"
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome

    def info(self, kind, **kw):
        assert kw["user"] == "fixture"
        self.lookups.append((kind, kw.get("oid")))
        result = self.data[kind]
        if isinstance(result, Exception):
            raise result
        return result

    def evidence(self, order, status, quantities, *, history_only=False, oid=42):
        side = "B" if order["side"] == "buy" else "A"
        size = D(order["quantity"] or "0.19")
        raw = {
            "coin": "ETH",
            "side": side,
            "oid": oid,
            "cloid": order["cloid"],
            "origSz": str(size),
            "sz": str(size - sum(map(D, quantities))),
            "reduceOnly": order["reduce_only"],
        }
        state = {"order": raw, "status": status}
        self.data["orderStatus"] = (
            {"status": "unknownOid"}
            if history_only
            else {"status": "order", "order": state}
        )
        self.data["historicalOrders"] = [state]
        self.data["userFills"] = [
            {
                "oid": oid,
                "tid": oid * 100 + i,
                "coin": "ETH",
                "side": side,
                "time": (order["time"] + i) * 1000,
                "sz": qty,
                "px": "100",
                "fee": "0.001",
            }
            for i, qty in enumerate(quantities)
        ][::-1]

    def wallet(self, quantity):
        self.data["clearinghouseState"]["assetPositions"] = (
            [{"position": {"coin": "ETH", "szi": quantity}}] if D(quantity) else []
        )


@pytest.fixture
def exchange(monkeypatch):
    def blocked(*args, **kwargs):
        pytest.fail("Unexpected network access")

    monkeypatch.setattr(socket.socket, "connect", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    monkeypatch.setenv("HL_ACCOUNT_ADDRESS", "fixture")
    monkeypatch.delenv("INKLING_SIGNER", raising=False)
    for key in ("PAUSE_NEW", "EMERGENCY_CLOSE"):
        monkeypatch.delenv(key, raising=False)
    fake = Exchange()
    for module in (db, auth, venue, worker):
        monkeypatch.setattr(module, "now", lambda: fake.time)
    monkeypatch.setattr(worker, "_unassigned_position", False)
    monkeypatch.setattr(worker, "info", lambda *_: {"ETH": "100"})
    bar = Bar(time=fake.time, open=100, high=101, low=99, close=100, volume=1)
    monkeypatch.setattr(worker, "feed", lambda *_: (D(100), [bar], D(100), fake.time))
    monkeypatch.setattr(venue, "info", fake.info)
    monkeypatch.setattr(venue, "send", fake.send)
    return fake


def activity(user):
    with Session(db.engine) as session:
        return db.activity(session, user)


def restart():
    # Reopen the disposable on-disk database with fresh connections.
    assert db.engine.dialect.name == "sqlite"
    db.engine.dispose()


def test_committed_before_send_one_alert_and_proven_cancellation(exchange):
    client = signup("Alice")
    user = client.get("/api/me/home").json()["user"]["id"]
    other = signup("Bob")
    s = seed(user)
    with Session(db.engine) as session, session.begin():
        order = worker.process(session, s)
        db.put(session, "strategies", user, "same", s)
    cloid = order["cloid"]
    restart()
    exchange.time += 60
    worker.tick()
    pending = stored(user, "orders", cloid)
    assert pending["status"] == "RECONCILING"
    assert pending["reconciliation_started_at"] == order["time"]
    assert pending["last_checked_at"] == exchange.time
    assert pending["reconciliation_reason"] == "UNKNOWN_CLOID"
    assert not pending.get("reconciliation_alerted_at")
    exchange.time += 1
    worker.tick()
    first_alert = exchange.time
    restart()
    exchange.time += 20
    worker.tick()
    pending = client.get("/api/portfolio").json()["orders"][0]
    assert pending["last_checked_at"] == exchange.time
    assert pending["reconciliation_alerted_at"] == first_alert
    assert set(pending["reconciliation_checks"]) == set(exchange.data)
    assert {oid for kind, oid in exchange.lookups if kind == "orderStatus"} == {cloid}
    assert not worker.request_review("missing")
    assert worker.request_review(cloid)
    with Session(db.engine) as session:
        assert not worker.capacity(session, "20")
        assert not db.rows(session, "fills", user) and not db.rows(
            session, "positions", user
        )
    exchange.evidence(order, "iocCancel", [], history_only=True)
    worker.tick()
    assert not worker.request_review(cloid)
    final = stored(user, "orders", cloid)
    assert final["status"] == stored(user)["status"] == "REJECTED"
    assert final["reconciliation_source"] == "historicalOrders"
    assert final["reconciliation_resolved_at"] == exchange.time
    assert final["manual_review_requested_at"] == exchange.time
    assert exchange.sent == []
    with Session(db.engine) as session:
        assert worker.capacity(session, "20")
    events = [
        e
        for e in client.get("/api/activity").json()["events"]
        if e.get("cloid") == cloid
    ]
    assert sum(e["type"] == "RECONCILIATION_ALERT" for e in events) == 1
    assert sum(e["type"] == "RECONCILIATION_REVIEW_REQUESTED" for e in events) == 1
    assert cloid not in other.get("/api/activity").text
    assert not other.get("/api/portfolio").json()["orders"]


def test_acceptance_timeout_needs_matching_history_fills_and_wallet(exchange):
    seed("A")
    exchange.outcome = TimeoutError("PRIVATE TRANSPORT ERROR")
    worker.tick()
    cloid = exchange.sent[0]["cloid"]
    order = stored("A", "orders", cloid)
    assert order["reconciliation_reason"] == "SUBMISSION_UNCERTAIN"
    restart()
    exchange.evidence(order, "filled", ["0.19"], history_only=True)
    exchange.time += 65
    exchange.data["openOrders"] = [{"oid": 42}]
    worker.tick()
    assert (
        stored("A", "orders", cloid)["reconciliation_reason"]
        == "OPEN_ORDERS_REQUIRE_REVIEW"
    )
    exchange.data["openOrders"] = []
    worker.tick()
    assert (
        stored("A", "orders", cloid)["reconciliation_reason"]
        == "WALLET_POSITION_MISMATCH"
    )
    exchange.wallet("0.19")
    exchange.data["userFills"][0]["side"] = "A"
    worker.tick()
    assert stored("A")["status"] == "RECONCILING"
    exchange.data["userFills"][0]["side"] = "B"
    worker.tick()
    restart()
    worker.tick()
    assert len(exchange.sent) == 1
    assert stored("A")["status"] == "MONITORING"
    assert stored("A", "orders", cloid)["status"] == "FILLED"
    assert D(stored("A", "positions")["quantity"]) == D("0.19")
    assert "PRIVATE" not in str(activity("A"))
    with Session(db.engine) as session:
        assert (
            len(db.rows(session, "fills", "A"))
            == len(db.rows(session, "balance_ledger", "A"))
            == 1
        )


def test_partial_restart_and_rejected_exit_while_entries_paused(exchange, monkeypatch):
    seed("A")
    worker.tick()
    entry = exchange.sent[0]
    exchange.evidence(entry, "iocCancel", ["0.06", "0.03"])
    last = exchange.data["userFills"].pop()
    exchange.time += 2
    worker.tick()
    assert stored("A")["status"] == "RECONCILING"
    restart()
    exchange.data["userFills"].append(last)
    worker.tick()
    assert stored("A", "orders", entry["cloid"])["status"] == "PARTIALLY_FILLED"
    pos = stored("A", "positions")
    assert D(pos["quantity"]) == D("0.09") and pos["opened_at"] == entry["time"]
    monkeypatch.setenv("PAUSE_NEW", "1")
    restart()
    exchange.time = entry["time"] + 300
    exchange.outcome = "REJECTED"
    worker.tick()
    assert stored("A")["status"] == "CLOSING"
    assert stored("A", "orders", exchange.sent[-1]["cloid"])["status"] == "REJECTED"
    assert stored("A", "positions")["open"]
    restart()
    exchange.time += 19
    worker.tick()
    assert len(exchange.sent) == 2
    exchange.time += 1
    exchange.outcome = "RECONCILING"
    worker.tick()
    exchange.evidence(exchange.sent[-1], "iocCancel", ["0.04"], oid=44)
    worker.tick()
    assert stored("A")["status"] == "CLOSING"
    worker.tick()
    exchange.evidence(exchange.sent[-1], "filled", ["0.05"], oid=45)
    worker.tick()
    assert stored("A")["status"] == "CLOSED" and not stored("A", "positions")["open"]
    assert all(x["reduce_only"] and x["side"] == "sell" for x in exchange.sent[1:])
    assert [D(x["quantity"]) for x in exchange.sent[1:]] == [
        D("0.09"),
        D("0.09"),
        D("0.05"),
    ]
    counts = Counter(order["cloid"] for order in exchange.sent)
    assert len(counts) == 4 and set(counts.values()) == {1}
    assert D(stored("A", "portfolios", "Testnet")["fees"]) == D("0.004")
    events = activity("A")
    assert sum(e.get("fill_count", 0) for e in events) == 4
    assert [e["type"] for e in events].count("PARTIALLY_FILLED") == 2


def test_manual_review_cannot_force_release_during_transport_failures(exchange):
    seed("A")
    worker.tick()
    cloid = exchange.sent[0]["cloid"]
    exchange.time += 5
    assert worker.request_review(cloid)
    exchange.data["orderStatus"] = TimeoutError("private endpoint details")
    exchange.data["userFills"] = TimeoutError("private fill details")
    worker.tick()
    pending = stored("A", "orders", cloid)
    assert pending["reconciliation_checks"]["userFills"] == "unavailable"
    assert pending["reconciliation_reason"] == "INCOMPLETE_EVIDENCE"
    assert pending["status"] == "RECONCILING"
    assert not pending.get("reconciliation_alerted_at")
    exchange.time += 60
    worker.tick()
    exchange.time += 30
    restart()
    worker.tick()
    assert len(exchange.sent) == 1
    assert stored("A", "orders", cloid)["last_checked_at"] == exchange.time
    assert sum(e["type"] == "RECONCILIATION_ALERT" for e in activity("A")) == 1
    assert "private" not in str(activity("A")) + str(stored("A", "orders", cloid))
    with Session(db.engine) as session:
        assert not worker.capacity(session, "20")


def test_unassigned_wallet_is_reported_without_adoption(exchange, caplog):
    wallet = [{"coin": "ETH", "szi": "0.1337"}]
    worker.audit_positions(wallet)
    worker.audit_positions(wallet)
    assert caplog.text.count("Unassigned wallet exposure") == 1
    assert "0.1337" not in caplog.text
    with Session(db.engine) as session:
        assert not worker.capacity(session, "20")
        assert not db.rows(session, "orders", "A")
        assert not db.rows(session, "positions", "A")
    worker.audit_positions([])
    with Session(db.engine) as session:
        assert worker.capacity(session, "20")


def test_conflicting_receipts_and_unverified_terminal_status_remain_reserved(exchange):
    seed("A")
    worker.tick()
    order = exchange.sent[0]
    exchange.time += 61
    exchange.wallet("0.19")
    exchange.evidence(order, "filled", ["0.19"])
    exchange.data["historicalOrders"][0] = {
        "status": "filled",
        "order": exchange.data["orderStatus"]["order"]["order"] | {"oid": 456},
    }
    worker.tick()
    assert (
        stored("A", "orders", order["cloid"])["reconciliation_reason"]
        == "CONFLICTING_HISTORY"
    )
    for state in ("rejected", "unexpectedVenueState"):
        exchange.evidence(order, state, ["0.19"])
        worker.tick()
    exchange.evidence(order, "filled", ["0.19"])
    exchange.data["userFills"][0].update(cloid=order["cloid"], oid=456)
    worker.tick()
    assert len(exchange.sent) == 1 and stored("A")["status"] == "RECONCILING"
    with Session(db.engine) as session:
        assert not worker.capacity(session, "20")
        assert not db.rows(session, "fills", "A")


def test_recovery_of_short_exit_uses_signed_residual_and_verified_fills(exchange):
    seed("A", side="sell")
    worker.tick()
    exchange.evidence(exchange.sent[0], "filled", ["0.19"])
    worker.tick()
    exchange.time += 300
    worker.tick()
    closing = exchange.sent[-1]
    assert closing["reduce_only"] and closing["side"] == "buy"
    exchange.evidence(closing, "iocCancel", ["0.04"], history_only=True, oid=51)
    exchange.wallet("0.15")
    exchange.time += 61
    restart()
    worker.tick()
    assert stored("A")["status"] == "RECONCILING"
    exchange.wallet("-0.15")
    worker.tick()
    assert stored("A")["status"] == "CLOSING"
    assert D(stored("A", "positions")["quantity"]) == D("0.15")
    assert len(exchange.sent) == 2


@pytest.fixture
def heartbeat(exchange, monkeypatch):
    class LocalCache:
        def __init__(self):
            self.snapshot = {}

        def setex(self, key, ttl, value):
            self.snapshot[key] = value

        def get(self, key):
            return self.snapshot.get(key)

    cache = LocalCache()
    monkeypatch.setattr(venue, "cache", lambda: cache)
    monkeypatch.setenv("REDIS_URL", "fixture")
    monkeypatch.setattr(
        venue,
        "check_account",
        lambda: (
            venue.readiness("READY", 1),
            None,
            {"buy": "66.679", "sell": "500", "positions": []},
        ),
    )
    venue.pulse(worker.audit_positions)
    return exchange


def test_shared_capacity_overrides_stale_heartbeat_and_resets_at_utc(heartbeat):
    assert venue.status("buy", "33.33")["ready"]
    assert venue.status("buy", "33.33")["max_order_amount"] == "33.33"
    assert venue.status("buy", "33.34")["reason_code"] == "INSUFFICIENT_MARGIN"
    assert venue.status("sell", "100")["max_order_amount"] == "100.00"
    base = {"mode": "Testnet", "status": "FILLED", "reduce_only": False}
    with Session(db.engine) as session, session.begin():
        for key, overrides in enumerate(
            (
                {},
                {},
                {"reduce_only": True},
                {"status": "REJECTED"},
                {"mode": "Simulation"},
                {"status": "PRECHECK_FAILED"},
            )
        ):
            db.put(session, "orders", "other", str(key), base | overrides)
        assert worker.capacity(session, "20")
        db.put(session, "orders", "other", "pending", base | {"status": "RECONCILING"})
        check = venue.status("buy", "20", session)
        assert not check["ready"] and check["blocking_reason"] == "WALLET_OCCUPIED"
        assert not worker.capacity(session, "20")
        db.put(
            session, "orders", "other", "pending", base | {"status": "PARTIALLY_FILLED"}
        )
        check = venue.status("buy", "20", session)
        assert not check["ready"] and check["blocking_reason"] == "DAILY_LIMIT_REACHED"
        assert not worker.capacity(session, "20")
    venue.pulse(worker.audit_positions)
    assert venue.status("buy", "20")["blocking_reason"] == "DAILY_LIMIT_REACHED"
    heartbeat.time += DAY
    venue.pulse(worker.audit_positions)
    assert venue.status("buy", "20")["ready"]


@pytest.mark.parametrize("flag", ["PAUSE_NEW", "EMERGENCY_CLOSE"])
def test_entry_pause_published_but_does_not_block_reconciliation(
    heartbeat, monkeypatch, flag
):
    seed("A")
    worker.tick()
    heartbeat.evidence(heartbeat.sent[0], "filled", ["0.19"])
    monkeypatch.setenv(flag, "1")
    venue.pulse(worker.audit_positions)
    assert venue.status("buy", "20")["blocking_reason"] == "ENTRIES_PAUSED"
    worker.tick()
    assert stored("A")["status"] == "MONITORING"
    heartbeat.time += 300
    worker.tick()
    assert heartbeat.sent[-1]["reduce_only"]
    assert len(heartbeat.sent) == 2
    # The API process reads the same heartbeat without the worker's environment.
    monkeypatch.delenv(flag)
    assert venue.status("buy", "20")["blocking_reason"] == "ENTRIES_PAUSED"


def test_activate_and_resume_recheck_capacity_after_ready_preview(
    heartbeat, monkeypatch
):
    from test_plans import candles

    from inkling import strategies

    monkeypatch.setattr(strategies, "now", lambda: heartbeat.time)
    monkeypatch.setattr(worker.MarketDataProvider, "history", staticmethod(candles))
    client = signup("Capacity")
    user = client.get("/api/me/home").json()["user"]["id"]
    seed(user, "READY")
    endpoint = "/api/strategies/same"
    revision = {"request_id": "review", "strategy_id": "same", "version": 1}
    preview = client.post(endpoint + "/backtest", json=revision)
    preview.raise_for_status()
    assert preview.json()["execution_readiness"]["ready"]
    activation = revision | {"confirmed_version": 1, "idempotency_key": "approved"}

    def occupy(status):
        with Session(db.engine) as session, session.begin():
            db.put(
                session,
                "orders",
                "other",
                "foreign-order",
                {"mode": "Testnet", "status": status, "reduce_only": False},
            )

    occupy("RECONCILING")
    blocked = client.post(endpoint + "/activate", json=activation)
    assert blocked.status_code == 409
    assert (
        blocked.json()["detail"]["execution_readiness"]["reason_code"]
        == "VENUE_UNAVAILABLE"
    )
    assert (
        blocked.json()["detail"]["execution_readiness"]["blocking_reason"]
        == "WALLET_OCCUPIED"
    )
    assert "foreign-order" not in blocked.text
    occupy("REJECTED")
    client.post(endpoint + "/activate", json=activation).raise_for_status()
    client.post(endpoint + "/pause", json=revision).raise_for_status()
    occupy("ORDER_SUBMITTED")
    response = client.post(endpoint + "/resume", json=revision)
    assert response.status_code == 409
    assert (
        response.json()["detail"]["execution_readiness"]["blocking_reason"]
        == "WALLET_OCCUPIED"
    )
    assert stored(user)["status"] == "PAUSED" and not heartbeat.sent
