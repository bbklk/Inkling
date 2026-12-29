"""Only fetch public feed metadata. Neither private notes nor ideas leave the server for search."""

import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from functools import lru_cache

import httpx

from .market import now


@lru_cache(maxsize=64)
def headlines(topic, bucket):
    url = "https://news.google.com/rss/search"
    if topic == "Fed":
        url = "https://www.federalreserve.gov/feeds/press_all.xml"
    try:
        r = httpx.get(
            url,
            params={
                "q": topic + " when:30d",
                "hl": "en-US",
                "gl": "US",
                "ceid": "US:en",
            }
            if topic != "Fed"
            else {},
            timeout=5,
        )
        r.raise_for_status()
        result = []
        for node in ET.fromstring(r.content).findall(".//item"):
            ts = int(parsedate_to_datetime(node.findtext("pubDate")).timestamp())
            link = node.findtext("link", "")
            if not link.startswith("https://") or ts > now() or ts < now() - 30 * 86400:
                continue
            result.append(
                dict(
                    title=node.findtext("title"),
                    source=node.findtext(
                        "source", "Federal Reserve" if topic == "Fed" else "Google News"
                    ),
                    url=link,
                    published_at=ts,
                    topic=topic,
                )
            )
        return sorted(result, key=lambda x: x["published_at"], reverse=True)[:5]
    except (httpx.HTTPError, ET.ParseError, TypeError, ValueError):
        return []


def brief(ideas):
    topics = []
    for idea in ideas[:6]:
        t = idea["text"].lower()
        topic = (
            "Anthropic"
            if "anthropic" in t
            else "biotech"
            if "biotech" in t or "生物" in t
            else idea["understood"].get("symbol") or "Fed"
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
