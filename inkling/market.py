"""Public, read-only testnet feed. Timestamps on our wire are in seconds."""

import time
from functools import lru_cache
from pathlib import Path

import httpx
from pydantic import BaseModel

TESTNET = "https://api.hyperliquid-testnet.xyz"


def now():
    return int(time.time())


def info(kind, **params):
    with httpx.Client(timeout=6, trust_env=False) as client:
        r = client.post(TESTNET + "/info", json={"type": kind, **params})
        r.raise_for_status()
        return r.json()


class Bar(BaseModel):
    time: int
    open: float
    high: float
    low: float
    close: float
    volume: float


class Preview(BaseModel):
    symbol: str
    price: str
    as_of: int
    source: str
    stale: bool
    interval: str
    bars: list[Bar]


def candles(symbol, start, end, interval="15m"):
    rows = info(
        "candleSnapshot",
        req=dict(
            coin=symbol,
            interval=interval,
            startTime=start * 1000,
            endTime=end * 1000 - 1,
        ),
    )
    return [
        Bar(
            time=r["t"] // 1000,
            open=r["o"],
            high=r["h"],
            low=r["l"],
            close=r["c"],
            volume=r["v"],
        )
        for r in rows
        if r["T"] < end * 1000
    ]


@lru_cache(maxsize=4)
def preview(bucket):
    try:
        end = bucket * 10 // 900 * 900
        bars = candles("ETH", end - 86400, end)
        if len(bars) != 96:
            raise ValueError("incomplete")
        return Preview(
            symbol="ETH",
            price=info("allMids")["ETH"],
            as_of=now(),
            source="Hyperliquid Testnet",
            stale=False,
            interval="15m",
            bars=bars,
        )
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return Preview.model_validate_json(
            (Path(__file__).parent / "eth-sample.json").read_text()
        )
