from decimal import ROUND_HALF_UP
from decimal import Decimal as D
from functools import lru_cache

from fastapi import APIRouter, HTTPException
from pydantic import Field
from sqlalchemy import select

from .auth import DB, User
from .db import get, put, record, rows, uid
from .history import DAY, replay
from .market import now
from .research import brief
from .rules import Plan
from .schema1 import tables, users
from .strategies import RequestId, Revision, current, lock_user, save

router = APIRouter(prefix="/api")


class Publish(Revision):
    title: str = Field(min_length=1, max_length=70)
    thesis: str = Field(min_length=1, max_length=240)
    fee_pct: str = Field(default="1", pattern=r"^(?:[0-4](?:\.\d{1,2})?|5(?:\.00?)?)$")


class Join(RequestId):
    amount: str = Field(pattern=r"^[1-9]\d{0,3}(\.\d{1,2})?$")
    confirmed_version: int


class Remix(RequestId):
    amount: str | None = None


def fee(amount, rate, seconds):
    return D(amount) * D(rate) * max(seconds, 0) / D(365 * DAY * 100)


def cents(value):
    return str(D(value).quantize(D(".01"), rounding=ROUND_HALF_UP))


def public_post(db, id):
    t = tables["community_posts"]
    post = db.scalar(select(t.c.body).where(t.c.id == id))
    if not post:
        raise HTTPException(404, "Post not found")
    return post


@router.post("/community/publish")
def publish(body: Publish, user: User, db: DB):
    s = current(db, user, body.strategy_id, body)
    result = get(
        db, "backtest_runs", user, f"{body.strategy_id}:{body.version}:30", None
    )
    if not result:
        raise HTTPException(409, "Run a 30-day replay first")
    name = db.scalar(select(users.c.username).where(users.c.id == user))
    id = uid()
    post = dict(
        id=id,
        creator=name,
        title=body.title,
        thesis=body.thesis,
        created_at=now(),
        version=body.version,
        fee_pct=body.fee_pct,
        plan=s["plan"],
        demo=False,
        replay={
            k: result[k]
            for k in [
                "total_return_pct",
                "max_drawdown_pct",
                "source",
                "start",
                "end",
                "trade_count",
            ]
        },
    )
    db.execute(
        tables["community_posts"]
        .insert()
        .values(id=id, key=id, user_id=user, time=now(), body=post)
    )
    return post


def copy(db, user, id, amount):
    post = public_post(db, id)
    data = post["plan"] | dict(
        mode="Simulation",
        expires_at=None,
        reference=None,
        reference_time=None,
        basis="utc_open",
    )
    if amount is not None:
        data["amount"] = amount
    if not str(data["amount"]).replace(".", "", 1).isdigit():
        raise HTTPException(422, "Invalid amount")
    try:
        plan = Plan(**data)
    except ValueError:
        raise HTTPException(422, "Check amount") from None
    s = save(
        db,
        user,
        post["thesis"],
        post["title"],
        "Based on "
        + post["creator"]
        + ". New simulation uses UTC open and no original deadline.",
        plan,
    )
    put(
        db,
        "remixes",
        user,
        s["strategy_id"],
        dict(source=id, strategy_id=s["strategy_id"]),
    )
    return s


@router.post("/community/{id}/remix")
def remix(id: str, body: Remix, user: User, db: DB):
    return copy(db, user, id, body.amount)


@router.post("/community/{id}/join")
def join(id: str, body: Join, user: User, db: DB):
    lock_user(db, user)
    post = public_post(db, id)
    t = tables["community_posts"]
    creator = db.scalar(select(t.c.user_id).where(t.c.id == id))
    if creator == user or body.confirmed_version != post["version"]:
        raise HTTPException(409, "Select another public version")
    existing = get(db, "subscriptions", user, id, None)
    if existing:
        return existing
    total = sum(D(x["amount"]) for x in rows(db, "subscriptions", user, limit=None))
    if total + D(body.amount) > 10000:
        raise HTTPException(409, "Following budget exceeded")
    s = copy(db, user, id, body.amount)
    start = now()
    sub = dict(
        post_id=id,
        strategy_id=s["strategy_id"],
        amount=body.amount,
        fee_pct=post["fee_pct"],
        started_at=start,
        mode="Simulation",
        status="FOLLOWING",
        activation_required=True,
    )
    put(db, "subscriptions", user, id, sub, create=True)
    put(
        db,
        "fee_ledger",
        creator,
        uid(),
        dict(
            **sub,
            follower=db.scalar(select(users.c.username).where(users.c.id == user)),
        ),
        create=True,
    )
    record(db, creator, "FOLLOWED", post_id=id, amount=body.amount)
    return sub


@router.get("/creator/earnings")
def earnings(user: User, db: DB):
    result = []
    total = D(0)
    aum = D(0)
    daily = D(0)
    ts = now()
    for r in rows(db, "fee_ledger", user, limit=None):
        active = ts - r["started_at"]
        amount = fee(r["amount"], r["fee_pct"], active)
        total += amount
        aum += D(r["amount"])
        daily += fee(r["amount"], r["fee_pct"], min(active, ts % DAY))
        result.append(
            dict(
                post_id=r["post_id"],
                follower=r["follower"],
                active_seconds=active,
                amount=r["amount"],
                rate_pct=r["fee_pct"],
                accrued=str(amount),
            )
        )
    return dict(
        mode="Simulation",
        as_of=ts,
        accrued=cents(total),
        today=cents(daily),
        aum=cents(aum),
        followers=len({x["follower"] for x in result}),
        entries=result,
    )


DEMO = [
    ("Buy the Panic", "ETH", "rsi_below", 30),
    ("Robots Need Power", "XLU", "now", 0),
    ("Ethereum on Sale", "ETH", "drop", 3),
    ("Grandma’s Portfolio", "SPY", "now", 0),
    ("The Gold Bug", "GLD", "above_sma", 0),
    ("Bitcoin After Midnight", "BTC", "now", 0),
    ("The Biotech Believer", "XBI", "now", 0),
    ("Monday Blues", "SPY", "drop", 1),
    ("Follow the Volume", "BTC", "volume", 2),
    ("The AI Skeptic", "QQQ", "now", 0),
    ("Boring Is Beautiful", "SPY", "now", 0),
    ("Catch the Bounce", "ETH", "bounce", 3),
    ("The Quiet Breakout", "IBB", "breakout", 0),
    ("Buy the Winners", "SMH", "above_sma", 0),
    ("Oil Shock", "XLE", "now", 0),
    ("The Dollar Bet", "UUP", "now", 0),
    ("Fear and Greed", "ETH", "rsi_recovery", 30),
    ("The Mean Machine", "BTC", "drop", 5),
    ("Slow and Steady", "SPY", "above_sma", 0),
    ("The Weekend Trader", "ETH", "friday", 0),
]


@lru_cache(maxsize=2)
def demo_posts(end):
    posts = []
    for i, (title, symbol, op, value) in enumerate(DEMO):
        plan = Plan(
            symbol=symbol,
            entry=dict(op=op, value=value),
            amount="100",
            side="sell" if i == 9 else "buy",
            exit_minutes=43200,
            installments=4 if i == 10 else 1,
        )
        posts.append(
            dict(
                id="demo-" + str(i),
                creator=("Alex" if i % 2 == 0 else "Sam") + f" {i % 12 + 1:02d}",
                title=title,
                plan=plan.model_dump(),
                demo=True,
                version=1,
                fee_pct="1",
                created_at=end,
            )
        )
    return posts


@router.get("/discover")
def discover(user: User, db: DB):
    return dict(
        posts=rows(db, "community_posts") + demo_posts(now() // DAY * DAY),
        following=rows(db, "subscriptions", user),
    )


@router.get("/community/{id}")
def detail(id: str, user: User, db: DB):
    if id.startswith("demo-"):
        post = next((p for p in demo_posts(now() // DAY * DAY) if p["id"] == id), None)
        if not post:
            raise HTTPException(404, "No example")
    else:
        post = public_post(db, id)
    return dict(post=post, backtest=replay(Plan(**post["plan"])))


@router.get("/me/brief")
def news(user: User, db: DB):
    return dict(news=brief(rows(db, "ideas", user)))
