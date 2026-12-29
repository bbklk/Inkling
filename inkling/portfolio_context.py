"""Current simulation holdings for the user's own risk question."""

from decimal import Decimal as D

from fastapi import HTTPException
from sqlalchemy import literal, select, union_all

from .schema1 import tables

INTENTS = {"Emotional", "Portfolio Management"}


def focus(value):
    choice = " ".join(value.casefold().split())
    if choice in {
        "my portfolio",
        "my holdings",
        "my account",
        "我的组合",
        "我的持仓",
        "我的账户",
        "我的投资组合",
        "我的账号",
    }:
        return "My portfolio"
    if choice in {
        "hypothetical portfolio",
        "hypothetical",
        "假设",
        "假设组合",
        "假设投资组合",
        "假设的投资组合",
        "模拟组合",
    }:
        return "Hypothetical portfolio"
    return None


def personal(idea):
    return (
        idea["intent"] in INTENTS
        and focus(idea["answers"].get("focus", "")) == "My portfolio"
    )


def balances(db, user):
    """Read both sides of a fill in one statement, scoped to the same owner."""
    a = tables["portfolios"].c
    p = tables["positions"].c
    data = union_all(
        select(literal("accounts").label("kind"), a.body, a.time, a.id).where(
            a.user_id == user
        ),
        select(literal("positions"), p.body, p.time, p.id).where(
            p.user_id == user, p.body["open"].as_boolean().is_(True)
        ),
    ).subquery()
    result = {"accounts": [], "positions": []}
    for kind, body in db.execute(
        select(data.c.kind, data.c.body).order_by(data.c.time.desc(), data.c.id.desc())
    ):
        result[kind].append(body)
    return result


def snapshot(db, user, book=None):
    if book is None:
        book = balances(db, user)
    account = next((x for x in book["accounts"] if x["mode"] == "Simulation"), None)
    if account is None:
        raise HTTPException(404, "Simulation account not found")
    held = [x for x in book["positions"] if x["mode"] == "Simulation"]
    values = [
        D(x["quantity"])
        * D(x.get("mark") or x["price"])
        * (1 if x["side"] == "buy" else -1)
        for x in held
    ]
    cash = D(account["cash"])
    net = sum(values, D(0))
    gross = sum(map(abs, values), D(0))
    if not held:
        summary = f"Your simulation holds only cash (${cash:,.2f}). There are no open positions and market exposure is $0.00. A market drop would cause $0.00 of direct loss on these holdings."
    else:
        summary = f"Your simulation has {len(held)} open position(s), ${gross:,.2f} gross exposure and ${net:,.2f} net exposure at the last marks or entry prices."
    return dict(
        mode="Simulation",
        cash=f"{cash:.2f}",
        equity=f"{cash + net:.2f}",
        net_exposure=f"{net:.2f}",
        gross_exposure=f"{gross:.2f}",
        positions=len(held),
        summary=summary + " The SPY comparison is hypothetical.",
    )


def refresh(db, user, idea, *, context=None):
    if personal(idea):
        context = idea["portfolio_context"] = context or snapshot(db, user)
        if (idea.get("question") or {}).get("field") == "amount":
            idea["question"]["question"] = (
                context["summary"]
                + " How much exposure should the hypothetical SPY comparison use?"
            )
    else:
        idea.pop("portfolio_context", None)
    return idea
