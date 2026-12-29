"""The fictional profiles are reproducible fixtures, independent of account data."""

import re
from decimal import Decimal

import pytest

from inkling import community
from inkling.community_seeds import SEEDS, seed_fields

DAY = 86400
LAUNCH = 20000 * DAY

# A seed must keep its original title even if two examples share a symbol.
_EXPECTED = (
    ("Buy the Panic", "EmberGauge"),
    ("Robots Need Power", "CopperOrchard"),
    ("Ethereum on Sale", "MintCoupon"),
    ("Grandma’s Portfolio", "AcornLedger"),
    ("The Gold Bug", "OchreCompass"),
    ("Bitcoin After Midnight", "MidnightKite"),
    ("The Biotech Believer", "PetriBloom"),
    ("Monday Blues", "RainyBell"),
    ("Follow the Volume", "TidalPrint"),
    ("The AI Skeptic", "PrismMargin"),
    ("Boring Is Beautiful", "QuietQuarter"),
    ("Catch the Bounce", "CoilWatch"),
    ("The Quiet Breakout", "FernSignal"),
    ("Buy the Winners", "SiliconTrail"),
    ("Oil Shock", "FurnaceMap"),
    ("The Dollar Bet", "NorthingNote"),
    ("Fear and Greed", "CoralMeter"),
    ("The Mean Machine", "PendulumDesk"),
    ("Slow and Steady", "MossSteps"),
    ("The Weekend Trader", "FridayGlider"),
)


def _luminance(color):
    assert re.fullmatch("#[0-9A-F]{6}", color)

    def linear(i):
        v = int(color[i : i + 2], 16) / 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)


def test_creator_identity_and_visuals():
    assert len(SEEDS) == len(community.DEMO) == len(_EXPECTED) == 20
    posts = [seed_fields(i, LAUNCH, launch_day=LAUNCH) for i in range(20)]
    for i, post in enumerate(posts):
        profile = post["creator_profile"]
        assert post["creator"] == profile["username"] == SEEDS[i].username
        assert (community.DEMO[i][0], post["creator"]) == _EXPECTED[i]
        assert post["id"] == f"demo-{i}"
        assert post["demo"] and post["simulated_activity"]
        label = post["activity_label"].lower()
        assert "fictional" in label and "simulated" in label
        assert 30 * DAY <= LAUNCH - post["created_at"] < 90 * DAY
        assert re.fullmatch("[A-Za-z]{3,24}", post["creator"])
        assert 20 < len(profile["bio"]) <= 160
        avatar = profile["avatar"]
        assert re.fullmatch("[A-Z]{2}", avatar["initials"])
        ink = _luminance(avatar["color"])
        paper = _luminance(avatar["background"])
        assert (paper + 0.05) / (ink + 0.05) >= 4.5
    assert len({post["created_at"] for post in posts}) == 20
    for key in ("username", "personality", "bio", "motif"):
        assert len({getattr(seed, key).casefold() for seed in SEEDS}) == 20


@pytest.mark.parametrize("i", range(20))
def test_fees_follow_allocations_and_elapsed_time(i):
    seed = SEEDS[i]
    snapshot = seed_fields(i, LAUNCH, launch_day=LAUNCH)
    created = snapshot["created_at"]
    assert snapshot["follower_count"] == seed.followers > 0
    assert snapshot["remix_count"] == seed.remixes > 0
    assert 0 < Decimal(snapshot["fee_pct"]) <= 5
    assert Decimal(snapshot["following_amount"]) == seed.followers * seed.average_usd
    previous = Decimal(0)
    expected = Decimal(0)
    for day in (1, 7, 21):
        joined = created + DAY * day
        observed = seed_fields(i, joined, launch_day=LAUNCH)
        current = Decimal(observed["following_amount"])
        assert current > previous
        expected += community.fee(
            current - previous, snapshot["fee_pct"], LAUNCH - joined
        )
        previous = current
    assert previous == Decimal(snapshot["following_amount"])
    assert snapshot["creator_earnings"] == community.cents(expected)
    annual = seed_fields(i, LAUNCH + 365 * DAY, launch_day=LAUNCH)
    assert annual["activity_as_of"] == LAUNCH + 365 * DAY
    assert annual["created_at"] == created
    assert annual["creator_earnings"] == community.cents(
        expected + previous * Decimal(snapshot["fee_pct"]) / 100
    )
    assert seed_fields(i, LAUNCH, launch_day=LAUNCH) == snapshot


def test_no_shared_mutable_profile_or_prelaunch_activity():
    snapshot = seed_fields(0, LAUNCH, launch_day=LAUNCH)
    snapshot["creator_profile"]["avatar"]["color"] = "changed"
    original = seed_fields(0, snapshot["created_at"], launch_day=LAUNCH)
    assert original["creator_profile"]["avatar"]["color"] != "changed"
    assert original["follower_count"] == original["remix_count"] == 0
    assert original["following_amount"] == original["creator_earnings"] == "0.00"
    for invalid in (-1, len(SEEDS)):
        with pytest.raises(IndexError):
            seed_fields(invalid, LAUNCH, launch_day=LAUNCH)
    with pytest.raises(ValueError, match="midnight"):
        seed_fields(0, LAUNCH, launch_day=LAUNCH + 1)
