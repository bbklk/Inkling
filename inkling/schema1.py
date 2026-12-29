"""First schema. Immutable strategy snapshots and per-owner JSON documents."""

from sqlalchemy import (
    JSON,
    Column,
    ForeignKey,
    Integer,
    MetaData,
    String,
    Table,
    UniqueConstraint,
)

metadata = MetaData()
users = Table(
    "users",
    metadata,
    Column("id", String, primary_key=True),
    Column("username", String, nullable=False),
    Column("normalized", String, nullable=False, unique=True),
    Column("password", String, nullable=False),
)


def owner():
    return Column("user_id", ForeignKey("users.id"), nullable=False, index=True)


sessions = Table(
    "sessions",
    metadata,
    Column("id", String, primary_key=True),
    owner(),
    Column("csrf", String, nullable=False),
    Column("expires", Integer, nullable=False),
)
events = Table(
    "execution_events",
    metadata,
    Column("cursor", Integer, primary_key=True),
    owner(),
    Column("time", Integer, nullable=False),
    Column("body", JSON, nullable=False),
)
tables = {}
for name in """investor_profiles onboarding_progress ideas agent_messages research_results clarifications
strategies strategy_versions strategy_conditions backtest_runs backtest_trades simulation_results
instruments market_snapshots news_references orders fills positions portfolios portfolio_snapshots
balance_ledger community_posts subscriptions remixes fee_ledger creator_statistics notifications
investment_journal predictions""".split():
    tables[name] = Table(
        name,
        metadata,
        Column("id", String, primary_key=True),
        owner(),
        Column("key", String, nullable=False),
        Column("time", Integer, nullable=False),
        Column("body", JSON, nullable=False),
        UniqueConstraint("user_id", "key"),
    )

# A catalog is shared by all users and has no login or account balance.
community_catalog = Table(
    "community_catalog",
    metadata,
    Column("catalog", String, primary_key=True),
    Column("launch_day", Integer, nullable=False),
)
