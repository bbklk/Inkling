import json
from types import SimpleNamespace

import pytest

from inkling import planner


def test_structured_response_and_provider_failure(monkeypatch, caplog):
    data = dict(
        intent="Conditional Order",
        symbol="ETH",
        direction="buy",
        thesis="Wait for a dip.",
        amount_usd=100,
        drop_pct=3,
    )
    for content in (data, json.dumps(data), planner.Interpretation(**data)):
        result = SimpleNamespace(status="COMPLETED", content=content)
        assert planner.parse_response(result).model_dump() == data

    def denied(*args):
        return planner.parse_response(
            SimpleNamespace(
                status="ERROR", content="Incorrect API key provided: sensitive-value"
            )
        )

    monkeypatch.setattr(planner, "interpret", denied)
    result = planner.analyze("If ETH drops 3% today, buy $100", {})
    assert (
        result["source"] == "Rules"
        and result["amount"] == "100"
        and result["drop_pct"] == 3
    )
    assert "AUTH_INVALID" in caplog.text and "sensitive-value" not in caplog.text
    with pytest.raises(planner.ModelUnavailable):
        planner.parse_response(
            SimpleNamespace(status="error", content=json.dumps(data))
        )
