"""Fictional creator profiles and simulated activity for the original demo IDs.

No accounts, subscriptions or ledger entries are created by these fixtures.
"""

from decimal import ROUND_HALF_UP, Decimal
from typing import Literal, NamedTuple, TypedDict

_DAY = 86_400
_LABEL = (
    "Fictional creator. Followers, allocations, remixes and fee earnings are simulated."
)


class Avatar(TypedDict):
    initials: str
    color: str
    background: str
    motif: str


class CreatorProfile(TypedDict):
    username: str
    personality: str
    bio: str
    avatar: Avatar


class SeedFields(TypedDict):
    id: str
    creator: str
    demo: Literal[True]
    created_at: int
    fee_pct: str
    follower_count: int
    following_amount: str
    remix_count: int
    creator_earnings: str
    creator_profile: CreatorProfile
    simulated_activity: Literal[True]
    activity_label: str
    activity_as_of: int


class Seed(NamedTuple):
    username: str
    personality: str
    bio: str
    motif: str
    palette: str
    days_before_launch: int
    minute_utc: int
    fee_pct: str
    followers: int
    average_usd: int
    remixes: int


# Foreground and background pairs also work when the motif is unavailable.
_PALETTES = {
    "pine": ("#174936", "#D7EBDD"),
    "rust": ("#7A3020", "#F9DFCF"),
    "indigo": ("#393872", "#E1E1FB"),
    "lake": ("#134C66", "#D6ECF5"),
    "plum": ("#6C3059", "#F5DDEF"),
    "ochre": ("#654309", "#FBE9BA"),
    "olive": ("#414E1E", "#E7EDCA"),
    "slate": ("#303E51", "#E0E8ED"),
}

# Position is the public demo-N identifier. Keep this order aligned with DEMO.
SEEDS = (
    Seed(
        "EmberGauge",
        "Contrarian",
        "I keep a chart of every ETH panic I wanted to buy. RSI gives me a line to test against my nerves.",
        "pulse",
        "rust",
        76,
        853,
        "1.25",
        147,
        340,
        34,
    ),
    Seed(
        "CopperOrchard",
        "Infrastructure investor",
        "I follow power lines from data centers back to utilities. I use XLU to test the idea across the industry.",
        "spark",
        "ochre",
        54,
        1016,
        "0.85",
        96,
        725,
        17,
    ),
    Seed(
        "MintCoupon",
        "Price-sensitive buyer",
        "I used to chase every red candle. Now I mark the ETH daily open and wait for a three percent discount.",
        "tag",
        "pine",
        84,
        275,
        "1",
        238,
        265,
        62,
    ),
    Seed(
        "AcornLedger",
        "Long-term indexer",
        "My first investment notebook belonged to my grandmother. I use a simple SPY position as my yardstick.",
        "oak",
        "olive",
        89,
        608,
        "0.50",
        189,
        1150,
        22,
    ),
    Seed(
        "OchreCompass",
        "Defensive trend follower",
        "I track gold when inflation makes headlines. A moving average helps me separate a lasting move from a loud day.",
        "sun",
        "ochre",
        62,
        590,
        "0.75",
        84,
        880,
        16,
    ),
    Seed(
        "MidnightKite",
        "Overnight observer",
        "I read Bitcoin charts after my late shift. An immediate entry gives me a baseline for testing my timing.",
        "moon",
        "indigo",
        34,
        43,
        "1",
        26,
        190,
        9,
    ),
    Seed(
        "PetriBloom",
        "Biotech generalist",
        "I keep a calendar of clinical readouts. I use XBI to explore how the whole sector responds to new evidence.",
        "helix",
        "plum",
        70,
        782,
        "1.15",
        73,
        510,
        18,
    ),
    Seed(
        "RainyBell",
        "Dip buyer",
        "A rough Monday got me curious about opening prices. I now check one percent SPY dips on every trading day.",
        "cloud",
        "slate",
        42,
        914,
        "0.65",
        39,
        460,
        14,
    ),
    Seed(
        "TidalPrint",
        "Volume analyst",
        "I log unusual Bitcoin activity before reading the news. My starting signal is twice the recent average volume.",
        "wave",
        "lake",
        73,
        1112,
        "1.50",
        132,
        385,
        55,
    ),
    Seed(
        "PrismMargin",
        "Valuation skeptic",
        "I collect bold AI forecasts and look for cracks in the assumptions. A simulated QQQ short tests the broader downside.",
        "prism",
        "plum",
        59,
        885,
        "1.25",
        117,
        305,
        41,
    ),
    Seed(
        "QuietQuarter",
        "Habitual saver",
        "I split my SPY budget into four weekly purchases. I check the calendar before I check the price.",
        "calendar",
        "pine",
        86,
        972,
        "0.40",
        264,
        970,
        48,
    ),
    Seed(
        "CoilWatch",
        "Rebound trader",
        "I wait for ETH to bounce off a recent low. My notebook tracks how often an early recovery fades.",
        "spring",
        "rust",
        47,
        401,
        "1.10",
        61,
        225,
        28,
    ),
    Seed(
        "FernSignal",
        "Breakout researcher",
        "I study the quieter stretches in biotech funds. I mark when IBB finally clears its recent highs.",
        "leaf",
        "olive",
        37,
        969,
        "0.90",
        24,
        520,
        8,
    ),
    Seed(
        "SiliconTrail",
        "Momentum investor",
        "I follow chip supply cycles through SMH. I use its moving average to decide when to study a trend more closely.",
        "chip",
        "lake",
        81,
        1254,
        "1.20",
        171,
        630,
        39,
    ),
    Seed(
        "FurnaceMap",
        "Energy cycle watcher",
        "I map oil supply disruptions in a paper journal. XLE lets me compare those stories with a basket of energy stocks.",
        "flame",
        "rust",
        50,
        1128,
        "0.95",
        56,
        670,
        11,
    ),
    Seed(
        "NorthingNote",
        "Currency researcher",
        "I keep a diary of central bank meetings. I track UUP to see how my dollar thesis holds up between announcements.",
        "compass",
        "slate",
        31,
        741,
        "0.60",
        18,
        810,
        4,
    ),
    Seed(
        "CoralMeter",
        "Sentiment observer",
        "I watch for ETH momentum to recover after a selloff. I mark the crossing back above 30 on my RSI chart.",
        "heart",
        "plum",
        65,
        1372,
        "1",
        92,
        285,
        31,
    ),
    Seed(
        "PendulumDesk",
        "Mean reversion researcher",
        "I test one simple question about Bitcoin. How often does a five percent dip from the daily open reverse?",
        "pendulum",
        "indigo",
        78,
        341,
        "1.35",
        108,
        425,
        49,
    ),
    Seed(
        "MossSteps",
        "Cautious allocator",
        "I follow the broad market one close at a time. I wait for SPY to clear its average before taking a position.",
        "steps",
        "pine",
        56,
        1267,
        "0.55",
        126,
        1050,
        19,
    ),
    Seed(
        "FridayGlider",
        "Calendar experimenter",
        "I set aside Friday evenings for my ETH journal. I compare Friday signals with entries on ordinary weekdays.",
        "kite",
        "lake",
        39,
        1186,
        "0.80",
        33,
        215,
        13,
    ),
)


def seed_fields(i: int, as_of: int, *, launch_day: int) -> SeedFields:
    """Build one fictional post's metadata for a UTC epoch-second snapshot.

    launch_day is the persisted UTC midnight when the platform first enabled
    these examples. Subsequent snapshots accrue fees without moving the post.
    """
    if not 0 <= i < len(SEEDS):
        raise IndexError("Unknown demo creator")
    if launch_day % _DAY:
        raise ValueError("launch_day must be midnight UTC")
    seed = SEEDS[i]
    created = launch_day - seed.days_before_launch * _DAY + seed.minute_utc * 60
    age = max(0, as_of - created)

    # Model three cohorts joining on days 1, 7 and 21. Fees use the same
    # simple annual rate as a community subscription, with no profit share.
    early, middle = seed.followers // 5, seed.followers // 2
    cohorts = ((1, early), (7, middle), (21, seed.followers - early - middle))
    followers = 0
    dollar_seconds = 0
    for day, count in cohorts:
        elapsed = age - day * _DAY
        if elapsed >= 0:
            followers += count
            dollar_seconds += elapsed * count * seed.average_usd
    earned = Decimal(dollar_seconds) * Decimal(seed.fee_pct) / (365 * _DAY * 100)
    ink, paper = _PALETTES[seed.palette]
    return {
        "id": f"demo-{i}",
        "creator": seed.username,
        "demo": True,
        "created_at": created,
        "fee_pct": seed.fee_pct,
        "follower_count": followers,
        "following_amount": f"{followers * seed.average_usd}.00",
        "remix_count": seed.remixes * min(age, 21 * _DAY) // (21 * _DAY),
        "creator_earnings": str(
            earned.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        ),
        "creator_profile": {
            "username": seed.username,
            "personality": seed.personality,
            "bio": seed.bio,
            "avatar": {
                "initials": "".join(c for c in seed.username if c.isupper()),
                "color": ink,
                "background": paper,
                "motif": seed.motif,
            },
        },
        "simulated_activity": True,
        "activity_label": _LABEL,
        "activity_as_of": as_of,
    }
