import pytest
from inkling import venue


@pytest.mark.parametrize(
    "state,filled,expected",
    [
        ("filled", "1", "FILLED"),
        ("canceled", "0.4", "PARTIALLY_FILLED"),
        ("canceled", "0", "REJECTED"),
        ("open", "0", "RECONCILING"),
    ],
)
def test_reconciliation(monkeypatch, state, filled, expected):
    from decimal import Decimal

    monkeypatch.setenv("HL_ACCOUNT_ADDRESS", "fixture")

    def read(kind, **kwargs):
        if kind == "orderStatus":
            return {
                "status": "order",
                "order": {
                    "status": state,
                    "order": {
                        "oid": 7,
                        "coin": "ETH",
                        "cloid": "example",
                        "origSz": "1",
                        "sz": str(1 - Decimal(filled)),
                    },
                },
            }
        return (
            [dict(coin="ETH", oid=7, sz=filled, tid=1, time=5000, px="100", fee=".01")]
            if Decimal(filled)
            else []
        )

    monkeypatch.setattr(venue, "info", read)
    result, items = venue.reconcile(dict(cloid="example"))
    assert result == expected
    if items:
        assert items[0]["quantity"] == filled


def test_timeout_does_not_resubmit(monkeypatch):
    from inkling import worker
    from inkling.market import Bar
    from conftest import signup
    from test_plans import prepare
    from decimal import Decimal

    monkeypatch.setattr(venue, "status", lambda *_: venue.readiness("READY", 1))
    client = signup("Alex")
    path, body = prepare(client, monkeypatch, "Testnet")
    client.post(path + "/activate", json=body).raise_for_status()
    calls = []

    def timeout(order):
        calls.append(order)
        raise TimeoutError

    def lookup(order):
        assert calls[0]["cloid"] == order["cloid"]
        return "FILLED", [
            dict(
                oid="7",
                trade_id="1",
                time=worker.now(),
                quantity="0.02",
                price="1900",
                fee="0.01",
            )
        ]

    monkeypatch.setattr(venue, "send", timeout)
    monkeypatch.setattr(venue, "reconcile", lookup)
    monkeypatch.setattr(
        worker,
        "feed",
        lambda *_: (
            Decimal("1900"),
            [Bar(time=1, open=1900, high=1900, low=1900, close=1900, volume=1)],
            Decimal("1900"),
            1,
        ),
    )
    worker.tick()
    worker.tick()
    worker.tick()
    assert len(calls) == 1
    assert client.get("/api/portfolio").json()["fills"][0]["oid"] == "7"
