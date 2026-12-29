import os

from fastapi import FastAPI

from .market import Preview, now, preview

app = FastAPI(title="Inkling", version="0.1.0")


@app.get("/api/health")
def health():
    return dict(
        status="ok",
        version=os.getenv("RELEASE", "local"),
        contract=app.version,
        time=now(),
    )


@app.get("/api/preview")
def get_preview() -> Preview:
    return preview(now() // 10)
