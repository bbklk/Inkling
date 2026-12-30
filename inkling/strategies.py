import re
import unicodedata
from decimal import Decimal as D

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import select

from . import challenge, drafts, edits, intent_guard, portfolio_context, venue
from .account_contracts import ReplayInterpretation
from .auth import DB, User
from .db import get, put, record, rows, uid
from .history import CRYPTO, DAY, MarketDataProvider, replay
from .market import info, now
from .personas import SKILLS, assessment, rank
from .planner import analyze, guided_review, question, suggestions
from .research import brief
from .rules import Asset, Plan, Spec
from .schema1 import tables, users
from .strategy_contracts import schemas

router = APIRouter(prefix="/api")


class RequestId(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    request_id: str = Field(min_length=1, max_length=100)


class Input(RequestId):
    text: str = Field(min_length=1, max_length=1500)


class IdeaWrite(RequestId):
    expected_revision: int | None = Field(default=None, ge=0)


class Answer(IdeaWrite):
    field: str
    answer: str = Field(min_length=1, max_length=200)


class Comparison(RequestId):
    strategy_ids: list[str] = Field(default_factory=list, max_length=8)


class Revision(RequestId):
    strategy_id: str
    version: int = Field(ge=1)


class ExplainRequest(Revision):
    question: str | None = Field(default=None, max_length=500)


class Edit(Revision):
    patch: dict = Field(default_factory=dict)
    instruction: str = Field(default="", max_length=1500)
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
    if db.get_bind().dialect.name == "sqlite":
        db.execute(
            users.update().where(users.c.id == user).values(username=users.c.username)
        )
    else:
        db.scalar(
            select(users.c.id).where(users.c.id == user).with_for_update(key_share=True)
        )


def current(db, user, id, body, *, lock=True):
    s = get(db, "strategies", user, id, lock=lock)
    if id != body.strategy_id or s["version"] != body.version:
        raise HTTPException(409, "Reload the latest version")
    return s


def preferences(db, user):
    return get(db, "investor_profiles", user, "profile", {})


class InvestorOverview(BaseModel):
    id: str
    lens: str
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
            id=v.name,
            lens=v.method.splitlines()[0].removeprefix("# "),
            investor=v.investor,
            description=v.description,
            question=v.question,
            indicators=v.indicators,
            horizon=v.horizon,
            sources=v.sources,
        )
        for v in SKILLS.values()
    ]


@router.post("/ideas", responses={200: {"model": schemas["/ideas"]}})
def ideas(body: Input, user: User, db: DB):
    key = "create:" + body.request_id
    payload = body.model_dump()
    lock_user(db, user)
    profile = preferences(db, user)
    created = now()
    cached, token = drafts.claim(db, user, key, payload, created)
    if cached is not None:
        return cached
    try:
        u = analyze(body.text, profile)
        answers = {"mode": u["mode"]} if u.get("mode") else {}
        idea = dict(
            idea_id=uid(),
            request_id=body.request_id,
            text=body.text,
            created_at=created,
            intent=u["intent"],
            understood=u,
            answers=answers,
            question=question(u, answers),
            idea_revision=0,
            steps=[],
        )
        if u["symbol"] in CRYPTO:
            try:
                raw = info("allMids")[u["symbol"]]
                price = D(str(raw))
                if not price.is_finite() or price <= 0:
                    raise ValueError("Invalid mid")
                idea.update(
                    quote=str(raw),
                    quote_time=now(),
                    quote_symbol=u["symbol"],
                    quote_source="Hyperliquid Testnet allMids",
                )
            except Exception:
                idea["quote"] = None
        idea["analysis"] = guided_review(profile, idea=idea)
        drafts.complete(db, user, key, payload, token, idea)
        return put(db, "ideas", user, idea["idea_id"], idea, create=True)
    except Exception:
        db.rollback()
        drafts.complete(db, user, key, payload, token)
        raise


@router.get("/ideas/{id}", responses={200: {"model": schemas["/ideas/{id}"]}})
def open_idea(id: str, user: User, db: DB):
    idea = portfolio_context.refresh(db, user, get(db, "ideas", user, id))
    drafts.restore(idea)
    table = tables["strategies"]
    plans = list(
        db.scalars(
            select(table.c.body)
            .where(table.c.user_id == user, table.c.body["idea_id"].as_string() == id)
            .order_by(table.c.time.desc())
        )
    )
    return idea | dict(
        strategies=plans, analysis=assessment(preferences(db, user), idea=idea)
    )


def checked_answer(idea, field, value):
    value = unicodedata.normalize("NFKC", value).strip()
    if field == "focus" and idea["intent"] in portfolio_context.INTENTS:
        value = portfolio_context.focus(value)
        if not value:
            raise HTTPException(422, "Choose My portfolio or Hypothetical portfolio")
    if field in {"risk", "frequency", "horizon", "timing"}:
        raise HTTPException(422, "Use a typed plan edit for risk, schedule or expiry")
    if field == "side":
        choices = {
            "buy": "Buy",
            "sell": "Sell",
            "watch": "Watch",
            "wait for a pullback": "Wait for a pullback",
            "买": "Buy",
            "买入": "Buy",
            "卖": "Sell",
            "卖出": "Sell",
            "观察": "Watch",
            "仅观察": "Watch",
            "等待回调": "Wait for a pullback",
        }
        if value.casefold() not in choices:
            raise HTTPException(422, "Choose Buy, Sell, Watch or Wait for a pullback")
        value = choices[value.casefold()]
    if field == "symbol":
        value = value.upper()
        if value not in Asset.__args__:
            raise HTTPException(422, "Choose a supported asset")
    if (
        field == "mode"
        and idea["understood"].get("mode")
        and value != idea["understood"]["mode"]
    ):
        raise HTTPException(
            422,
            "This idea has an explicit execution constraint. Start a new idea to change it.",
        )
    if field == "mode" and value not in ("Watch", "Testnet", "Simulation"):
        raise HTTPException(422, "Choose Watch, Simulation or Testnet")
    if field == "amount":
        match = re.fullmatch(
            r"(?:(?:[$]|usd)\s*)?([1-9]\d{0,3}(?:\.\d{1,2})?)\s*(?:美元|usd|刀)?",
            value,
            re.IGNORECASE,
        )
        if not match:
            raise HTTPException(422, "Specify one positive dollar amount up to 9999.99")
    if field == "basis" and value not in ("UTC open", "Instruction price"):
        raise HTTPException(422, "Choose UTC open or Instruction price")
    u = idea["understood"]
    a = idea["answers"] | {field: value}
    symbol = a.get("symbol") or u.get("symbol")
    if field == "entry" and (
        a.get("side") != "Wait for a pullback" or u.get("drop_pct")
    ):
        raise HTTPException(
            422,
            "Edit the drop threshold on the strategy or choose Wait for a pullback first",
        )
    if (
        field == "basis"
        and value == "Instruction price"
        and (
            not idea.get("quote")
            or not idea.get("quote_time")
            or symbol != idea.get("quote_symbol")
        )
    ):
        raise HTTPException(
            422,
            "No instruction quote for this symbol. Use the UTC open or submit a new idea.",
        )
    if a.get("mode") == "Testnet":
        if (
            symbol != "ETH"
            or u.get("theme")
            or u.get("expression")
            or not u.get("testnet_eligible", True)
        ):
            raise HTTPException(422, "Use an explicit ETH order for Testnet")
        amount = a.get("amount") or u.get("amount")
        if amount and not 15 <= D(re.sub(r"[^\d.]", "", amount)) <= 100:
            raise HTTPException(422, "Testnet allows $15 to $100")
    if field == "exit":
        allowed = (
            ("After 5 minutes", "At a 3% stop or time limit")
            if symbol in CRYPTO and not u.get("theme")
            else ("7 days", "30 days", "30 days with a 3% stop")
        )
        if value not in allowed:
            raise HTTPException(
                422, "Choose a supported holding period for this instrument"
            )
    if field == "entry" and not re.fullmatch(
        r"(?:[1-9]\d?(?:\.\d+)?|0\.\d*[1-9]\d*)[%％]", value
    ):
        raise HTTPException(422, "Specify a pullback greater than 0% and below 100%")
    return value


@router.post(
    "/ideas/{id}/answers", responses={200: {"model": schemas["/ideas/{id}/answers"]}}
)
def answer(id: str, body: Answer, user: User, db: DB):
    payload = body.model_dump()
    key = f"answer:{id}:{body.request_id}"
    lock_user(db, user)
    idea = get(db, "ideas", user, id, lock=True)
    previous = drafts.lookup(db, user, key, payload)
    if previous:
        return previous["result"]
    drafts.expect(idea, body.expected_revision)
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
    value = checked_answer(idea, body.field, body.answer)
    drafts.advance(idea, body.field, value, CRYPTO)
    idea.update(
        question=question(idea["understood"], idea["answers"]),
        request_id=body.request_id,
    )
    portfolio_context.refresh(db, user, idea)
    profile = preferences(db, user)
    idea["analysis"] = assessment(profile, idea=idea)
    put(db, "clarifications", user, id + ":" + body.field, payload | {"answer": value})
    put(db, "ideas", user, id, idea)
    drafts.remember(db, user, key, payload, idea)
    db.commit()
    # Optional model enrichment cannot delay another answer or overwrite a newer revision.
    if idea["analysis"]:
        try:
            review = guided_review(profile, idea=idea)
        except TimeoutError:
            return idea
        if review and review.get("source") == "Agno":
            latest = get(db, "ideas", user, id, lock=True)
            if (
                latest["idea_revision"] == idea["idea_revision"]
                and preferences(db, user) == profile
            ):
                idea["analysis"] = review
                put(db, "ideas", user, id, idea)
                drafts.remember(db, user, key, payload, idea)
    return idea


def options(idea, profile):
    try:
        return rank(suggestions(idea), idea, profile)
    except ValidationError:
        raise HTTPException(
            422, "Check the symbol, amount, conditions and venue"
        ) from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


@router.post(
    "/ideas/{id}/research", responses={200: {"model": schemas["/ideas/{id}/research"]}}
)
def research(id: str, body: RequestId, user: User, db: DB):
    idea = get(db, "ideas", user, id)
    book = portfolio_context.balances(db, user)
    holdings = book["positions"]
    if portfolio_context.personal(idea):
        holdings = [x for x in holdings if x["mode"] == "Simulation"]
        portfolio_context.refresh(
            db, user, idea, context=portfolio_context.snapshot(db, user, book)
        )
    else:
        portfolio_context.refresh(db, user, idea)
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
    news = brief([idea])
    return put(
        db,
        "research_results",
        user,
        id,
        dict(
            request_id=body.request_id,
            assets=assets,
            news=news,
            news_status="available" if news else "unavailable",
            holdings=holdings,
            portfolio_context=idea.get("portfolio_context"),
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
    if (held or portfolio_context.personal(idea)) and not hypothetical:
        amount = sum(
            D(r["quantity"])
            * D(r.get("mark") or r["price"])
            * (1 if r["side"] == "buy" else -1)
            for r in held
        )
        basis = (
            (idea.get("portfolio_context") or {}).get("summary")
            or "Net exposure across open simulation positions at last marks or entry prices. Each asset falls equally. The SPY comparison below is hypothetical."
        )
        if not held:
            basis = "Only simulated cash is held. Current market exposure and direct loss are $0.00. SPY proposals are hypothetical."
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


@router.post(
    "/ideas/{id}/comparison",
    responses={200: {"model": schemas["/ideas/{id}/comparison"]}},
)
def compare_idea(id: str, body: Comparison, user: User, db: DB):
    """Compare without authorizing, saving a replay, or changing plan state."""
    idea = get(db, "ideas", user, id)
    book = portfolio_context.balances(db, user)
    context = (
        portfolio_context.snapshot(db, user, book)
        if portfolio_context.personal(idea)
        else None
    )
    portfolio_context.refresh(db, user, idea, context=context)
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
            for field in (
                *ReplayInterpretation.model_fields,
                "fees",
                "slippage",
                "closed_trade_count",
                "replay_version",
                "profit_loss_exact",
                "allocation_return_pct",
                "benchmark_price_return_pct",
                "benchmark_return_pct",
            ):
                if field in report:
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
        portfolio_context=idea.get("portfolio_context"),
        exposure=exposure(idea, book["positions"], candidates),
        analysis=assessment(profile, idea=idea),
    )


def save(
    db,
    user,
    text,
    title,
    why,
    plan,
    id=None,
    version=1,
    idea=None,
    idea_id=None,
    provenance=None,
):
    id = id or uid()
    if plan.basis == "instruction" and plan.reference is None:
        if (
            not idea
            or not idea.get("quote")
            or not idea.get("quote_time")
            or idea.get("quote_symbol") != plan.symbol
        ):
            raise HTTPException(422, "Missing instruction snapshot. Submit a new idea.")
        plan.reference = idea["quote"]
        plan.reference_time = idea["quote_time"]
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
    if idea is not None:
        spec["idea_revision"] = idea.get("idea_revision", 0)
    if provenance:
        for field in (
            "source_post_id",
            "source_demo",
            "source_creator",
            "idea_revision",
        ):
            if field in provenance:
                spec[field] = provenance[field]
    if plan.mode == "Testnet":
        spec["validated_testnet_origin"] = True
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


@router.post(
    "/ideas/{id}/strategies",
    responses={200: {"model": schemas["/ideas/{id}/strategies"]}},
)
def generate(id: str, body: IdeaWrite, user: User, db: DB):
    lock_user(db, user)
    idea = get(db, "ideas", user, id, lock=True)
    profile = preferences(db, user)
    key = f"proposals:{id}:{body.request_id}"
    prior = get(db, "agent_messages", user, key, None)
    payload = body.model_dump()
    if prior and "payload" in prior:
        if payload != prior["payload"]:
            raise HTTPException(409, "Request ID already used with different input")
        result = prior["result"]
    else:
        drafts.expect(idea, body.expected_revision)
        if prior:
            # Legacy generation receipts contain only IDs. Creation always wrote version 1.
            result = [
                get(db, "strategy_versions", user, f"{sid}:1") | {"status": "READY"}
                for sid in prior["ids"]
            ]
        else:
            result = [
                save(
                    db,
                    user,
                    idea["text"],
                    o["title"],
                    o["rationale"],
                    Plan(**o["plan"]),
                    idea=idea,
                )
                for o in options(idea, profile)
            ]
        for item in result:
            item["analysis"] = assessment(profile, strategy=item)
        put(
            db,
            "agent_messages",
            user,
            key,
            dict(
                payload=payload,
                result=result,
                idea_revision=idea["idea_revision"],
                inputs=dict(answers=idea["answers"], investor=profile.get("investor")),
            ),
        )
    db.commit()
    return dict(
        request_id=body.request_id,
        strategies=[present(item, body.request_id) for item in result],
    )


def obsolete_today_replay(strategy, run):
    # Keep the exact historical record for confirmed plans. Drafts can refresh
    # via the normal missing-replay path without rewriting any stored evidence.
    return bool(
        run
        and not strategy.get("confirmation")
        and strategy["plan"].get("expires_at") is not None
        and strategy["plan"]["mode"] != "Watch"
        and run.get("replay_entry_policy") != "daily_until_first_entry"
    )


@router.get("/strategies/{id}", responses={200: {"model": schemas["/strategies/{id}"]}})
def details(id: str, user: User, db: DB):
    s = get(db, "strategies", user, id)
    history = get(db, "backtest_runs", user, f"{id}:{s['version']}:30", None)
    if obsolete_today_replay(s, history):
        history = None
    if history:
        history.pop("reviewed_plan", None)
        history = dict(
            history,
            strategy_id=id,
            version=s["version"],
            days=30,
            request_id=history.get("request_id") or uid(),
        )
    return dict(
        strategy=present(s, uid())
        | dict(analysis=assessment(preferences(db, user), strategy=s, replay=history)),
        versions=[
            get(db, "strategy_versions", user, f"{id}:{v}")
            for v in range(1, s["version"] + 1)
        ],
        backtest=history,
    )


@router.post(
    "/strategies/{id}/versions",
    responses={200: {"model": schemas["/strategies/{id}/versions"]}},
)
def edit(id: str, body: Edit, user: User, db: DB):
    key = f"edit:{id}:{body.request_id}"
    payload = body.model_dump()
    lock_user(db, user)
    cached = drafts.lookup(db, user, key, payload)
    if cached and "result" in cached:
        replay = cached["result"].copy()
        replay["execution_readiness"] = present(
            get(db, "strategy_versions", user, f"{id}:{replay['version']}"),
            body.request_id,
        )["execution_readiness"]
        return replay
    current(db, user, id, body, lock=False)
    _, token = drafts.claim(db, user, key, payload, now())
    try:
        result = apply_edit(id, body, user, db)
        drafts.complete(db, user, key, payload, token, result)
        return result
    except Exception:
        db.rollback()
        drafts.complete(db, user, key, payload, token)
        raise


def check_origin_revision(db, user, s):
    if (
        s.get("idea_id")
        and s.get("idea_revision") is not None
        and not s.get("confirmation")
    ):
        idea = get(db, "ideas", user, s["idea_id"])
        if idea.get("idea_revision", 0) != s["idea_revision"]:
            raise HTTPException(409, "The idea changed. Generate a new proposal.")


def apply_edit(id, body, user, db):
    # Never hold a strategy lock while waiting for model inference.
    s = current(db, user, id, body, lock=False)
    position = get(db, "positions", user, id, None)
    if s["status"] in BUSY or (position and position["open"]):
        raise HTTPException(
            409, "Pause and close or cancel before replacing a running version"
        )
    check_origin_revision(db, user, s)
    db.commit()
    orig = s["plan"]
    p = orig.copy()
    if body.restore_version is not None and (
        not 1 <= body.restore_version <= s["version"] or body.patch
    ):
        raise HTTPException(
            422, "Choose one existing version to restore without a patch"
        )
    if body.restore_version:
        p = get(db, "strategy_versions", user, f"{id}:{body.restore_version}")["plan"]
    t = unicodedata.normalize("NFKC", body.instruction).lower().rstrip(".。!！").strip()
    source = "Rules" if t else "Restore" if body.restore_version else "Patch"
    if t and (body.patch or body.restore_version):
        raise HTTPException(422, "Submit one change at a time")
    if re.fullmatch(r"(?:make (?:it|this) )?safer|(?:更|再)?(?:安全|稳健)(?:一点)?", t):
        p.update(
            amount=f"{max(15 if p['mode'] == 'Testnet' else 1, D(p['amount']) / 2):.2f}",
            stop_pct=min(3, p.get("stop_pct") or 3),
        )
    elif re.fullmatch(
        r"double(?: (?:the )?(?:amount|size|allocation))?|(?:金额)?加倍", t
    ):
        p["amount"] = str(2 * D(p["amount"]))
    elif re.fullmatch(r"(?:show (?:me )?(?:the )?)?opposite|反向", t):
        p["side"] = "sell" if p["side"] == "buy" else "buy"
    elif stop := re.fullmatch(
        r"(?:(?:add|set) (?:a )?)?stop(?: loss)?(?: (?:to |at )?)?(?:([0-9]+(?:[.][0-9]+)?)%)?|(?:加|设置)?止损(?:设为|为)?\s*(?:([0-9]+(?:[.][0-9]+)?)%)?",
        t,
    ):
        p["stop_pct"] = float(stop[1] or stop[2] or "3")
    elif re.fullmatch(
        r"(?:only )?(?:do this )?(?:on )?fridays?(?: only)?|(?:只在|仅限)?周五(?:交易)?",
        t,
    ):
        p["entry"] = dict(op="all", children=[p["entry"], dict(op="friday")])
    elif t:
        try:
            changes, source = edits.amend(orig, body.instruction)
            p.update(changes)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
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
    if p.get("symbol") != orig["symbol"]:
        if p.get("basis") == "instruction":
            raise HTTPException(422, "New instruction required")
        p.update(reference=None, reference_time=None)
    try:
        plan = Plan.model_validate(p)
    except ValidationError:
        raise HTTPException(
            422,
            "Testnet needs ETH, $15–100, one installment and a hold up to five minutes"
            if p.get("mode") == "Testnet"
            else "Invalid plan fields or conditions",
        ) from None
    if plan.symbol not in CRYPTO and plan.exit_minutes < 1440 and plan.mode != "Watch":
        raise HTTPException(
            422, "Daily history needs a holding period of at least one day"
        )
    if orig["mode"] == "Watch" and plan.mode != "Watch" and s.get("idea_id"):
        origin = get(db, "ideas", user, s["idea_id"])
        if origin.get("understood", {}).get("mode") == "Watch":
            raise HTTPException(422, "This idea explicitly requires Watch")
    if plan.mode == "Testnet" and intent_guard.simulation_only(s["original_idea"]):
        raise HTTPException(422, "This idea explicitly requires simulation")
    if plan.mode == "Testnet" and (
        orig["mode"] != "Testnet" or not s.get("validated_testnet_origin")
    ):
        raise HTTPException(
            422,
            "Start a new explicit ETH Testnet idea. Existing simulation and legacy drafts cannot change into Testnet orders.",
        )
    if plan.model_dump() == orig:
        raise HTTPException(
            422,
            "No change recognized. Try double, safer, opposite, Friday or a stop loss.",
        )
    lock_user(db, user)
    latest = current(db, user, id, body)
    check_origin_revision(db, user, latest)
    position = get(db, "positions", user, id, None)
    if (
        latest["status"] in BUSY
        or latest["plan"] != orig
        or (position and position["open"])
    ):
        raise HTTPException(
            409, "The strategy changed during editing. Reload before continuing."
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
        provenance=s,
    )
    return dict(
        **present(updated, body.request_id),
        analysis=assessment(preferences(db, user), strategy=updated),
        edit_source=source,
        diff={k: [orig[k], v] for k, v in updated["plan"].items() if orig[k] != v},
    )


@router.post(
    "/strategies/{id}/backtest",
    responses={200: {"model": schemas["/strategies/{id}/backtest"]}},
)
def backtest(id: str, body: Replay, user: User, db: DB):
    s = current(db, user, id, body)
    key = f"{id}:{body.version}:{body.days}"
    saved = (
        get(db, "backtest_runs", user, key, None)
        if body.days == 30 and s.get("confirmation")
        else None
    )
    if body.days == 30 and s.get("confirmation") and not saved:
        raise HTTPException(409, "Original confirmation replay unavailable")
    if saved:
        # The replay reviewed at activation is immutable. /compare runs current windows.
        result = {
            k: v
            for k, v in saved.items()
            if k
            not in {"reviewed_plan", "days", "request_id", "strategy_id", "version"}
        }
    else:
        result = replay(Plan(**s["plan"]), body.days)
        put(
            db,
            "backtest_runs",
            user,
            key,
            result | body.model_dump() | {"reviewed_plan": s["plan"]},
        )
    if body.days == 30 and s["status"] == "READY":
        s["status"] = "AWAITING_CONFIRMATION"
        put(db, "strategies", user, id, s)
    return dict(
        **result,
        **body.model_dump(),
        status=s["status"],
        analysis=assessment(preferences(db, user), strategy=s, replay=result),
        execution_readiness=present(s, body.request_id)["execution_readiness"],
    )


@router.post(
    "/strategies/{id}/activate",
    responses={200: {"model": schemas["/strategies/{id}/activate"]}},
)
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
    check_origin_revision(db, user, s)
    audit = get(db, "backtest_runs", user, f"{id}:{body.version}:30", None)
    snapshot = get(db, "strategy_versions", user, f"{id}:{body.version}", None)
    if (
        not audit
        or obsolete_today_replay(s, audit)
        or not snapshot
        or snapshot.get("plan") != s["plan"]
        or audit.get("reviewed_plan") != s["plan"]
        or audit.get("version") != body.version
        or audit.get("strategy_id") != id
        or audit.get("days") != 30
        or not audit.get("data_version")
        or not audit.get("request_id")
        or audit.get("replay_version") != 2
        or not isinstance(audit.get("end"), int)
        or not isinstance(audit.get("start"), int)
        or audit["end"] - audit["start"] != 30 * DAY
    ):
        raise HTTPException(409, "Replay the exact current plan before activation")
    p = Plan(**s["plan"])
    if p.expires_at and p.expires_at <= now():
        raise HTTPException(409, "Expired")
    if (
        get(db, "investor_profiles", user, "profile", {}).get("cooldown_until") or 0
    ) > now():
        raise HTTPException(409, "Cooldown active")
    if p.mode == "Testnet":
        if not s.get("validated_testnet_origin"):
            raise HTTPException(409, "Create a fresh Testnet proposal and replay it")
        if p.entry.op == "now" and now() - s["created_at"] > 900:
            raise HTTPException(
                409,
                "Immediate order proposal expired. Refresh the version and review it again.",
            )
        check = venue.status(p.side, p.amount, db)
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
            replay=dict(
                request_id=audit["request_id"],
                data_version=audit["data_version"],
                start=audit["start"],
                end=audit["end"],
                replay_version=audit.get("replay_version", 1),
            ),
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
    record(
        db,
        user,
        "ACTIVE",
        strategy_id=id,
        version=s["version"],
        mode=p.mode,
        symbol=p.symbol,
        side=p.side,
        action="confirm",
    )
    return present(s, body.request_id)


@router.post(
    "/strategies/{id}/explain",
    responses={200: {"model": schemas["/strategies/{id}/explain"]}},
)
def explain(id: str, body: ExplainRequest, user: User, db: DB):
    from .why import explain_version

    s = current(db, user, id, body, lock=False)
    details, replay = explain_version(db, user, s, body.question)
    return dict(
        **body.model_dump(exclude={"question"}),
        **details,
        analysis=guided_review(
            preferences(db, user),
            strategy=s,
            replay=replay,
            fills=details["fills"],
        ),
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
        if action == "resume":
            if not (s.get("confirmation") or {}).get("confirmed_at"):
                raise HTTPException(409, "Missing confirmation")
            plan = Plan(**s["plan"])
            if plan.expires_at and plan.expires_at <= now():
                raise HTTPException(409, "Expired")
            if (preferences(db, user).get("cooldown_until") or 0) > now():
                raise HTTPException(409, "Cooldown active")
            if plan.mode == "Testnet":
                if not s.get("validated_testnet_origin") or (
                    plan.entry.op == "now"
                    and now() - s["confirmation"]["confirmed_at"] > 60
                ):
                    raise HTTPException(409, "Create a fresh Testnet proposal")
                readiness = venue.status(plan.side, plan.amount, db)
                if not readiness["ready"]:
                    raise HTTPException(409, dict(execution_readiness=readiness))
        s["status"] = state
        record(
            db,
            user,
            state,
            strategy_id=id,
            version=body.version,
            mode=s["plan"]["mode"],
            symbol=s["plan"]["symbol"],
            side=s["plan"]["side"],
            action=action,
        )
        return present(put(db, "strategies", user, id, s), body.request_id)

    return run


for action in ("pause", "resume", "cancel", "close"):
    router.add_api_route(
        "/strategies/{id}/" + action,
        command(action),
        methods=["POST"],
        name=action,
        responses={200: {"model": schemas["/strategies/{id}/" + action]}},
    )


@router.post(
    "/strategies/{id}/compare",
    responses={200: {"model": schemas["/strategies/{id}/compare"]}},
)
def compare(id: str, body: Revision, user: User, db: DB):
    s = current(db, user, id, body, lock=False)
    return challenge.compare(s, preferences(db, user), body)


@router.post(
    "/strategies/{id}/stress",
    responses={200: {"model": schemas["/strategies/{id}/stress"]}},
)
def stress(id: str, body: Revision, user: User, db: DB):
    s = current(db, user, id, body, lock=False)
    return challenge.stress(s, preferences(db, user), body)


@router.post(
    "/strategies/{id}/council",
    responses={200: {"model": schemas["/strategies/{id}/council"]}},
)
def council(id: str, body: Revision, user: User, db: DB):
    s = current(db, user, id, body, lock=False)
    history = get(db, "backtest_runs", user, f"{id}:{body.version}:30", None)
    return challenge.council(s, preferences(db, user), body, history)
