import asyncio
import hashlib
import os
import secrets
import unicodedata
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket
from pydantic import BaseModel, Field, SecretStr, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import account_contracts as ac
from . import drafts, portfolio_context
from .db import activity, engine, get, put, record, rows, transaction, uid
from .market import now
from .personas import SKILLS, assessment
from .schema1 import events, sessions, users

router = APIRouter()
DB = Annotated[Session, Depends(transaction, scope="function")]
hasher = PasswordHasher()
WEEK = 7 * 86400
COOKIE = "__Host-inkling"


def origin_ok(req):
    origin = req.headers.get("origin", "")
    if os.getenv("PUBLIC_ORIGIN"):
        return origin == os.environ["PUBLIC_ORIGIN"]
    host = req.headers.get("host", "")
    return host.split(":")[0] in {
        "localhost",
        "127.0.0.1",
        "testserver",
    } and origin in {"http://" + host, "https://" + host}


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def session(db, req):
    row = db.execute(
        select(users.c.id, users.c.username, sessions.c.csrf)
        .join(sessions)
        .where(
            sessions.c.id == digest(req.cookies.get(COOKIE, "")),
            sessions.c.expires > now(),
        )
    ).first()
    if not row:
        raise HTTPException(401, "Sign in to continue")
    return dict(user=dict(id=row.id, username=row.username), csrf_token=row.csrf)


def current(req: Request, db: DB):
    auth = session(db, req)
    if req.method != "GET" and not secrets.compare_digest(
        auth["csrf_token"].encode(), req.headers.get("x-csrf-token", "").encode()
    ):
        raise HTTPException(403, "Invalid CSRF token")
    return auth["user"]["id"]


User = Annotated[str, Depends(current, scope="function")]


class Credentials(BaseModel):
    username: str = Field(min_length=3, max_length=24, pattern=r"^[\p{L}\p{N}_-]+$")
    password: SecretStr = Field(min_length=8, max_length=128)


def issue(db, res, user, name):
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(32)
    db.execute(
        sessions.insert().values(
            id=digest(token), user_id=user, csrf=csrf, expires=now() + WEEK
        )
    )
    res.set_cookie(
        COOKIE, token, max_age=WEEK, httponly=True, secure=True, samesite="strict"
    )
    return dict(user=dict(id=user, username=name), csrf_token=csrf)


def normalize(name):
    return unicodedata.normalize("NFKC", name).casefold()


@router.post("/api/auth/register", responses={200: {"model": ac.SessionResponse}})
def register(body: Credentials, db: DB, response: Response):
    user = uid()
    try:
        db.execute(
            users.insert().values(
                id=user,
                username=body.username,
                normalized=normalize(body.username),
                password=hasher.hash(body.password.get_secret_value()),
            )
        )
    except IntegrityError:
        raise HTTPException(409, "Username unavailable") from None
    put(
        db,
        "portfolios",
        user,
        "Simulation",
        dict(mode="Simulation", cash="10000.00", realized="0", fees="0"),
    )
    record(db, user, "REGISTERED", amount="10000.00", mode="Simulation")
    return issue(db, response, user, body.username)


def verify(row, password):
    try:
        if row and hasher.verify(row.password, password.get_secret_value()):
            return
    except VerifyMismatchError:
        pass
    raise HTTPException(401, "Invalid credentials")


@router.post("/api/auth/login", responses={200: {"model": ac.SessionResponse}})
def login(body: Credentials, db: DB, response: Response):
    row = db.execute(
        select(users)
        .where(users.c.normalized == normalize(body.username))
        .with_for_update()
    ).first()
    verify(row, body.password)
    return issue(db, response, row.id, row.username)


@router.post("/api/auth/logout", responses={200: {"model": ac.LogoutResponse}})
def logout(req: Request, response: Response, user: User, db: DB):
    db.execute(
        sessions.delete().where(
            sessions.c.user_id == user, sessions.c.id == digest(req.cookies[COOKIE])
        )
    )
    response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="strict")
    return {"ok": True}


class Change(BaseModel):
    current_password: SecretStr = Field(max_length=128)
    new_password: SecretStr = Field(min_length=8, max_length=128)


@router.post(
    "/api/auth/change-password", responses={200: {"model": ac.SessionResponse}}
)
def change(body: Change, user: User, db: DB, response: Response):
    row = db.execute(select(users).where(users.c.id == user).with_for_update()).one()
    verify(row, body.current_password)
    db.execute(
        users.update()
        .where(users.c.id == user)
        .values(password=hasher.hash(body.new_password.get_secret_value()))
    )
    db.execute(sessions.delete().where(sessions.c.user_id == user))
    return issue(db, response, user, row.username)


class Profile(BaseModel, extra="forbid"):
    experience: str | None = None
    assets: str | None = None
    goal: str | None = None
    philosophy: str | None = Field(default=None, max_length=500)
    reaction: str | None = None
    investor: str | None = None
    cooldown_until: int | None = None

    @field_validator("investor")
    @classmethod
    def known_skill(cls, value):
        if value is not None and value not in SKILLS:
            raise ValueError("Unknown investor")
        return value


@router.put("/api/me/profile", responses={200: {"model": ac.ProfileResponse}})
def save_profile(body: Profile, user: User, db: DB):
    data = get(db, "investor_profiles", user, "profile", {}, lock=True)
    data.update(body.model_dump(exclude_unset=True))
    return put(db, "investor_profiles", user, "profile", data)


@router.get("/api/activity", responses={200: {"model": ac.ActivityResponse}})
def history(user: User, db: DB, after: int = 0):
    return {"events": activity(db, user, after)}


@router.get("/api/portfolio", responses={200: {"model": ac.PortfolioResponse}})
def portfolio(user: User, db: DB):
    return dict(
        **portfolio_context.balances(db, user),
        fills=rows(db, "fills", user),
        orders=rows(db, "orders", user),
    )


@router.get("/api/me/home", responses={200: {"model": ac.HomeResponse}})
def home(req: Request, user: User, db: DB):
    last = get(db, "onboarding_progress", user, "visit", {"cursor": 0})
    updates = activity(db, user, last["cursor"])
    cursor = updates[-1]["cursor"] if updates else last["cursor"]
    profile = get(db, "investor_profiles", user, "profile", {})
    ideas = rows(db, "ideas", user)
    book = portfolio(user, db)
    context = (
        portfolio_context.snapshot(db, user, book)
        if any(map(portfolio_context.personal, ideas))
        else None
    )
    for idea in ideas:
        drafts.restore(idea)
        portfolio_context.refresh(db, user, idea, context=context)
        idea["analysis"] = assessment(profile, idea=idea)
    return dict(
        **session(db, req),
        profile=profile,
        ideas=ideas,
        strategies=rows(db, "strategies", user),
        portfolio=book,
        since_last_visit=updates,
        since_last_visit_cursor=cursor,
    )


class Visit(BaseModel):
    cursor: int = Field(ge=0)


@router.post("/api/me/visit")
def acknowledge(body: Visit, user: User, db: DB) -> Visit:
    db.scalar(select(users.c.id).where(users.c.id == user).with_for_update())
    last = get(db, "onboarding_progress", user, "visit", {"cursor": 0})
    if body.cursor <= last["cursor"]:
        return Visit(**last)
    if not db.scalar(
        select(events.c.cursor).where(
            events.c.user_id == user, events.c.cursor == body.cursor
        )
    ):
        raise HTTPException(422, "Use a cursor returned for this account")
    put(db, "onboarding_progress", user, "visit", body.model_dump())
    return body


@router.get("/api/me/persona")
def persona(user: User, db: DB) -> ac.PersonaResponse:
    profile = get(db, "investor_profiles", user, "profile", {})
    name = profile.get("investor")
    reaction = (profile.get("reaction") or "").strip().casefold()
    style = "Unspecified"
    if reaction in (
        "sell",
        "sell everything",
        "reduce exposure",
        "lower risk",
        "卖出",
        "减仓",
    ):
        style = "Reduce exposure"
    elif reaction in ("hold", "hold steady", "wait", "持有", "观望"):
        style = "Hold and review"
    elif reaction in ("buy", "buy more", "add", "加仓", "买入"):
        style = "Consider adding"
    example = {
        "Warren Buffett": "I think Anthropic is overvalued.",
        "Charlie Munger": "I want to sleep well at night.",
        "Ray Dalio": "I’m nervous about the market this month.",
        "George Soros": "I think AI is overhyped.",
        "Peter Lynch": "Biotech is going to be massive.",
        "Jim Simons": "If ETH drops 3% today, buy $100 of it.",
        "Cathie Wood": "AI needs more electricity.",
    }.get(name, "I’m nervous about the market this month.")
    return ac.PersonaResponse(
        investor=name,
        risk_label=style,
        first_idea=example,
        explanation="The label summarizes your stated reaction to a decline. The example is for exploration only.",
    )


@router.websocket("/events")
async def stream(ws: WebSocket, after: int = 0):
    if not origin_ok(ws):
        return await ws.close(code=1008)
    await ws.accept()
    try:
        while True:
            with Session(engine) as db:
                user = session(db, ws)["user"]["id"]
                updates = activity(db, user, after)
            for event in updates:
                await ws.send_json(event)
                after = event["cursor"]
            try:
                if (await asyncio.wait_for(ws.receive(), timeout=1))[
                    "type"
                ] == "websocket.disconnect":
                    return
            except TimeoutError:
                pass
    except HTTPException:
        await ws.close(code=1008)
