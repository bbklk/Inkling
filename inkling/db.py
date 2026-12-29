import os
import uuid

from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from .market import now
from .schema1 import events, tables
from .schema1 import metadata as metadata

engine = create_engine(
    os.getenv("DATABASE_URL", "sqlite:///inkling.db"), pool_pre_ping=True
)


def uid():
    return uuid.uuid4().hex


def transaction():
    with Session(engine) as db:
        yield db
        db.commit()


def rows(db, table, user=None, limit=100):
    t = tables[table]
    q = select(t.c.body).order_by(t.c.time.desc(), t.c.id.desc()).limit(limit)
    if user is not None:
        q = q.where(t.c.user_id == user)
    elif table != "community_posts":
        raise ValueError("private")
    return list(db.scalars(q))


def get(db, table, user, key, default=..., lock=False):
    t = tables[table]
    q = select(t.c.body).where(t.c.user_id == user, t.c.key == key)
    body = db.scalar(q.with_for_update() if lock else q)
    if body is None:
        if default is ...:
            raise HTTPException(404, "Record not found")
        return default
    return body


def put(db, table, user, key, body, *, create=False):
    t = tables[table]
    if (
        create
        or not db.execute(
            t.update()
            .where(t.c.user_id == user, t.c.key == key)
            .values(body=body, time=now())
        ).rowcount
    ):
        db.execute(
            t.insert().values(id=uid(), user_id=user, key=key, time=now(), body=body)
        )
    return body


def record(db, user, kind, **data):
    body = dict(type=kind, **data)
    cursor = db.scalar(
        events.insert()
        .values(user_id=user, time=now(), body=body)
        .returning(events.c.cursor)
    )
    put(
        db,
        "notifications",
        user,
        str(cursor),
        dict(cursor=cursor, time=now(), **body),
        create=True,
    )
    return cursor


def activity(db, user, after=0):
    return [
        dict(cursor=r.cursor, time=r.time, **r.body)
        for r in db.execute(
            select(events)
            .where(events.c.user_id == user, events.c.cursor > after)
            .order_by(events.c.cursor)
            .limit(200)
        )
    ]
