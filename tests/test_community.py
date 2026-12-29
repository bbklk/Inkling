from decimal import Decimal
from conftest import signup
from test_plans import prepare
from inkling.community import fee


def test_join_and_fees(monkeypatch):
    alex = signup("Alex")
    sam = signup("Sam")
    path, body = prepare(alex, monkeypatch)
    post = alex.post(
        "/api/community/publish",
        json=dict(**body, title="A test idea", thesis="Testing a dip"),
    ).json()
    assert "user_id" not in post
    assert len(sam.get("/api/discover").json()["posts"]) == 21
    target = "/api/community/" + post["id"]
    for _ in range(2):
        joined = sam.post(
            target + "/join",
            json=dict(request_id="new", amount="1000", confirmed_version=2),
        ).json()
        assert joined["strategy_id"] != body["strategy_id"]
    assert sam.get("/api/creator/earnings").json()["followers"] == 0
    assert alex.get("/api/creator/earnings").json()["aum"] == "1000.00"
    assert fee("100000", "1", 365 * 86400) == Decimal("1000")
    assert round(fee("100000", "1", 86400), 2) == Decimal("2.74")
    assert (
        sam.post(target + "/remix", json=dict(request_id="remix")).json()["plan"][
            "mode"
        ]
        == "Simulation"
    )
    assert len(alex.post(path + "/council", json=body).json()["views"]) == 3
    assert len(alex.post(path + "/stress", json=body).json()["scenarios"]) == 7
    comp = alex.post(path + "/compare", json=body).json()["comparisons"]
    assert len(comp) == 6 and len(set(v["data_version"] for v in comp.values())) == 1
