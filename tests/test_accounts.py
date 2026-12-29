from conftest import signup, client


def test_accounts():
    a, b = signup("Alex"), signup("Sam")
    assert a.get("/api/portfolio").json()["accounts"][0]["cash"] == "10000.00"
    p = "/api/me/profile"
    assert (
        a.put(
            p, json={"goal": "cash"}, headers={"origin": "https://other.test"}
        ).status_code
        == 403
    )
    assert (
        a.put(p, json={"goal": "cash"}, headers={"x-csrf-token": "bad"}).status_code
        == 403
    )
    assert a.put(p, json={"goal": "cash"}).is_success
    assert b.get("/api/me/home").json()["profile"] == {}
    assert a.post("/api/auth/logout").is_success
    assert a.get("/api/me/home").status_code == 401
    cred = dict(username="ALEX", password="example-only")
    assert a.post("/api/auth/register", json=cred).status_code == 409
    r = a.post("/api/auth/login", json=cred).json()
    assert a.get("/api/me/home").json()["profile"]["goal"] == "cash"
    other = client()
    assert other.post("/api/auth/login", json=cred).is_success
    assert a.post(
        "/api/auth/change-password",
        headers={"x-csrf-token": r["csrf_token"]},
        json=dict(current_password=cred["password"], new_password="changed-demo"),
    ).is_success
    assert other.get("/api/me/home").status_code == 401
    assert a.post("/api/auth/login", json=cred).status_code == 401
    with b.websocket_connect("wss://testserver/events") as ws:
        assert ws.receive_json()["cursor"] == 2
