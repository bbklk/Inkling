import re
from decimal import Decimal as D

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select

from . import venue
from .auth import DB, User
from .db import get, put, record, rows, uid
from .history import CRYPTO, DAY, MarketDataProvider, replay
from .market import info, now
from .personas import SKILLS, assessment, rank
from .planner import analyze, guided_review, question, suggestions
from .research import brief
from .rules import Plan, Spec
from .schema1 import users

router = APIRouter(prefix="/api")


class RequestId(BaseModel):
    request_id: str = Field(min_length=1, max_length=100)


class Input(RequestId):
    text: str = Field(min_length=1, max_length=1500)


class Answer(RequestId):
    field: str
    answer: str = Field(min_length=1, max_length=200)


class Comparison(RequestId):
    strategy_ids: list[str] = Field(default_factory=list, max_length=8)


class Revision(RequestId):
    strategy_id: str
    version: int = Field(ge=1)


class Edit(Revision):
    patch: dict = Field(default_factory=dict)
    instruction: str = ""
    restore_version: int | None = None


class Replay(Revision):
    days: int = Field(default=30, ge=7, le=365)


class Activation(Revision):
    confirmed_version: int
    idempotency_key: str = Field(min_length=8, max_length=120)


BUSY = {
    "ACTIVE",
    "PAUSED",
    "TRIGGERED",
    "ORDER_SUBMITTED",
    "RECONCILING",
    "FILLED",
    "PARTIALLY_FILLED",
    "MONITORING",
    "CLOSING",
}


def lock_user(db, user):
    db.scalar(select(users.c.id).where(users.c.id == user).with_for_update())


def current(db, user, id, body, *, lock=True):
    s = get(db, "strategies", user, id, lock=lock)
    if id != body.strategy_id or s["version"] != body.version:
        raise HTTPException(409, "Reload the latest version")
    return s


def preferences(db, user):
    return get(db, "investor_profiles", user, "profile", {})


class InvestorOverview(BaseModel):
    investor: str
    description: str
    question: str
    indicators: list[str]
    horizon: str
    sources: list[dict[str, str]]


@router.get("/investors")
def investors() -> list[InvestorOverview]:
    return [
        InvestorOverview(
            investor=v.investor,
            description=v.description,
            question=v.question,
            indicators=v.indicators,
            horizon=v.horizon,
            sources=v.sources,
        )
        for v in SKILLS.values()
    ]


@router.post("/ideas")
def ideas(body: Input, user: User, db: DB):
    profile = get(db, "investor_profiles", user, "profile", {})
    u = analyze(body.text, profile)
    idea = dict(
        idea_id=uid(),
        request_id=body.request_id,
        text=body.text,
        created_at=now(),
        intent=u["intent"],
        understood=u,
        answers={},
        question=question(u, {}),
    )
    if u["symbol"] in CRYPTO:
        try:
            idea["quote"] = info("allMids")[u["symbol"]]
        except Exception:
            idea["quote"] = None
    idea["analysis"] = guided_review(profile, idea=idea)
    return put(db, "ideas", user, idea["idea_id"], idea, create=True)


@router.post("/ideas/{id}/answers")
def answer(id: str, body: Answer, user: User, db: DB):
    idea = get(db, "ideas", user, id, lock=True)
    if body.field not in (
        "focus",
        "basis",
        "mode",
        "amount",
        "side",
        "symbol",
        "exit",
        "risk",
        "frequency",
        "horizon",
        "entry",
        "timing",
    ):
        raise HTTPException(422, "Unknown field")
    idea["answers"][body.field] = body.answer
    idea.update(
        question=question(idea["understood"], idea["answers"]),
        request_id=body.request_id,
    )
    put(db, "clarifications", user, id + ":" + body.field, body.model_dump())
    idea["analysis"] = guided_review(preferences(db, user), idea=idea)
    return put(db, "ideas", user, id, idea)


def options(idea, profile):
    try:
        return rank(suggestions(idea), idea, profile)
    except ValidationError:
        raise HTTPException(
            422, "Check the symbol, amount, conditions and venue"
        ) from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


@router.post("/ideas/{id}/research")
def research(id: str, body: RequestId, user: User, db: DB):
    idea = get(db, "ideas", user, id)
    try:
        listed = {
            a["name"] for a in info("meta")["universe"] if not a.get("isDelisted")
        }
    except Exception:
        listed = None
    profile = preferences(db, user)
    assets = []
    for option in options(idea, profile):
        symbol = option["plan"]["symbol"]
        try:
            data, source = MarketDataProvider.history(symbol, 30, now() // DAY * DAY)
            coverage = [data[0].time, data[-1].time]
        except (HTTPException, IndexError):
            source = None
            coverage = None
        assets.append(
            dict(
                **option,
                market_listed=symbol in listed if listed is not None else None,
                testnet_enabled=symbol == "ETH" and bool(listed and symbol in listed),
                coverage=coverage,
                source=source,
            )
        )
    holdings = [p for p in rows(db, "positions", user) if p["open"]]
    return put(
        db,
        "research_results",
        user,
        id,
        dict(
            request_id=body.request_id,
            assets=assets,
            news=brief([idea]),
            holdings=holdings,
            analysis=guided_review(
                profile, idea=idea, assets=assets, holdings=holdings
            ),
        ),
    )


def exposure(idea, positions, options):
    if idea["intent"] not in ("Emotional", "Portfolio Management"):
        return None
    held = [x for x in positions if x["open"] and x["mode"] == "Simulation"]
    selected = idea["answers"].get("focus", "").lower()
    hypothetical = bool(re.search("hypothetical|假设|假如", selected))
    if held and not hypothetical:
        amount = sum(
            D(r["quantity"])
            * D(r.get("mark") or r["price"])
            * (1 if r["side"] == "buy" else -1)
            for r in held
        )
        basis = "Net exposure across open simulation positions at last marks or entry prices. Each asset falls equally. The SPY comparison below is hypothetical."
    else:
        amount = max(D(item["plan"]["amount"]) for item in options)
        basis = (
            "Hypothetical SPY allocation."
            if hypothetical
            else "No open simulation holdings. Using a hypothetical SPY allocation."
        )
    return dict(
        basis=basis,
        positions=0 if hypothetical else len(held),
        amount=f"{amount:.2f}",
        scenarios=[
            dict(
                drop_pct=d,
                loss=f"{amount * d / 100:.2f}",
                half_loss=f"{amount * d / 200:.2f}",
            )
            for d in (5, 10, 20, 30)
        ],
    )


@router.post("/ideas/{id}/comparison")
def compare_idea(id: str, body: Comparison, user: User, db: DB):
    """Compare without authorizing, saving a replay, or changing plan state."""
    idea = get(db, "ideas", user, id)
    profile = preferences(db, user)
    if body.strategy_ids:
        candidates = []
        for sid in body.strategy_ids:
            strategy = get(db, "strategies", user, sid)
            if strategy.get("idea_id") != id:
                raise HTTPException(409, "Refresh proposals for this idea")
            candidates.append(
                dict(
                    title=strategy["thesis"],
                    plan=strategy["plan"],
                    rationale=strategy["assumptions"][0],
                    strategy_id=sid,
                    version=strategy["version"],
                )
            )
    else:
        candidates = options(idea, profile)
    end = now() // DAY * DAY
    reports = []
    for item in candidates:
        plan = Plan.model_validate(item["plan"])
        row = dict(
            title=item["title"],
            rationale=item["rationale"],
            symbol=plan.symbol,
            mode=plan.mode,
            amount=plan.amount,
            side=plan.side,
            entry=plan.entry.model_dump(),
            strategy_id=item.get("strategy_id"),
            version=item.get("version"),
            error=None,
        )
        try:
            report = replay(plan, 30, end)
            for field in (
                "trigger_days",
                "trade_count",
                "total_return_pct",
                "max_drawdown_pct",
                "sample_size",
                "source",
                "data_version",
                "profit_loss",
                "trading_costs",
            ):
                row[field] = report[field]
        except HTTPException as exc:
            row["error"] = exc.detail
        reports.append(row)
    return dict(
        request_id=body.request_id,
        days=30,
        start=end - 30 * DAY,
        end=end,
        rows=reports,
        exposure=exposure(idea, rows(db, "positions", user), candidates),
        analysis=assessment(profile, idea=idea),
    )


def save(db, user, text, title, why, plan, id=None, version=1, idea=None, idea_id=None):
    id = id or uid()
    if plan.basis == "instruction" and plan.reference is None:
        if (
            not idea
            or not idea.get("quote")
            or idea["understood"]["symbol"] != plan.symbol
        ):
            raise HTTPException(422, "Missing instruction snapshot. Submit a new idea.")
        plan.reference = idea["quote"]
        plan.reference_time = idea["created_at"]
    spec = Spec(
        strategy_id=id,
        user_id=user,
        version=version,
        original_idea=text,
        thesis=title,
        plan=plan,
        assumptions=[
            why,
            "One activation. Review all defaults and the timed exit.",
            "Only testnet ETH can send orders.",
        ],
        data_sources=[
            "Hyperliquid Testnet" if plan.symbol in CRYPTO else "Daily OHLCV"
        ],
        created_at=now(),
    ).model_dump()
    if idea is not None or idea_id:
        spec["idea_id"] = idea["idea_id"] if idea is not None else idea_id
    put(db, "strategy_versions", user, f"{id}:{version}", spec, create=True)
    s = put(db, "strategies", user, id, dict(**spec, status="READY"))
    record(db, user, "READY", strategy_id=id, version=version)
    return s


def present(s, request_id):
    p = s["plan"]
    check = venue.status(p["side"], p["amount"]) if p["mode"] == "Testnet" else None
    return dict(**s, request_id=request_id, execution_readiness=check)


@router.post("/ideas/{id}/strategies")
def generate(id: str, body: RequestId, user: User, db: DB):
    idea = get(db, "ideas", user, id)
    profile = preferences(db, user)
    result = [
        present(
            save(
                db,
                user,
                idea["text"],
                o["title"],
                o["rationale"],
                Plan(**o["plan"]),
                idea=idea,
            ),
            body.request_id,
        )
        for o in options(idea, profile)
    ]
    for item in result:
        item["analysis"] = assessment(profile, strategy=item)
    return dict(request_id=body.request_id, strategies=result)


@router.get("/strategies/{id}")
def details(id: str, user: User, db: DB):
    s = get(db, "strategies", user, id)
    history = get(db, "backtest_runs", user, f"{id}:{s['version']}:30", None)
    return dict(
        strategy=present(s, uid())
        | dict(analysis=assessment(preferences(db, user), strategy=s, replay=history)),
        versions=[
            get(db, "strategy_versions", user, f"{id}:{v}")
            for v in range(1, s["version"] + 1)
        ],
        backtest=history,
    )


@router.post("/strategies/{id}/versions")
def edit(id: str, body: Edit, user: User, db: DB):
    s = current(db, user, id, body)
    if s["status"] in BUSY:
        raise HTTPException(
            409, "Pause and close or cancel before replacing a running version"
        )
    orig = s["plan"]
    p = orig.copy()
    if body.restore_version:
        p = get(db, "strategy_versions", user, f"{id}:{body.restore_version}")["plan"]
    t = body.instruction.lower()
    if re.search("safer|安全|稳健", t):
        p.update(
            amount=f"{max(15 if p['mode'] == 'Testnet' else 1, D(p['amount']) / 2):.2f}",
            stop_pct=3,
        )
    if re.search("double|加倍", t):
        p["amount"] = str(2 * D(p["amount"]))
    if re.search("opposite|反向", t):
        p["side"] = "sell" if p["side"] == "buy" else "buy"
    if re.search("stop|止损", t):
        p["stop_pct"] = 3
    if re.search("friday|周五", t):
        p["entry"] = dict(op="all", children=[p["entry"], dict(op="friday")])
    if {"reference", "reference_time"} & body.patch.keys():
        raise HTTPException(422, "Snapshot is immutable")
    p.update(body.patch)
    if (
        p.get("mode") == "Testnet"
        and orig["mode"] != "Testnet"
        and not {"symbol", "side", "amount", "entry"} <= body.patch.keys()
    ):
        raise HTTPException(
            422, "Specify asset, side, amount and entry to switch to Testnet"
        )
    if p.get("symbol") != orig["symbol"] and p["basis"] == "instruction":
        raise HTTPException(422, "New instruction required")
    try:
        plan = Plan.model_validate(p)
    except ValidationError:
        raise HTTPException(422, "Invalid plan or venue limits") from None
    if plan.model_dump() == orig:
        raise HTTPException(
            422,
            "No change recognized. Try double, safer, opposite, Friday or a stop loss.",
        )
    updated = save(
        db,
        user,
        s["original_idea"],
        s["thesis"],
        s["assumptions"][0],
        plan,
        id,
        s["version"] + 1,
        idea_id=s.get("idea_id"),
    )
    return dict(
        **present(updated, body.request_id),
        analysis=assessment(preferences(db, user), strategy=updated),
        diff={k: [orig[k], v] for k, v in updated["plan"].items() if orig[k] != v},
    )


@router.post("/strategies/{id}/backtest")
def backtest(id: str, body: Replay, user: User, db: DB):
    s = current(db, user, id, body)
    key = f"{id}:{body.version}:{body.days}"
    result = replay(Plan(**s["plan"]), body.days)
    put(db, "backtest_runs", user, key, result)
    if body.days == 30 and s["status"] == "READY":
        s["status"] = "AWAITING_CONFIRMATION"
        put(db, "strategies", user, id, s)
    return dict(
        **result,
        **body.model_dump(),
        analysis=assessment(preferences(db, user), strategy=s, replay=result),
        execution_readiness=present(s, body.request_id)["execution_readiness"],
    )


@router.post("/strategies/{id}/activate")
def activate(id: str, body: Activation, user: User, db: DB):
    lock_user(db, user)
    s = current(db, user, id, body)
    prior = get(db, "agent_messages", user, "confirm:" + body.idempotency_key, None)
    if prior:
        if (
            prior["strategy_id"] != id
            or prior["version"] != body.confirmed_version
            or prior["version"] != body.version
        ):
            raise HTTPException(409, "Key already used")
        return present(s, body.request_id)
    if s["status"] != "AWAITING_CONFIRMATION" or body.confirmed_version != body.version:
        raise HTTPException(409, "Replay and confirm this version")
    p = Plan(**s["plan"])
    if p.expires_at and p.expires_at <= now():
        raise HTTPException(409, "Expired")
    if (
        get(db, "investor_profiles", user, "profile", {}).get("cooldown_until") or 0
    ) > now():
        raise HTTPException(409, "Cooldown active")
    if p.mode == "Testnet":
        if p.entry.op == "now" and now() - s["created_at"] > 900:
            raise HTTPException(
                409,
                "Immediate order proposal expired. Refresh the version and review it again.",
            )
        check = venue.status(p.side, p.amount)
        if not check["ready"]:
            raise HTTPException(409, dict(execution_readiness=check))
        if any(
            x["status"] in BUSY and x["plan"]["mode"] == "Testnet"
            for x in rows(db, "strategies", user, limit=None)
        ):
            raise HTTPException(409, "Testnet strategy already active")
    s.update(
        status="ACTIVE",
        confirmation=dict(
            **body.model_dump(),
            user_id=user,
            confirmed_at=now(),
            plan=s["plan"],
            leverage=1,
        ),
    )
    put(
        db,
        "agent_messages",
        user,
        "confirm:" + body.idempotency_key,
        s["confirmation"],
        create=True,
    )
    put(db, "strategies", user, id, s)
    record(db, user, "ACTIVE", strategy_id=id, version=s["version"], mode=p.mode)
    return present(s, body.request_id)


@router.post("/strategies/{id}/explain")
def explain(id: str, body: Revision, user: User, db: DB):
    from .schema1 import events

    s = current(db, user, id, body, lock=False)
    trail = [
        dict(time=r.time, **r.body)
        for r in db.execute(
            select(events)
            .where(
                events.c.user_id == user, events.c.body["strategy_id"].as_string() == id
            )
            .order_by(events.c.cursor)
        )
    ]
    fills = [
        f
        for f in rows(db, "fills", user)
        if f["strategy_id"] == id and f["version"] == body.version
    ]
    return dict(
        **body.model_dump(),
        status=s["status"],
        reason=s["assumptions"][0],
        entry=s["plan"]["entry"],
        last_check=s.get("last_check"),
        events=trail,
        fills=fills,
        analysis=guided_review(
            preferences(db, user),
            strategy=s,
            replay=get(db, "backtest_runs", user, f"{id}:{body.version}:30", None),
            fills=fills,
        ),
        summary=f"{s['status']} · {len(fills)} recorded fills in {s['plan']['mode']}. "
        + s["assumptions"][0],
    )


def command(action):
    def run(id: str, body: Revision, user: User, db: DB):
        s = current(db, user, id, body)
        transitions = {
            "pause": {"ACTIVE": "PAUSED"},
            "resume": {"PAUSED": "ACTIVE"},
            "cancel": {"ACTIVE": "CANCELLED", "PAUSED": "CANCELLED"},
            "close": {"MONITORING": "CLOSING", "PARTIALLY_FILLED": "CLOSING"},
        }
        state = transitions[action].get(s["status"])
        if not state:
            raise HTTPException(409, "Action unavailable in current state")
        s["status"] = state
        record(db, user, state, strategy_id=id, version=body.version)
        return present(put(db, "strategies", user, id, s), body.request_id)

    return run


for action in ("pause", "resume", "cancel", "close"):
    router.add_api_route(
        "/strategies/{id}/" + action, command(action), methods=["POST"], name=action
    )


@router.post("/strategies/{id}/compare")
def compare(id: str, body: Revision, user: User, db: DB):
    s = current(db, user, id, body)
    p = Plan(**s["plan"])
    end = now() // DAY * DAY
    series = MarketDataProvider.history(p.symbol, 30, end)
    buy = dict(
        entry=dict(op="now"),
        side="buy",
        mode="Simulation",
        expires_at=None,
        exit_minutes=43200,
        stop_pct=None,
        take_pct=None,
        installments=1,
    )
    variants = {
        "Current": {},
        "Buy and hold": buy,
        "Deeper pullback": buy
        | dict(
            entry=dict(
                op="drop",
                value=min(99, p.entry.value + 2) if p.entry.op == "drop" else 5,
            )
        ),
        "Weekly": buy | dict(installments=4, interval_days=7),
        "Opposite": dict(side="sell" if p.side == "buy" else "buy"),
    }
    result = {}
    for label, patch in variants.items():
        r = replay(Plan(**(p.model_dump() | patch)), 30, end, series)
        result[label] = {
            k: r[k]
            for k in [
                "total_return_pct",
                "profit_loss",
                "max_drawdown_pct",
                "trade_count",
                "data_version",
                "curve",
            ]
        }
    result["Cash"] = dict(
        total_return_pct=0,
        profit_loss="0.00",
        max_drawdown_pct=0,
        trade_count=0,
        data_version=r["data_version"],
        curve=[point | dict(equity="10000.00") for point in r["curve"]],
    )
    return dict(
        **body.model_dump(),
        comparisons=result,
        analysis=assessment(preferences(db, user), strategy=s),
    )


@router.post("/strategies/{id}/stress")
def stress(id: str, body: Revision, user: User, db: DB):
    s = current(db, user, id, body)
    p = Plan(**s["plan"])
    size = D(p.amount) * (1 if p.side == "buy" else -1)
    return dict(
        **body.model_dump(),
        analysis=assessment(preferences(db, user), strategy=s),
        label="Hypothetical full allocation before exits and fees",
        scenarios=[
            dict(
                change_pct=change,
                profit_loss=str(size * change / 100),
                half_allocation=str(size * change / 200),
            )
            for change in [-50, -30, -20, -10, 10, 20, 30]
        ],
    )


@router.post("/strategies/{id}/council")
def council(id: str, body: Revision, user: User, db: DB):
    s = current(db, user, id, body)
    profile = get(db, "investor_profiles", user, "profile", {})
    p = Plan(**s["plan"])
    views = []
    for investor in dict.fromkeys(
        [profile.get("investor"), "Warren Buffett", "Jim Simons", "Ray Dalio"]
    ):
        if investor not in SKILLS:
            continue
        perspective = assessment(
            profile | dict(investor=investor),
            strategy=s,
            replay=get(db, "backtest_runs", user, f"{id}:{body.version}:30", None),
        )
        views.append(
            dict(
                **perspective,
                review=perspective["summary"],
                suggested_patch={
                    "amount": str(
                        max(15 if p.mode == "Testnet" else 1, int(D(p.amount) / 2))
                    )
                }
                if investor == "Ray Dalio"
                else {"stop_pct": 3}
                if investor == "Jim Simons"
                else {"mode": "Watch"},
            )
        )
    return dict(
        **body.model_dump(), label="Illustrative research perspectives", views=views[:3]
    )
