"""Per-owner request receipts and revisioned clarification history."""

from fastapi import HTTPException

from .db import get, put, uid


def lookup(db, user, key, payload):
    previous = get(db, "agent_messages", user, key, None, lock=True)
    if previous is not None and previous.get("payload") != payload:
        raise HTTPException(409, "Request ID already used with different input")
    return previous


def remember(db, user, key, payload, result):
    put(db, "agent_messages", user, key, dict(payload=payload, result=result))
    return result


def claim(db, user, key, payload, at):
    prior = lookup(db, user, key, payload)
    if prior:
        if "result" in prior:
            return prior["result"], None
        if prior["until"] > at:
            raise HTTPException(
                409,
                "Request in progress. Retry the same request.",
                headers={"Retry-After": "2"},
            )
    token = uid()
    put(
        db,
        "agent_messages",
        user,
        key,
        dict(payload=payload, until=at + 120, token=token),
    )
    db.commit()
    return None, token


def complete(db, user, key, payload, token, result=None):
    prior = lookup(db, user, key, payload)
    if not prior or prior.get("token") != token:
        if result is not None:
            raise HTTPException(
                409, "Request ownership changed. Retry the same request."
            )
        return
    if result is None:
        prior.update(until=0, token=None)
        put(db, "agent_messages", user, key, prior)
        db.commit()
    else:
        remember(db, user, key, payload, result)


def restore(idea):
    idea.setdefault("idea_revision", 0)
    if "steps" not in idea:
        # Earlier records preserve facts but do not establish chronology or wording.
        idea["steps"] = [
            dict(
                step_id=f"legacy-{k}",
                field=k,
                answer=v,
                question=None,
                revision=0,
                valid=True,
            )
            for k, v in sorted((idea.get("answers") or {}).items())
        ]
    return idea


def expect(idea, expected):
    restore(idea)
    if expected is not None and expected != idea["idea_revision"]:
        raise HTTPException(409, "Idea revision changed. Reload the idea.")


def advance(idea, field, value, crypto):
    a = idea["answers"]
    u = idea["understood"]
    revision = idea["idea_revision"] + 1
    previous = idea.get("question")

    def clear(key, reason):
        a.pop(key, None)
        for step in idea["steps"]:
            if step["field"] == key and step["valid"]:
                step.update(
                    valid=False, invalidated_at_revision=revision, reason=reason
                )

    if field == "symbol":
        old = a.get(field) or u.get(field)
        if old != value:
            if (old in crypto) != (value in crypto):
                clear("exit", "market_changed")
            if a.get("basis") == "Instruction price":
                clear("basis", "symbol_changed")
    if field == "side" and value != "Wait for a pullback":
        clear("entry", "side_changed")
        if not u.get("drop_pct"):
            clear("basis", "side_changed")
    clear(field, "replaced")
    a[field] = value
    idea["steps"].append(
        dict(
            step_id=uid(),
            field=field,
            question=previous if previous and previous["field"] == field else None,
            answer=value,
            revision=revision,
            valid=True,
        )
    )
    idea["idea_revision"] = revision
