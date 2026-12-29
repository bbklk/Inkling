"""Public, read-only testnet feed. Timestamps on our wire are in seconds."""

import json
import time
from functools import lru_cache
from pathlib import Path
from typing import Literal

import httpx
from fastapi import HTTPException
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
    symbol: Literal["ETH", "BTC"]
    days: int
    start: int
    end: int
    fallback_reason: str | None = None
    price: str
    as_of: int
    source: str
    stale: bool
    interval: Literal["15m", "1h"]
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


@lru_cache(maxsize=64)
def _preview_bars(symbol, start, end, interval):
    # Completed history can outlive many quote refreshes. Only cache valid windows.
    bars = candles(symbol, start, end, interval)
    step = 900 if interval == "15m" else 3600
    if [b.time for b in bars] != list(range(start, end, step)):
        raise ValueError("Gaps or unexpected candle order")
    if any(
        not (
            0
            < b.low
            <= min(b.open, b.close)
            <= max(b.open, b.close)
            <= b.high
            < float("inf")
            and 0 <= b.volume < float("inf")
        )
        for b in bars
    ):
        raise ValueError("Invalid candles")
    return bars


@lru_cache(maxsize=2)
def _preview_quotes(bucket):
    prices = info("allMids")
    return prices, now()


@lru_cache(maxsize=16)
def preview(bucket, symbol="ETH", days=None):
    """Keep the rolling welcome feed distinct from whole-day historical ranges."""
    boundary = 900 if days is None else 86400
    end = bucket * 10 // boundary * boundary
    days = days or 1
    interval = "15m" if days == 1 else "1h"
    start = end - days * 86400
    try:
        bars = _preview_bars(symbol, start, end, interval)
        quotes, as_of = _preview_quotes(bucket)
        price = quotes[symbol]
        if not 0 < float(price) < float("inf"):
            raise ValueError("Invalid mid")
        return Preview(
            symbol=symbol,
            days=days,
            start=start,
            end=end,
            price=price,
            as_of=as_of,
            source="Hyperliquid Testnet",
            stale=False,
            interval=interval,
            bars=bars,
        )
    except (httpx.HTTPError, ValueError, KeyError, TypeError, OverflowError):
        if symbol != "ETH" or days != 1:
            raise HTTPException(
                503, f"{symbol} preview unavailable for {days} day(s). Retry later."
            ) from None
        sample = json.loads((Path(__file__).parent / "eth-sample.json").read_text())
        return Preview(
            **sample,
            days=1,
            start=sample["bars"][0]["time"],
            end=sample["as_of"],
            fallback_reason="Live data unavailable. Showing a dated ETH sample.",
        )
