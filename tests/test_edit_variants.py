"""All requested clauses must survive the plan's JSON number representation."""

from copy import deepcopy

import pytest

from inkling import edits, planner
from inkling.rules import Plan


@pytest.fixture
def original(monkeypatch):
    monkeypatch.setattr(planner, "structured", lambda *_: None)
    return Plan(
        symbol="ETH",
        amount="100",
        entry={"op": "drop", "value": 3},
        basis="instruction",
        reference="2500",
        reference_time=100000,
        expires_at=172800,
        stop_pct=3,
        exit_minutes=5,
    ).model_dump()


@pytest.mark.parametrize(
    "words,expected",
    [
        ("把金额减半，把跌幅增加两个百分点，其他条件保持不变。", 5),
        ("把金额减半，然后把跌幅增加两个百分点。", 5),
        ("把金额减半，再把跌幅加深 2 个 百分点，其余参数不变。", 5),
        ("把金额减半并且把跌幅提高２个百分点", 5),
        ("将触发跌幅下调0.5个百分点，然后把金额减半", 2.5),
        ("Halve the amount, then increase the drop by two percentage points.", 5),
        (
            "Cut the budget in half and then lower the dip threshold by 0.1 percentage points, keeping everything else unchanged.",
            2.9,
        ),
        ("Raise the drop by 1.25 percentage points; and halve the amount.", 4.25),
    ],
)
def test_both_changes_survive_without_touching_stop_or_reference(
    original, words, expected
):
    before = deepcopy(original)
    changes, source = edits.amend(original, words)
    assert source == "Rules"
    assert changes == {"amount": "50", "entry": before["entry"] | {"value": expected}}
    assert original == before


@pytest.mark.parametrize(
    "words",
    [
        "把金额减半，跌幅增加0.00000000000000001个百分点",
        "把金额减半，跌幅增加2.000000000000000001个百分点",
        "把金额减半，跌幅减少0." + "0" * 340 + "1个百分点",
        "Halve the amount then increase the drop by 0.0000000000000001 percentage points",
        "把金额减半，然后不要调整跌幅",
        "不要把金额减半，再把跌幅提高两个百分点",
        "把金额减半，再把止损提高两个百分点",
        "把金额减半，把跌幅增加2%",
        "把金额减半，然后降低跌幅到2个百分点",
        "Halve the amount, then do not increase the drop by two percentage points",
        "Don't halve the amount and then increase the drop by two percentage points",
        "Halve the amount then double the amount",
    ],
)
def test_failed_second_clause_never_produces_a_partial_patch(
    original, words, monkeypatch
):
    before = deepcopy(original)
    monkeypatch.setattr(
        planner, "structured", lambda *_: pytest.fail("Invalid edit reached model")
    )
    with pytest.raises(ValueError):
        edits.amend(original, words)
    assert original == before


def test_verified_model_supplies_the_final_patch(original, monkeypatch):
    proposal = edits.Amendment(
        amount_action="halve", drop_change_pp=2, unsupported=False
    )
    monkeypatch.setattr(planner, "structured", lambda *_: proposal)
    patch = edits._patch
    seen = []

    def track(plan, change):
        seen.append(change)
        return patch(plan, change)

    monkeypatch.setattr(edits, "_patch", track)
    changes, source = edits.amend(original, "把金额减半，然后把跌幅增加两个百分点。")
    assert source == "Agno" and seen[-1] is proposal
    assert changes["amount"] == "50" and changes["entry"]["value"] == 5
