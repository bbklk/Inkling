from copy import deepcopy
from decimal import Decimal

import pytest
from test_plans import candles

from inkling import challenge
from inkling.history import DAY, MarketDataProvider, replay
from inkling.rules import Plan
from inkling.strategies import Revision

BODY = Revision(strategy_id="plan", request_id="review", version=3)
END = DAY * 24000


def strategy(**kwargs):
    return {"plan": Plan(**kwargs).model_dump(), "original_idea": "Test ETH"}


@pytest.fixture
def fixture_history(monkeypatch):
    series = candles("ETH", 30, END)
    calls = []

    def history(symbol, days, end):
        calls.append((symbol, days, end))
        return series

    monkeypatch.setattr(challenge, "now", lambda: END + 5)
    monkeypatch.setattr(MarketDataProvider, "history", staticmethod(history))
    return series, calls


def test_compare_patches_reproduce_replays(fixture_history):
    series, calls = fixture_history
    s = strategy(
        mode="Testnet",
        amount="33.33",
        entry={"op": "drop", "value": 3},
        basis="instruction",
        reference="105",
        reference_time=END,
        expires_at=END + DAY,
        stop_pct=4,
        take_pct=2,
    )
    before = deepcopy(s)
    response = challenge.compare(s, {"investor": "Jim Simons"}, BODY)
    assert calls == [("ETH", 30, END)]
    assert s == before
    assert response["initial_capital"] == "10000.00"
    assert response["start"] == END - 30 * DAY
    assert response["end"] == END and response["source"] == "fixture"
    assert response["analysis"]["investor"] == "Jim Simons"
    assert all(response[k] == v for k, v in BODY.model_dump().items())
    results = response["comparisons"]
    assert len(results) == 6
    assert results["Current"]["patch"] == {}
    assert results["Cash"]["patch"] == {"mode": "Watch"}
    assert results["Deeper pullback"]["patch"]["entry"]["value"] == 5
    for row in results.values():
        changes = row["patch"]
        assert not {"reference", "reference_time"} & changes.keys()
        plan = Plan(**(s["plan"] | changes))
        report = replay(plan, 30, END, series)
        assert all(row[k] == report[k] for k in row if k != "patch")
        assert row["data_version"] == results["Current"]["data_version"]
    for item in response["suggested_patches"]:
        assert item["patch"] == results[item["title"]]["patch"]
    assert "lost" in response["change_my_mind"]
    assert len(response["improvements"]) == 3
    for item in response["improvements"]:
        assert item["title"] and item["reason"]
        assert Plan(**(s["plan"] | item["patch"])).model_dump() != s["plan"]


@pytest.mark.parametrize("side", ["buy", "sell"])
def test_stress_includes_flat_and_rounds_each_scenario(side):
    response = challenge.stress(strategy(side=side, amount="33.33"), {}, BODY)
    scenarios = {r["change_pct"]: r for r in response["scenarios"]}
    assert sorted(scenarios) == [-50, -30, -20, -10, 0, 10, 20, 30]
    assert scenarios[0]["profit_loss"] == scenarios[0]["half_allocation"] == "0.00"
    assert scenarios[-50]["profit_loss"] == ("-16.67" if side == "buy" else "16.67")
    assert scenarios[-50]["half_allocation"] == ("-8.33" if side == "buy" else "8.33")
    assert response["suggested_patches"][0]["patch"]["amount"] == "16.67"


def test_watch_never_offers_noop_or_claims_profit(fixture_history):
    s = strategy(mode="Watch")
    res = challenge.compare(s, {}, BODY)
    assert "Watch holds cash" in res["change_my_mind"]
    assert res["comparisons"]["Cash"]["patch"] == {}
    assert res["improvements"] and all(
        Plan(**(s["plan"] | item["patch"])).mode == "Watch"
        for item in res["improvements"]
    )
    assert not challenge.stress(s, {}, BODY)["suggested_patches"]
    assert all(
        view["suggested_patch"] is None
        for view in challenge.council(s, {}, BODY, None)["views"]
    )


def test_council_respects_floor_and_tighter_stops(fixture_history):
    series, _ = fixture_history
    s = strategy(mode="Testnet", amount="15.00", stop_pct=2)
    history = replay(Plan(**s["plan"]), 30, END, series)
    profile = {"investor": "Jim Simons"}
    res = challenge.council(s, profile, BODY, history)
    views = res["views"]
    assert views[0]["investor"] == "Jim Simons" and "bars" in views[0]["review"]
    assert profile == {"investor": "Jim Simons"}
    assert {v["investor"]: v["suggested_patch"] for v in views} == {
        "Jim Simons": None,
        "Warren Buffett": {"mode": "Watch"},
        "Ray Dalio": None,
    }
    assert challenge.stress(s, {}, BODY)["suggested_patches"] == []


def test_no_fill_is_not_evidence_of_safety(fixture_history):
    s = strategy(entry={"op": "drop", "value": 99.5}, stop_pct=3, amount="1")
    result = challenge.compare(s, {}, BODY)
    assert "no fills" in result["change_my_mind"]
    assert Decimal(result["comparisons"]["Current"]["profit_loss"]) == 0
    assert result["comparisons"]["Deeper pullback"]["patch"]["entry"]["value"] > 99.5
    assert [x["patch"] for x in result["improvements"]] == [{"mode": "Watch"}]
