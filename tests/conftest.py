import os
import tempfile
import pytest
from fastapi.testclient import TestClient

tmp = tempfile.TemporaryDirectory(dir="/dev/shm" if os.path.isdir("/dev/shm") else None)
os.environ["DATABASE_URL"] = "sqlite:///" + tmp.name + "/test.db"
for name in [
    "PUBLIC_ORIGIN",
    "REDIS_URL",
    "HL_API_PRIVATE_KEY",
    "OPENAI_API_KEY",
    "MODEL_API_KEY",
]:
    os.environ.pop(name, None)
from inkling.api import app
from inkling.db import engine, metadata


@pytest.fixture(autouse=True)
def empty():
    metadata.create_all(engine)
    yield
    metadata.drop_all(engine)


def client():
    return TestClient(
        app, base_url="https://testserver", headers={"origin": "https://testserver"}
    )


def signup(name):
    c = client()
    r = c.post("/api/auth/register", json=dict(username=name, password="example-only"))
    assert r.status_code == 200, r.text
    c.headers["X-CSRF-Token"] = r.json()["csrf_token"]
    return c
