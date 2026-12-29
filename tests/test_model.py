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


@pytest.mark.parametrize("protocol", ["responses", "chat"])
def test_model_protocol_cooldown_and_redaction(monkeypatch, caplog, capsys, protocol):
    import httpx

    seen = []
    secret = "dummy-value-for-redaction-test"

    def send(self, request):
        seen.append(request.url.path)
        assert request.headers["authorization"] == "Bearer " + secret
        return httpx.Response(
            429, json={"error": {"message": secret}}, headers={"Retry-After": "300"}
        )

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", send)
    monkeypatch.setenv("MODEL_WIRE_API", protocol)
    monkeypatch.setenv("MODEL_API_KEY", secret)
    monkeypatch.setenv("MODEL_BASE_URL", "https://fixture.invalid/v1")
    monkeypatch.setattr(planner, "_cooldown_until", 0)
    for _ in range(2):
        assert planner.analyze("Buy $20 of ETH now", {})["source"] == "Rules"
    assert seen == [
        "/v1/responses" if protocol == "responses" else "/v1/chat/completions"
    ]
    assert "RATE_LIMITED" in caplog.text
    out = capsys.readouterr()
    assert secret not in caplog.text + out.out + out.err
