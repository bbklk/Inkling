import os

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .auth import origin_ok, router
from .community import router as community
from .market import Preview, now, preview
from .strategies import router as strategies

app = FastAPI(title="Inkling", version="0.4.0")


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


@app.exception_handler(RequestValidationError)
async def validation_error(req, exc):
    return JSONResponse(
        {"detail": [{"loc": e["loc"], "msg": e["msg"]} for e in exc.errors()]}, 422
    )


@app.middleware("http")
async def guard(req: Request, call_next):
    if req.method not in ["GET", "HEAD", "OPTIONS"] and not origin_ok(req):
        return JSONResponse({"detail": "Invalid origin"}, 403)
    result = await call_next(req)
    result.headers["Cache-Control"] = "no-store"
    return result


app.include_router(router)

app.include_router(strategies)

app.include_router(community)
