import os
from typing import Literal

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .account_contracts import HealthResponse
from .auth import origin_ok, router
from .community import router as community
from .market import Preview, now, preview
from .strategies import router as strategies
from .welcome import router as welcome

app = FastAPI(title="Inkling", version="0.4.0")


@app.get("/api/health", responses={200: {"model": HealthResponse}})
def health():
    return dict(
        status="ok",
        version=os.getenv("RELEASE", "local"),
        contract=app.version,
        time=now(),
    )


@app.get(
    "/api/preview",
    responses={503: {"description": "Requested market data unavailable"}},
)
def get_preview(
    symbol: Literal["ETH", "BTC"] = "ETH",
    days: int | None = Query(
        default=None,
        ge=1,
        le=30,
        description="Completed UTC days. Omit for the most recent 96 closed 15m bars.",
    ),
) -> Preview:
    return preview(now() // 10, symbol, days)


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
app.include_router(welcome)
