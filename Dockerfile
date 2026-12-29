FROM python:3.11-slim
ENV TZ=UTC PYTHONDONTWRITEBYTECODE=1 AGNO_TELEMETRY=false PATH="/app/.venv/bin:$PATH"
WORKDIR /app
RUN pip install --no-cache-dir uv==0.10.6
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-cache
COPY inkling inkling
COPY migrations migrations
COPY alembic.ini .
RUN chmod -R a+rX inkling migrations alembic.ini pyproject.toml
USER 10001:10001
CMD ["uvicorn", "inkling.api:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
