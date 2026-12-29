import httpx
from fastapi.testclient import TestClient

from inkling import market
from inkling.api import app


def test_public(monkeypatch):
    def offline(*args, **kwargs):
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(market, "info", offline)
    market.preview.cache_clear()
    with TestClient(app) as c:
        assert c.get("/api/health").json()["status"] == "ok"
        p = c.get("/api/preview").json()
        assert p["stale"] and len(p["bars"]) == 96
    market.preview.cache_clear()
