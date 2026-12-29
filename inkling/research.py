"""Fetch public metadata for known topics only. Never send user text to a feed."""

import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from functools import lru_cache
from urllib.parse import urlsplit

import httpx

from .market import now
from .rules import Asset

GOOGLE = "https://news.google.com/rss/search"
FED = "https://www.federalreserve.gov/feeds/press_all.xml"
ANTHROPIC_FEED = "https://techcrunch.com/tag/anthropic/feed/"
WINDOW = 30 * 86400


@lru_cache(maxsize=64)
def _feed(url, topic, bucket):
    """Only successful, nonempty batches enter the cache."""
    params = (
        {"q": topic + " when:30d", "hl": "en-US", "gl": "US", "ceid": "US:en"}
        if url == GOOGLE
        else {}
    )
    response = httpx.get(url, params=params, timeout=3, trust_env=False)
    response.raise_for_status()
    source = {FED: "Federal Reserve", ANTHROPIC_FEED: "TechCrunch"}.get(
        url, "Google News"
    )
    result = []
    stamp = now()
    for node in ET.fromstring(response.content).findall(".//item"):
        try:
            date = parsedate_to_datetime(node.findtext("pubDate", ""))
            if date.tzinfo is None:
                continue
            ts = int(date.timestamp())
            link = node.findtext("link", "").strip()
            address = urlsplit(link)
        except (TypeError, ValueError, OverflowError, OSError):
            continue
        title = node.findtext("title", "").strip()
        if (
            not title
            or not link.startswith("https://")
            or not address.hostname
            or address.username is not None
            or not stamp - WINDOW <= ts <= stamp
        ):
            continue
        if url == ANTHROPIC_FEED and (
            address.hostname != "techcrunch.com"
            or not any(term in title.casefold() for term in ("anthropic", "claude"))
        ):
            continue
        result.append(
            {
                "title": title,
                "source": node.findtext("source", "").strip() or source,
                "url": link,
                "published_at": ts,
                "topic": topic,
            }
        )
    if not result:
        raise ValueError("No dated feed items")
    return result


def headlines(topic, bucket):
    feeds = [FED if topic == "Fed" else GOOGLE]
    if topic == "Anthropic":
        feeds.append(ANTHROPIC_FEED)
    items = {}
    for url in feeds:
        try:
            batch = _feed(url, topic, bucket)
        except (httpx.HTTPError, ET.ParseError, ValueError):
            continue
        for item in batch:
            if item["published_at"] >= now() - WINDOW:
                items.setdefault(item["url"], item)
        if len(items) >= 3:
            break
    return sorted(items.values(), key=lambda x: x["published_at"], reverse=True)[:5]


def brief(ideas):
    topics = []
    for idea in ideas[:6]:
        t = idea["text"].lower()
        symbol = idea.get("understood", {}).get("symbol")
        topic = (
            "Anthropic"
            if "anthropic" in t
            else "biotech"
            if "biotech" in t or "生物" in t
            else symbol
            if symbol in Asset.__args__
            else "Fed"
        )
        if topic not in topics:
            topics.append(topic)
    with ThreadPoolExecutor(max_workers=3) as pool:
        batches = pool.map(lambda x: headlines(x, now() // 1800), topics[:3] or ["Fed"])
    return sorted(
        [x for batch in batches for x in batch],
        key=lambda x: x["published_at"],
        reverse=True,
    )[:5]
