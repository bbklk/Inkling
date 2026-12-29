"""Topic and method isolation in local analysis and the model's instructions."""

import pytest

from inkling.personas import SKILLS, assessment, guidance, relevant_note

CASES = [
    ("AI is a bubble", "QQQ", "AI revenue growth"),
    ("Anthropic is overvalued", "AMZN", "Enterprise renewal rate"),
    ("I'm nervous about the market", "SPY", "Cash reserve"),
    ("Buy $20 of ETH", "ETH", "Funding rate"),
    ("以太坊接飞刀", "ETH", "Funding rate"),
    ("生物制药会增长", "XBI", "Clinical trial milestones"),
    ("Interest rates will fall", "TLT", "Real yields"),
    ("AI needs more electricity", "XLU", "Contracted power demand"),
]


@pytest.mark.parametrize("name", list(SKILLS))
def test_research_tracks_the_subject_across_ideas_and_explanations(name):
    profile = {"investor": name}
    assert "biotech" not in guidance(profile).lower()
    for text, symbol, indicator in CASES:
        idea = {"text": text}
        strategy = {
            "original_idea": text,
            "status": "READY",
            "version": 1,
            "plan": {
                "mode": "Simulation",
                "symbol": symbol,
                "side": "buy",
                "amount": "20",
                "exit_minutes": 5,
            },
        }
        report = assessment(profile, idea=idea)
        explanation = assessment(profile, strategy=strategy, fills=[])
        prompt = guidance(profile, strategy=strategy)
        assert indicator in report["indicators"] == explanation["indicators"]
        assert indicator in prompt
        assert "0 Simulation fills" in explanation["summary"]
        assert report["question"].endswith("?")
        assert report["counterargument"].endswith(".")
        if symbol != "XBI":
            output = str((report, explanation, prompt)).lower()
            for word in ("patient", "biotech", "treatment", "clinical trial"):
                # The Patient Owner is Buffett's method name.
                assert word not in output.replace("the patient owner", "")


def test_portfolio_summary_and_note_context():
    idea = {
        "text": "How exposed am I?",
        "portfolio_context": {"summary": "Two simulation positions."},
    }
    assert assessment({}, idea=idea) is None
    report = assessment({"investor": "Ray Dalio"}, idea=idea)
    assert report["summary"].startswith("Two simulation positions.")
    assert "Cash reserve" in report["indicators"]
    assert not relevant_note("What do biotech fund flows suggest?", idea=idea)
    assert relevant_note("How much is at risk?", idea=idea)
    assert relevant_note("Clinical trial delay.", idea={"text": "Biotech"})
    assert not relevant_note(
        "Cost per treatment", strategy={"original_idea": "AI bubble"}
    )
