from email.utils import formatdate
from types import SimpleNamespace

import httpx
import pytest
from conftest import signup

from inkling import research, strategies
from inkling.account_contracts import NewsHeadline

STAMP = 1800000000


@pytest.fixture(autouse=True)
def reset(monkeypatch):
    monkeypatch.setattr(research, "now", lambda: STAMP)
    research._feed.cache_clear()
    yield
    research._feed.cache_clear()


def item(n, title="Anthropic update", seconds=60, host="techcrunch.com"):
    date = formatdate(STAMP - seconds, usegmt=True)
    return f"<item><title>{title}</title><link>https://{host}/{n}</link><pubDate>{date}</pubDate></item>"


def feed(*items):
    return httpx.Response(
        200,
        request=httpx.Request("GET", research.GOOGLE),
        text="<rss><channel>" + "".join(items) + "</channel></rss>",
    )


def test_bad_item_does_not_discard_feed(monkeypatch):
    def get(url, **kwargs):
        assert url == research.GOOGLE
        return feed(
            item(1),
            "<item><pubDate>broken</pubDate></item>",
            item(2, seconds=1),
            item(3, seconds=-1),
            item(4, seconds=research.WINDOW + 1),
            item(1),
            item(5, seconds=10),
        )

    monkeypatch.setattr(research.httpx, "get", get)
    news = research.brief([{"text": "Anthropic is overvalued"}])
    assert [n["published_at"] for n in news] == [STAMP - 1, STAMP - 10, STAMP - 60]


def test_recover_within_same_cache_window(monkeypatch):
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        if len(calls) <= 2:
            raise httpx.ReadTimeout("temporary")
        return feed(item(1), item(2), item(3))

    monkeypatch.setattr(research.httpx, "get", get)
    assert research.headlines("Anthropic", 1) == []
    for _ in range(2):
        assert len(research.headlines("Anthropic", 1)) == 3
    assert calls == [research.GOOGLE, research.ANTHROPIC_FEED, research.GOOGLE]


def test_us_research_and_brief_contract_with_google_unavailable(monkeypatch):
    client = signup("Reader")
    monkeypatch.setattr(strategies, "info", lambda *_: {"universe": []})
    monkeypatch.setattr(
        strategies.MarketDataProvider,
        "history",
        staticmethod(lambda *_: ([SimpleNamespace(time=STAMP)], "fixture")),
    )

    def get(url, **kwargs):
        if url == research.GOOGLE:
            assert kwargs["params"]["q"] == "Anthropic when:30d"
            raise httpx.ConnectError("offline")
        assert url == research.ANTHROPIC_FEED and kwargs["params"] == {}
        return feed(
            item(1),
            item(2, "Unrelated"),
            item(3, host="bad.invalid"),
            item(4, "Claude news"),
        )

    monkeypatch.setattr(research.httpx, "get", get)
    body = {"request_id": "test"}
    idea = client.post(
        "/api/ideas",
        json=body | {"text": "I think Anthropic is overvalued. Private words."},
    ).json()
    result = client.post("/api/ideas/" + idea["idea_id"] + "/research", json=body)
    result.raise_for_status()
    news = result.json()["news"]
    assert len(news) == 2
    for entry in news:
        headline = NewsHeadline.model_validate(entry)
        assert headline.title and headline.url.startswith("https://")
        assert headline.topic == "Anthropic" and headline.source == "TechCrunch"
    assert client.get("/api/me/brief").json()["news"] == news
