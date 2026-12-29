from concurrent.futures import ThreadPoolExecutor, wait
from decimal import ROUND_HALF_UP
from decimal import Decimal as D
from functools import lru_cache
from threading import Lock

from fastapi import APIRouter, HTTPException
from pydantic import Field
from sqlalchemy import Numeric, cast, func, select

from . import account_contracts as ac
from .auth import DB, User
from .community_seeds import seed_fields
from .db import get, put, record, rows, uid
from .history import DAY, MarketDataProvider, replay
from .market import now
from .research import brief
from .rules import Plan
from .schema1 import community_catalog, tables, users
from .strategies import RequestId, Revision, current, save

router = APIRouter(prefix="/api")


class Publish(Revision):
    title: str = Field(min_length=1, max_length=70)
    thesis: str = Field(min_length=1, max_length=240)
    fee_pct: str = Field(
        default="1", pattern=r"^(?:[0-4](?:\.[0-9]{1,2})?|5(?:\.00?)?)$"
    )


class Join(RequestId):
    amount: str = Field(pattern=r"^[1-9][0-9]{0,3}(\.[0-9]{1,2})?$")
    confirmed_version: int


class Remix(RequestId):
    amount: str | None = Field(
        default=None, pattern=r"^[1-9][0-9]{0,3}(\.[0-9]{1,2})?$"
    )


def fee(amount, rate, seconds):
    return D(amount) * D(rate) * max(seconds, 0) / D(365 * DAY * 100)


def cents(value):
    return str(D(value).quantize(D(".01"), rounding=ROUND_HALF_UP))


def summary(result, amount):
    fields = (
        "total_return_pct",
        "max_drawdown_pct",
        "source",
        "data_version",
        "start",
        "end",
        "trigger_days",
        "trade_count",
        "profit_loss",
        "initial_capital",
        "benchmark_return_pct",
    )
    if result.get("allocation_return_pct") is not None:
        return {
            key: result.get(key)
            for key in (
                *fields,
                *ac.ReplayInterpretation.model_fields,
                "allocation_return_pct",
                "replay_version",
                "fees",
                "slippage",
                "closed_trade_count",
            )
        }
    return {key: result.get(key) for key in fields} | {
        "allocation_return_pct": (
            round(float(100 * D(result["profit_loss"]) / D(amount)), 6)
            if result.get("profit_loss") is not None
            else None
        )
    }


def once(db, user, action, body, perform, post_id=None):
    """Serialize one owner's writes, including the first receipt for a new key."""
    if db.get_bind().dialect.name == "sqlite":
        # SQLite ignores SELECT FOR UPDATE. Acquire its write lock before reading.
        db.execute(
            users.update().where(users.c.id == user).values(username=users.c.username)
        )
    else:
        # FOR NO KEY UPDATE allows concurrent FK references to a creator.
        db.scalar(
            select(users.c.id).where(users.c.id == user).with_for_update(key_share=True)
        )
    key = f"community:{action}:{body.request_id}"
    request = {"post_id": post_id, "body": body.model_dump()}
    prior = get(db, "creator_statistics", user, key, None)
    if prior:
        if prior["request"] != request:
            raise HTTPException(409, "Request ID already used with different details")
        return prior["response"]
    response = perform()
    put(
        db,
        "creator_statistics",
        user,
        key,
        {"request": request, "response": response},
        create=True,
    )
    return response


def launch_day(db, end):
    """Anchor creation dates once, including on concurrent first visits."""
    table = community_catalog
    catalog = "community-v1"
    query = select(table.c.launch_day).where(table.c.catalog == catalog)
    original = db.scalar(query)
    if original is not None:
        return original
    if db.get_bind().dialect.name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert
    else:
        from sqlalchemy.dialects.sqlite import insert
    db.execute(
        insert(table)
        .values(catalog=catalog, launch_day=end)
        .on_conflict_do_nothing(index_elements=[table.c.catalog])
    )
    return db.scalar(query)


def lookup(db, id, *, lock=False, include_hidden=False, end=None):
    if id.startswith("demo-"):
        # Immutable catalog entries do not have a registered owner. They can
        # only be copied into the caller's own simulation workspace.
        if end is None:
            end = now() // DAY * DAY
        post = next(
            (p for p in demo_posts(end, launch_day(db, end)) if p["id"] == id), None
        )
        if post is None:
            raise HTTPException(404, "Post not found")
        return None, post
    t = tables["community_posts"]
    q = select(t.c.user_id, t.c.body).where(t.c.id == id)
    row = db.execute(q.with_for_update() if lock else q).first()
    if not row or (not include_hidden and not row.body.get("published", True)):
        raise HTTPException(404, "Post not found")
    return row.user_id, row.body


def theme(plan):
    return {
        "ETH": "Crypto",
        "BTC": "Crypto",
        "SPY": "Broad market",
        "XBI": "Biotech",
        "IBB": "Biotech",
        "VRTX": "Biotech",
        "REGN": "Biotech",
        "QQQ": "Technology",
        "AMZN": "Technology",
        "GOOGL": "Technology",
        "SMH": "Semiconductors",
        "GLD": "Gold",
        "XLU": "Utilities",
        "XLE": "Energy",
        "UUP": "Currencies",
        "TLT": "Bonds",
    }[plan["symbol"]]


def decorate(db, records, user):
    """Expose aggregates, never subscription identities or private copy IDs."""
    ids = [post["id"] for _, post in records]
    if not ids:
        return []
    s = tables["subscriptions"].c
    totals = {
        key: (count, cents(amount))
        for key, count, amount in db.execute(
            select(
                s.key,
                func.count(),
                func.sum(cast(s.body["amount"].as_string(), Numeric(18, 2))),
            )
            .where(s.key.in_(ids), s.body["status"].as_string() == "FOLLOWING")
            .group_by(s.key)
        )
    }
    r = tables["remixes"].c
    source = r.body["source"].as_string()
    # Earlier releases also wrote a remix on join. Its copy ID lives in the
    # fee ledger even after the follower has left and rejoined.
    ledger = tables["fee_ledger"].c
    joins = select(ledger.body["strategy_id"].as_string()).where(
        ledger.body["post_id"].as_string().in_(ids)
    )
    remixes = dict(
        db.execute(
            select(source, func.count())
            .where(source.in_(ids), r.key.not_in(joins))
            .group_by(source)
        ).all()
    )
    posts = []
    for creator, post in records:
        id = post["id"]
        count, amount = totals.get(id, (0, "0.00"))
        registered = dict(
            follower_count=count,
            following_amount=amount,
            remix_count=remixes.get(id, 0),
        )
        common = dict(
            registered_activity=registered,
            is_owner=creator == user,
            published=post.get("published", True),
            strategy_id=post.get("strategy_id"),
            theme=theme(post["plan"]),
        )
        if post["demo"]:
            # Never mutate cached catalog records or combine the two audiences.
            posts.append(post | common)
        else:
            posts.append(
                post
                | common
                | registered
                | dict(
                    simulated_activity=False,
                    activity_label="Registered users · simulated allocations",
                    replay=summary(post["replay"], post["plan"]["amount"]),
                )
            )
    return posts


@router.post("/community/publish", responses={200: {"model": ac.PublishedPost}})
def publish(body: Publish, user: User, db: DB):
    def create():
        s = current(db, user, body.strategy_id, body)
        result = get(
            db, "backtest_runs", user, f"{body.strategy_id}:{body.version}:30", None
        )
        if not result:
            raise HTTPException(409, "Run a 30-day replay first")
        if not body.title.strip() or not body.thesis.strip():
            raise HTTPException(422, "Enter a title and thesis")
        name = db.scalar(select(users.c.username).where(users.c.id == user))
        id = uid()
        post = {
            "id": id,
            "creator": name,
            "title": body.title.strip(),
            "thesis": body.thesis.strip(),
            "created_at": now(),
            "strategy_id": body.strategy_id,
            "version": body.version,
            "fee_pct": body.fee_pct,
            "plan": s["plan"],
            "demo": False,
            "published": True,
            "replay": summary(result, s["plan"]["amount"]),
        }
        db.execute(
            tables["community_posts"]
            .insert()
            .values(id=id, key=id, user_id=user, time=post["created_at"], body=post)
        )
        return id

    id = once(db, user, "publish", body, create)
    return decorate(db, [lookup(db, id, include_hidden=True)], user)[0]


@router.post("/community/{id}/unpublish", responses={200: {"model": ac.PublishedPost}})
def unpublish(id: str, body: RequestId, user: User, db: DB):
    def withdraw():
        creator, post = lookup(db, id, lock=True, include_hidden=True)
        if creator != user:
            raise HTTPException(404, "Post not found")
        if post.get("published", True):
            put(db, "community_posts", user, id, post | {"published": False})
        return id

    once(db, user, "unpublish", body, withdraw, id)
    return decorate(db, [lookup(db, id, include_hidden=True)], user)[0]


def copy(db, user, post, amount):
    data = post["plan"] | {
        "mode": "Simulation",
        "expires_at": None,
        "reference": None,
        "reference_time": None,
        "basis": "utc_open",
    }
    if amount is not None:
        data["amount"] = amount
    try:
        plan = Plan(**data)
    except ValueError:
        raise HTTPException(422, "Check amount") from None
    return save(
        db,
        user,
        post["thesis"],
        post["title"],
        ("Based on fictional demo creator " if post["demo"] else "Based on ")
        + post["creator"]
        + ". New simulation uses UTC open and no original deadline.",
        plan,
        provenance={
            "source_post_id": post["id"],
            "source_demo": post["demo"],
            "source_creator": post["creator"],
        },
    )


@router.post("/community/{id}/remix", responses={200: {"model": ac.SavedStrategy}})
def remix(id: str, body: Remix, user: User, db: DB):
    def create():
        creator, post = lookup(db, id, lock=True)
        if creator == user:
            raise HTTPException(409, "You cannot remix your own post")
        s = copy(db, user, post, body.amount)
        put(
            db,
            "remixes",
            user,
            s["strategy_id"],
            {"source": id, "strategy_id": s["strategy_id"]},
            create=True,
        )
        return s

    return once(db, user, "remix", body, create, id)


@router.post(
    "/community/{id}/join", responses={200: {"model": ac.SubscriptionResponse}}
)
def join(id: str, body: Join, user: User, db: DB):
    def follow():
        creator, post = lookup(db, id, lock=True)
        if creator == user:
            raise HTTPException(409, "You cannot follow your own post")
        if body.confirmed_version != post["version"]:
            raise HTTPException(409, "Public version mismatch. Refresh the post")
        existing = get(db, "subscriptions", user, id, None)
        if existing and existing["status"] == "FOLLOWING":
            if D(existing["amount"]) != D(body.amount):
                raise HTTPException(409, "Stop following before changing the amount")
            return existing
        total = sum(
            D(x["amount"])
            for x in rows(db, "subscriptions", user, limit=None)
            if x["status"] == "FOLLOWING"
        )
        if total + D(body.amount) > 10000:
            raise HTTPException(409, "Following budget exceeded")
        s = copy(db, user, post, body.amount)
        sub = {
            "post_id": id,
            "source_demo": post["demo"],
            "fee_recipient": "simulated_creator"
            if post["demo"]
            else "registered_creator",
            "title": post["title"],
            "strategy_id": s["strategy_id"],
            "amount": body.amount,
            "fee_pct": post["fee_pct"],
            "started_at": now(),
            "mode": "Simulation",
            "status": "FOLLOWING",
            "activation_required": True,
        }
        put(db, "subscriptions", user, id, sub)
        if post["demo"]:
            return sub
        put(
            db,
            "fee_ledger",
            creator,
            s["strategy_id"],
            dict(
                **sub,
                follower=db.scalar(select(users.c.username).where(users.c.id == user)),
            ),
            create=True,
        )
        record(db, creator, "FOLLOWED", post_id=id, amount=body.amount)
        return sub

    return once(db, user, "join", body, follow, id)


@router.post(
    "/community/{id}/leave", responses={200: {"model": ac.SubscriptionResponse}}
)
def leave(id: str, body: RequestId, user: User, db: DB):
    """End simulated billing. Never activate or alter the private strategy."""

    def stop():
        sub = get(db, "subscriptions", user, id)
        if sub["status"] == "STOPPED":
            return sub
        creator, post = lookup(db, id, lock=True, include_hidden=True)
        changes = {
            "status": "STOPPED",
            "stopped_at": now(),
            "activation_required": False,
            "title": post["title"],
        }
        if post["demo"]:
            return put(db, "subscriptions", user, id, sub | changes)
        ledger = tables["fee_ledger"].c
        entry = db.execute(
            select(ledger.key, ledger.body)
            .where(
                ledger.user_id == creator,
                ledger.body["post_id"].as_string() == id,
                ledger.body["strategy_id"].as_string() == sub["strategy_id"],
            )
            .with_for_update()
        ).one()
        put(db, "fee_ledger", creator, entry.key, entry.body | changes)
        record(db, creator, "UNFOLLOWED", post_id=id, amount=sub["amount"])
        return put(db, "subscriptions", user, id, sub | changes)

    return once(db, user, "leave", body, stop, id)


NO_PROFIT_SHARE = "No verified follower high-water mark or profit-share agreement."


def precise(value):
    return format(D(value).quantize(D(".00000001"), rounding=ROUND_HALF_UP), "f")


@router.get("/creator/earnings", responses={200: {"model": ac.EarningsResponse}})
def earnings(user: User, db: DB):
    result = []
    total = aum = daily = run_rate = D(0)
    ts = now()
    followers = set()
    entries = rows(db, "fee_ledger", user, limit=None)
    # Titles were not stored with older subscriptions.
    t = tables["community_posts"].c
    titles = dict(
        db.execute(
            select(t.id, t.body["title"].as_string()).where(t.user_id == user)
        ).all()
    )
    for r in entries:
        end = min(ts, r.get("stopped_at", ts))
        active = max(0, end - r["started_at"])
        amount = fee(r["amount"], r["fee_pct"], active)
        rate = fee(r["amount"], r["fee_pct"], DAY)
        total += amount
        if r["status"] == "FOLLOWING":
            followers.add(r["follower"])
            aum += D(r["amount"])
            run_rate += rate
        daily += fee(
            r["amount"], r["fee_pct"], end - max(r["started_at"], ts // DAY * DAY)
        )
        result.append(
            {
                "post_id": r["post_id"],
                "title": r.get("title") or titles.get(r["post_id"], "Unavailable"),
                "follower": r["follower"],
                "started_at": r["started_at"],
                "stopped_at": r.get("stopped_at"),
                "status": r["status"],
                "active_seconds": active,
                "amount": r["amount"],
                "rate_pct": r["fee_pct"],
                "daily_fee": precise(rate if r["status"] == "FOLLOWING" else 0),
                "accrued": precise(amount),
                "profit_share_preview": None,
                "profit_share_rate_pct": None,
                "unavailable_reason": NO_PROFIT_SHARE,
            }
        )
    return {
        "mode": "Simulation",
        "as_of": ts,
        "accrued": precise(total),
        "today": precise(daily),
        "aum": cents(aum),
        "followers": len(followers),
        "entries": result,
        "daily_fee": precise(run_rate),
        "profit_share_preview": None,
        "profit_share_rate_pct": None,
        "unavailable_reason": NO_PROFIT_SHARE,
    }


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


def demo_plan(i):
    _, symbol, op, value = DEMO[i]
    return Plan(
        symbol=symbol,
        entry={"op": op, "value": value},
        amount="100",
        side="sell" if i == 9 else "buy",
        exit_minutes=43200,
        installments=4 if i == 10 else 1,
    )


@lru_cache(maxsize=2)
def demo_posts(end, launch_day):
    posts = []
    for i, (title, symbol, _, _) in enumerate(DEMO):
        plan = demo_plan(i)
        posts.append(
            {
                **seed_fields(i, end, launch_day=launch_day),
                "title": title,
                "plan": plan.model_dump(),
                "version": 1,
                "strategy_id": None,
                "theme": theme(plan.model_dump()),
                "thesis": (
                    f"Test a simulated {plan.side} of {symbol} using "
                    f"{demo_signal(plan)} over 30 days. No live orders."
                ),
                "is_owner": False,
                "published": True,
            }
        )
    return posts


def demo_signal(plan):
    c = plan.entry
    return {
        "rsi_below": f"RSI below {c.value:g}",
        "now": "four weekly installments"
        if plan.installments == 4
        else "immediate entry",
        "drop": f"a {c.value:g}% decline from the daily open",
        "above_sma": f"a close above the {c.period}-bar moving average",
        "volume": f"volume above {c.value:g} times the prior {c.period}-bar mean",
        "bounce": f"a {c.value:g}% bounce from the {c.period}-bar low",
        "breakout": f"a close above the prior {c.period} highs",
        "rsi_recovery": f"RSI crossing back above {c.value:g}",
        "friday": "a Friday signal",
    }[c.op]


# A cold feed must not stall the wall. Share one bounded job per symbol
# across requests and allow incomplete reports to recover on the next refresh.
_pool = ThreadPoolExecutor(max_workers=4)
_batch_lock = Lock()


def demo_reports(end, symbol, history):
    try:
        series = history(symbol, 30, end)
    except HTTPException:
        return {}
    reports = {}
    # Historical returns are independent of creator profiles and audience data.
    for i, (_, asset, _, _) in enumerate(DEMO):
        if asset != symbol:
            continue
        plan = demo_plan(i)
        try:
            reports[f"demo-{i}"] = summary(replay(plan, 30, end, series), plan.amount)
        except HTTPException:
            continue
    return reports


@lru_cache(maxsize=2)
def demo_batch(end, refresh, history):
    return [
        _pool.submit(demo_reports, end, symbol, history)
        for symbol in sorted({x[1] for x in DEMO})
    ]


def examples(ts, original_day):
    end = ts // DAY * DAY
    with _batch_lock:
        jobs = demo_batch(end, ts // 300, MarketDataProvider.history)
    done, _ = wait(jobs, timeout=1)
    reports = {}
    for job in done:
        if not job.exception():
            reports.update(job.result())
    return [
        p
        | {
            "replay": reports.get(p["id"]),
            "replay_error": None
            if p["id"] in reports
            else "Replay not available yet. Retry later.",
        }
        for p in demo_posts(end, original_day)
    ]


@router.get("/discover", responses={200: {"model": ac.DiscoverResponse}})
def discover(user: User, db: DB):
    t = tables["community_posts"].c
    public = db.execute(
        select(t.user_id, t.body)
        .where(t.body["published"].as_boolean().is_not(False))
        .order_by(t.time.desc(), t.id.desc())
        .limit(100)
    ).all()
    ts = now()
    demos = examples(ts, launch_day(db, ts // DAY * DAY))
    records = public + [(None, p) for p in demos]
    return {
        "posts": decorate(db, records, user),
        "following": [
            s
            for s in rows(db, "subscriptions", user, limit=None)
            if s["status"] == "FOLLOWING"
        ],
    }


@router.get("/community/{id}", responses={200: {"model": ac.CommunityDetailResponse}})
def detail(id: str, user: User, db: DB):
    end = now() // DAY * DAY
    record = lookup(db, id, end=end)
    post = decorate(db, [record], user)[0]
    result = replay(Plan(**post["plan"]), 30, end)
    if post["demo"]:
        post = post | {
            "replay": summary(result, post["plan"]["amount"]),
            "replay_error": None,
        }
    return {"post": post, "backtest": result}


@router.get("/me/brief", responses={200: {"model": ac.BriefResponse}})
def news(user: User, db: DB):
    return {"news": brief(rows(db, "ideas", user))}
