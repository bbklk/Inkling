"""Run with uv run python -m tests.postgres_recovery. Requires Docker and a local postgres:16-alpine image."""

import os
import secrets
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal

from fastapi.testclient import TestClient


def docker(*args, **kwargs):
    return subprocess.check_output(["docker", *args], text=True, **kwargs).strip()


def orchestrate():
    name = "inkling-recovery-" + secrets.token_hex(6)
    password = secrets.token_hex(24)
    env = {
        "POSTGRES_PASSWORD": password,
        "PATH": os.environ["PATH"],
        "AGNO_TELEMETRY": "false",
    }
    docker(
        "run",
        "--pull=never",
        "-d",
        "--name",
        name,
        "-e",
        "POSTGRES_PASSWORD",
        "-p",
        "127.0.0.1::5432",
        "postgres:16-alpine",
        env=dict(os.environ, POSTGRES_PASSWORD=password),
    )
    try:
        for phase in ("submit", "recover"):
            if phase == "recover":
                docker("restart", name)
            for _ in range(80):
                try:
                    docker(
                        "exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"
                    )
                    break
                except subprocess.CalledProcessError:
                    time.sleep(0.25)
            else:
                raise TimeoutError("Postgres not ready")
            port = int(docker("port", name, "5432/tcp").split(":")[-1])
            env["DATABASE_URL"] = (
                f"postgresql+psycopg://postgres:{password}@127.0.0.1:{port}/postgres"
            )
            subprocess.run(
                [sys.executable, "-m", "tests.postgres_recovery", phase],
                env=env,
                check=True,
            )
    finally:
        docker("rm", "-f", "-v", name)


def phase(recover):
    # Never use a configured project database or exchange on this path.
    if not os.environ.get("POSTGRES_PASSWORD") or not os.environ.get(
        "DATABASE_URL", ""
    ).startswith(
        "postgresql+psycopg://postgres:"
        + os.environ["POSTGRES_PASSWORD"]
        + "@127.0.0.1:"
    ):
        raise RuntimeError("Use the standalone runner")
    from inkling import strategies, venue, worker
    from inkling.api import app
    from inkling.db import engine, metadata
    from inkling.history import DAY, MarketDataProvider
    from inkling.market import Bar

    metadata.create_all(engine)
    base = "https://testserver"

    def client():
        return TestClient(app, base_url=base, headers={"origin": base})

    def login(name):
        c = client()
        auth = "login" if recover else "register"
        res = c.post(
            "/api/auth/" + auth, json={"username": name, "password": "isolated-fixture"}
        )
        res.raise_for_status()
        c.headers["X-CSRF-Token"] = res.json()["csrf_token"]
        return c

    alex, sam = login("Alex"), login("Sam")
    price = Bar(time=0, open=100, high=100, low=100, close=100, volume=100)
    strategies.info = lambda *_: {"ETH": "100"}
    venue.status = lambda *_: venue.readiness("READY", 1)
    worker.feed = lambda *_: (Decimal(100), [price], Decimal(100), worker.now())
    worker.info = lambda *_: {"ETH": "100"}
    MarketDataProvider.history = staticmethod(
        lambda symbol, days, end: (
            [
                price.model_copy(update={"time": t})
                for t in range(end - days * DAY, end, 900)
            ],
            "fixture",
        )
    )

    def denied(*_):
        raise SystemExit("Unexpected venue call after restart")

    venue.send = denied
    venue.reconcile = denied

    if not recover:
        from threading import Event
        from sqlalchemy import select
        from inkling.schema1 import tables

        def other_tab():
            other = client()
            other.cookies.update(alex.cookies)
            other.headers["X-CSRF-Token"] = alex.headers["X-CSRF-Token"]
            return other

        entered, release = Event(), Event()
        original = strategies.analyze
        calls = []

        def slow(*args):
            calls.append(1)
            entered.set()
            assert release.wait(10)
            return original(*args)

        strategies.analyze = slow
        payload = dict(request_id="concurrent", text="Buy ETH")
        with ThreadPoolExecutor(max_workers=8) as pool:
            task = pool.submit(other_tab().post, "/api/ideas", json=payload)
            assert entered.wait(5)
            try:
                concurrent = list(
                    pool.map(
                        lambda _: other_tab().post("/api/ideas", json=payload), range(7)
                    )
                )
                assert all(
                    x.status_code == 409 and x.headers.get("retry-after") == "2"
                    for x in concurrent
                )
            finally:
                release.set()
            saved = task.result().json()
        assert (
            calls == [1]
            and saved == alex.post("/api/ideas", json=payload).json()
            and len(calls) == 1
        )
        strategies.analyze = original
        draft = "/api/ideas/" + saved["idea_id"]
        assert sam.get(draft).status_code == 404
        assert (
            alex.post("/api/ideas", json=payload | {"text": "Different"}).status_code
            == 409
        )
        assert (
            sam.post("/api/ideas", json=payload).json()["idea_id"] != saved["idea_id"]
        )
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(
                pool.map(
                    lambda amount: other_tab().post(
                        draft + "/answers",
                        json=dict(
                            request_id=amount,
                            field="amount",
                            answer=amount,
                            expected_revision=0,
                        ),
                    ),
                    ["20", "50"],
                )
            )
        assert sorted(r.status_code for r in responses) == [200, 409]
        alex.put("/api/me/profile", json={"investor": "Jim Simons"}).raise_for_status()
        entered.clear()
        release.clear()
        orig_review = strategies.guided_review

        def delayed(profile, idea):
            if idea["idea_revision"] == 2:
                entered.set()
                assert release.wait(8)
                return {"source": "Agno", "summary": "stale"}
            raise TimeoutError

        strategies.guided_review = delayed
        with ThreadPoolExecutor() as pool:
            update = dict(
                request_id="slow", field="amount", answer="30", expected_revision=1
            )
            task = pool.submit(other_tab().post, draft + "/answers", json=update)
            assert entered.wait(5)
            try:
                onward = other_tab().post(
                    draft + "/answers",
                    json=update
                    | dict(request_id="fast", answer="40", expected_revision=2),
                )
                assert onward.status_code == 200 and not task.done()
            finally:
                release.set()
            assert task.result().json()["analysis"]["source"] == "Rules"
        strategies.guided_review = orig_review
        with engine.connect() as conn:
            row = conn.scalar(
                select(tables["ideas"].c.body).where(
                    tables["ideas"].c.key == saved["idea_id"]
                )
            )
            assert (
                row["idea_revision"] == 3
                and row["analysis"]["source"] == "Rules"
                and row["answers"]["amount"] == "40"
            )
        print(
            "PASS 8 creates, one inference, two tabs with 200/409, lock-free delayed model and owner isolation"
        )

        request = {"request_id": "fixture"}
        idea = alex.post(
            "/api/ideas", json=dict(**request, text="Buy $20 of ETH now")
        ).json()
        url = "/api/ideas/" + idea["idea_id"]
        alex.post(
            url + "/answers", json=dict(**request, field="mode", answer="Testnet")
        ).raise_for_status()
        sid = alex.post(url + "/strategies", json=request).json()["strategies"][0][
            "strategy_id"
        ]
        endpoint = "/api/strategies/" + sid
        revision = dict(**request, strategy_id=sid, version=1)
        alex.post(endpoint + "/backtest", json=revision).raise_for_status()
        confirm = dict(**revision, idempotency_key="one-receipt", confirmed_version=1)

        def fire(_):
            other = client()
            other.cookies.update(alex.cookies)
            other.headers["X-CSRF-Token"] = alex.headers["X-CSRF-Token"]
            return other.post(endpoint + "/activate", json=confirm).status_code

        with ThreadPoolExecutor(max_workers=8) as pool:
            assert list(pool.map(fire, range(8))) == [200] * 8
        assert sam.post(endpoint + "/activate", json=confirm).status_code == 404
        assert (
            alex.post(
                endpoint + "/activate",
                json=confirm | {"idempotency_key": "second-attempt"},
            ).status_code
            == 409
        )

        def crash(order):
            # The client ID must already be durable before a network write.
            assert (
                order["cloid"]
                == alex.get("/api/portfolio").json()["orders"][0]["cloid"]
            )
            raise SystemExit("lost response")

        venue.send = crash
        try:
            worker.tick()
        except SystemExit as exc:
            assert str(exc) == "lost response"
        else:
            raise AssertionError("Did not simulate an interrupted submission")
        assert alex.get(endpoint).json()["strategy"]["status"] == "ORDER_SUBMITTED"
        print(
            "PASS 8 concurrent confirmations, 1 durable submission, crash before acknowledgement"
        )
    else:
        home = alex.get("/api/me/home").json()
        saved = next(i for i in home["ideas"] if i["text"] == "Buy ETH")
        assert saved["idea_revision"] == 3 and saved["answers"]["amount"] == "40"
        assert len(saved["steps"]) == 3 and [s["valid"] for s in saved["steps"]] == [
            False,
            False,
            True,
        ]
        print(
            "PASS PostgreSQL restart restores the selected branch and invalidation history"
        )
        portfolio = alex.get("/api/portfolio").json()
        assert len(portfolio["orders"]) == 1 and not portfolio["fills"]
        order = portfolio["orders"][0]
        sid = order["strategy_id"]
        endpoint = "/api/strategies/" + sid
        assert sam.get(endpoint).status_code == 404
        assert not sam.get("/api/portfolio").json()["orders"]
        venue.reconcile = lambda _: ("RECONCILING", [])
        worker.tick()
        assert alex.get(endpoint).json()["strategy"]["status"] == "RECONCILING"

        def found(item):
            assert item["cloid"] == order["cloid"]
            return "PARTIALLY_FILLED", [
                dict(
                    oid="42",
                    trade_id="7",
                    time=worker.now(),
                    quantity="0.1",
                    price="100",
                    fee="0.01",
                )
            ]

        venue.reconcile = found
        worker.tick()
        worker.tick()
        state = alex.get("/api/portfolio").json()
        assert (
            len(state["fills"]) == len(state["orders"]) == len(state["positions"]) == 1
        )
        assert Decimal(state["positions"][0]["quantity"]) == Decimal("0.1")
        assert alex.get(endpoint).json()["strategy"]["status"] == "MONITORING"
        events = alex.get("/api/activity").json()["events"]
        for kind in ("ACTIVE", "ORDER_SUBMITTED", "PARTIALLY_FILLED"):
            assert sum(e["type"] == kind for e in events) == 1
        assert not sam.get("/api/portfolio").json()["fills"]
        print(
            "PASS fresh Python process and restarted PostgreSQL, partial fill reconciled once, private ledgers"
        )
    engine.dispose()


if __name__ == "__main__":
    if len(sys.argv) == 1:
        orchestrate()
    else:
        phase(sys.argv[1] == "recover")
