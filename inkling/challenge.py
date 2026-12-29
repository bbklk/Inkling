"""Read-only comparisons, arithmetic scenarios and research perspectives."""

from decimal import ROUND_HALF_UP
from decimal import Decimal as D

from .history import DAY, MarketDataProvider, replay
from .market import now
from .personas import SKILLS, assessment
from .rules import Plan
from .strategy_contracts import ComparisonMetrics


def _money(value):
    rounded = value.quantize(D(".01"), rounding=ROUND_HALF_UP)
    return format(rounded if rounded else abs(rounded), "f")


def _smaller(plan):
    minimum = D(15 if plan.mode == "Testnet" else 1)
    amount = max(minimum, D(plan.amount) / 2)
    if plan.mode == "Watch" or amount >= D(plan.amount):
        return None
    return {"amount": _money(amount)}


def _stop(plan):
    if plan.mode == "Watch" or (plan.stop_pct is not None and plan.stop_pct <= 3):
        return None
    return {"stop_pct": 3}


def _alternatives(p):
    buy = {
        "entry": {"op": "now"},
        "side": "buy",
        "mode": "Simulation",
        "expires_at": None,
        "exit_minutes": 43200,
        "stop_pct": None,
        "take_pct": None,
        "installments": 1,
    }
    pct = 5
    if p.entry.op == "drop":
        pct = min(99, p.entry.value + 2)
        if pct <= p.entry.value:
            pct = (p.entry.value + 100) / 2
            if pct >= 100:
                pct = p.entry.value
    return {
        "Current": {},
        "Buy and hold": buy,
        "Deeper pullback": buy | {"entry": {"op": "drop", "value": pct}},
        "Weekly": buy | {"installments": 4, "interval_days": 7},
        "Opposite": {
            "side": "sell" if p.side == "buy" else "buy",
            "mode": "Simulation",
        },
        "Cash": {"mode": "Watch"},
    }


def _against(plan, current, hold):
    pnl = D(current["profit_loss"])
    difference = D(hold["profit_loss"]) - pnl
    if plan.mode == "Watch":
        return (
            f"The signal appeared on {current['trigger_days']} days. Watch holds cash, "
            "so a flat equity curve gives no evidence about trading profits or losses."
        )
    if not current["trade_count"]:
        return (
            f"The rule signaled on {current['trigger_days']} days but made no fills "
            "in this 30-day replay. The flat result cannot establish downside protection."
        )
    if pnl < 0 and D(hold["profit_loss"]) <= 0:
        evidence = (
            f"The rule lost ${-pnl:.2f} versus holding cash in this 30-day replay. "
            f"Estimated trading costs were ${current['trading_costs']}."
        )
    elif difference > 0:
        evidence = (
            f"Buying and holding {plan.symbol} with the same budget finished "
            f"${difference:.2f} ahead of this rule over 30 days."
        )
    else:
        evidence = (
            f"The 30-day result of ${pnl:.2f} comes from one hypothetical run with "
            f"{current['trade_count']} fills and ${current['trading_costs']} estimated costs."
        )
    return evidence + " Compare the rule with cash after costs on a separate window."


def _improvements(plan, current, alternatives):
    """Offer reviewable risk controls without optimizing on the replay window."""
    proposals = []
    if plan.mode == "Watch":
        if plan.entry.op == "now" and current["trigger_days"] > 1:
            proposals.append(
                {
                    "title": "Watch for a pullback",
                    "reason": (
                        f"The unconditional alert appeared on {current['trigger_days']} days. "
                        "Try a 5% decline from the reference price as a more selective alert."
                    ),
                    "patch": {
                        "entry": alternatives["Deeper pullback"]["patch"]["entry"]
                    },
                }
            )
        return proposals
    if smaller := _smaller(plan):
        before = _money(D(plan.amount) / 10)
        after = _money(D(smaller["amount"]) / 10)
        proposals.append(
            {
                "title": "Reduce exposure",
                "reason": (
                    f"A 10% adverse move on the full allocation would cost ${before}. "
                    f"The smaller allocation would lose ${after} before exits and fees."
                ),
                "patch": smaller,
            }
        )
    if stop := _stop(plan):
        proposals.append(
            {
                "title": "Test a 3% stop",
                "reason": (
                    "Signal an exit after a 3% adverse close. The replay fills at the "
                    "next open, so gaps and costs can increase the loss."
                ),
                "patch": stop,
            }
        )
    proposals.append(
        {
            "title": "Observe before committing",
            "reason": (
                f"Track the signal without exposure. The 30-day replay observed "
                f"{current['trigger_days']} signal days in a single window."
            ),
            "patch": alternatives["Cash"]["patch"],
        }
    )
    return proposals


def compare(s, profile, body):
    plan = Plan(**s["plan"])
    end = now() // DAY * DAY
    series = MarketDataProvider.history(plan.symbol, 30, end)
    base = plan.model_dump()
    results = {}
    for title, changes in _alternatives(plan).items():
        candidate = Plan(**(base | changes))
        patch = {
            key: value
            for key, value in candidate.model_dump().items()
            if value != base[key]
        }
        report = replay(candidate, 30, end, series)
        if title == "Current":
            current = report
        results[title] = {
            key: report[key]
            for key in (
                *ComparisonMetrics.model_fields,
                "total_return_pct",
                "profit_loss",
                "max_drawdown_pct",
                "trade_count",
                "data_version",
                "curve",
            )
        } | {"patch": patch}

    return {
        **body.model_dump(),
        **{key: current[key] for key in ("initial_capital", "start", "end", "source")},
        "comparisons": results,
        "suggested_patches": [
            {"title": title, "patch": results[title]["patch"]}
            for title in ("Deeper pullback", "Weekly", "Opposite")
            if results[title]["patch"]
        ],
        "change_my_mind": _against(plan, current, results["Buy and hold"]),
        "improvements": _improvements(plan, current, results),
        "analysis": assessment(profile, strategy=s, replay=current),
    }


def stress(s, profile, body):
    plan = Plan(**s["plan"])
    size = D(plan.amount) * (1 if plan.side == "buy" else -1)
    smaller = _smaller(plan)
    return {
        **body.model_dump(),
        "analysis": assessment(profile, strategy=s),
        "suggested_patches": (
            [{"title": "Reduce exposure", "patch": smaller}] if smaller else []
        ),
        "label": "Hypothetical full allocation before exits and fees",
        "scenarios": [
            {
                "change_pct": change,
                "profit_loss": _money(size * change / 100),
                "half_allocation": _money(size * change / 200),
            }
            for change in (-50, -30, -20, -10, 0, 10, 20, 30)
        ],
    }


def council(s, profile, body, history):
    plan = Plan(**s["plan"])
    views = []
    for investor in dict.fromkeys(
        [profile.get("investor"), "Warren Buffett", "Jim Simons", "Ray Dalio"]
    ):
        if investor not in SKILLS:
            continue
        perspective = assessment(
            profile | {"investor": investor}, strategy=s, replay=history
        )
        if investor == "Ray Dalio":
            patch = _smaller(plan)
        elif investor == "Jim Simons":
            patch = _stop(plan)
        else:
            patch = {"mode": "Watch"} if plan.mode != "Watch" else None
        views.append(
            {
                **perspective,
                "review": perspective["summary"],
                "suggested_patch": patch,
            }
        )
        if len(views) == 3:
            break
    return {
        **body.model_dump(),
        "label": "Illustrative research perspectives",
        "views": views,
    }
