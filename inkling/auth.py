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

from .db import activity, engine, get, put, record, rows, transaction, uid
from .market import now
from .personas import SKILLS, assessment
from .schema1 import sessions, users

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


@router.post("/api/auth/register")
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


@router.post("/api/auth/login")
def login(body: Credentials, db: DB, response: Response):
    row = db.execute(
        select(users)
        .where(users.c.normalized == normalize(body.username))
        .with_for_update()
    ).first()
    verify(row, body.password)
    return issue(db, response, row.id, row.username)


@router.post("/api/auth/logout")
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


@router.post("/api/auth/change-password")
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


@router.put("/api/me/profile")
def save_profile(body: Profile, user: User, db: DB):
    data = get(db, "investor_profiles", user, "profile", {}, lock=True)
    data.update(body.model_dump(exclude_unset=True))
    return put(db, "investor_profiles", user, "profile", data)


@router.get("/api/activity")
def history(user: User, db: DB, after: int = 0):
    return {"events": activity(db, user, after)}


@router.get("/api/portfolio")
def portfolio(user: User, db: DB):
    return dict(
        accounts=rows(db, "portfolios", user),
        positions=[p for p in rows(db, "positions", user) if p["open"]],
        fills=rows(db, "fills", user),
        orders=rows(db, "orders", user),
    )


@router.get("/api/me/home")
def home(req: Request, user: User, db: DB):
    last = get(db, "onboarding_progress", user, "visit", {"cursor": 0})
    updates = activity(db, user, last["cursor"])
    if updates:
        put(db, "onboarding_progress", user, "visit", {"cursor": updates[-1]["cursor"]})
    profile = get(db, "investor_profiles", user, "profile", {})
    ideas = rows(db, "ideas", user)
    for idea in ideas:
        previous = (idea.get("analysis") or {}).get("investor")
        if previous != profile.get("investor") or previous == "Custom":
            idea["analysis"] = assessment(profile, idea=idea)
    return dict(
        **session(db, req),
        profile=profile,
        ideas=ideas,
        strategies=rows(db, "strategies", user),
        portfolio=portfolio(user, db),
        since_last_visit=updates,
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
            except asyncio.TimeoutError:
                pass
    except HTTPException:
        await ws.close(code=1008)
