# Inkling

Explore a market idea, edit a rule, replay the last 30 completed UTC days and decide whether to run it. The browser, API and worker share a single versioned plan. All funds are simulated or Hyperliquid **testnet** funds.

## Start from a fresh clone

Install Docker with Compose v2 and allow outbound HTTPS for public market data. In a new shell run

```sh
git clone https://github.com/bbklk/Inkling.git
cd Inkling
export DB_PASSWORD="$(openssl rand -hex 24)"
export RELEASE="$(git rev-parse HEAD)"
docker compose up --build --wait
curl -fsS http://localhost:18481/api/health
```

Open **http://localhost:18481** in a modern browser. Use localhost for the secure development cookie. Keep DB_PASSWORD stable for the life of the database volume. Save it in a private environment file outside this checkout for subsequent starts. To stop, run `docker compose down`. This preserves the database. Use a different Compose project and port for an isolated installation. The gateway listens on loopback. For remote access, terminate TLS at a trusted proxy, preserve Host, allow WebSocket upgrades and set PUBLIC_ORIGIN to the exact HTTPS origin without a trailing slash.

1. Register as Alex with a new password. Try “Buy $20 of ETH now” or “If ETH drops 3% today, buy $100 of it.”
2. Choose the reference price if prompted, **Simulation** and a timed exit. Inspect the proposal and save an amount change.
3. Replay 30 days. Check the assumptions, mode, trigger and exit. Confirm the displayed version. The worker runs independently of the browser.
4. Refresh after several seconds. Ask why, inspect the order and close an open position. Log out and sign back in to restore your notebook. Use another browser profile for Sam.

The gateway builds the desktop client from `web/` with Node 24 and its npm lockfile. The Preview menu controls the idea route and illustrated figures. Open `/?preview=on` or `/?preview=off` to compare them. To run frontend tests locally, use `cd web && npm ci --ignore-scripts && npm test && npm run build`. The broader research, profile and community endpoints are documented in [contracts](contracts/README.md). Send same-origin JSON with a session cookie and X-CSRF-Token. The preview has a dated fallback. Missing history blocks replay.

## Choose an investor lens

Select **Investor lens**, then **Save lens**. Try the Biotech example with Warren Buffett. Look for the question about patent expiry. Switch to Jim Simons and click **Research** to evaluate a breakout after costs. The exact wording varies with the model. Use **Ask why** to apply the current perspective to a saved strategy. Choose Custom for a personal philosophy or clear the selection to return to neutral analysis.

The [eight local skills](inkling/investors) are original research prompts informed by publicly documented approaches, including [InvestorSkills](https://github.com/questflowai/investorskills/tree/2844d7809a73c01e769c8c1c7ae8189788db4d9e/skills). Each named skill links its sources. These educational examples imply no affiliation, endorsement or reproduction of proprietary models. No remote skill code runs.

A separate research request can refine the question and counterargument using the idea, clarifications, an evidence summary and, for Custom, the supplied philosophy. Avoid putting secrets in those fields. Local checks, proposal ranking and replay explanations remain available without model access. Changing a lens leaves existing plans and confirmations intact.

## Configuration and boundaries

- Rules work without a model. Set MODEL_API_KEY, MODEL_BASE_URL and MODEL_ID on the API. MODEL_WIRE_API defaults to responses. Set it to chat for Chat Completions. Use one OpenAI-compatible model with structured output. When a provider replies with HTTP 429, the API honors the retry window and uses rules. It never switches to a different model. The model can propose an interpretation and research questions. The response marks whether the model or rules produced it.
- Public crypto data comes from [Hyperliquid Testnet](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint). Equity replays use daily public OHLCV from Yahoo Finance or an optional read-only Qlib directory set via QLIB_ROOT. Public feed metadata links to publishers through Google News or the Federal Reserve. Data rights and availability vary by provider.
- Only an isolated testnet worker can sign. Leave INKLING_SIGNER unset for ordinary use. For an authorized demo set it to demo, with HL_ACCOUNT_ADDRESS, HL_API_WALLET_ADDRESS and HL_API_PRIVATE_KEY for a dedicated delegated testnet wallet. Never supply a master key. Keep credentials out of Git. The account must be unified, ETH leverage must already be 1× and the account must be free of conflicting positions and orders. Only ETH is enabled for testnet execution. The worker uses the [official SDK](https://github.com/hyperliquid-dex/hyperliquid-python-sdk) and bounded IOC orders.
- Set PAUSE_NEW=1 and recreate the worker to stop entries while maintaining exits. EMERGENCY_CLOSE=1 also requests exits for tracked positions. Investigate unknown orders by client ID before making changes. Never run parallel signers against one wallet.
- Simulated fills use the latest available mid or dated equity close with estimated costs. A simulation account starts with $10,000. The shared testnet ledger tracks each user's trade cash flows, not wallet balances. Following is simulated. Fee estimates never transfer funds.

## Development

Python 3.11 and uv are sufficient for tests. The test suite uses a disposable SQLite database and fixture quotes.

```sh
uv sync --frozen --python 3.11
uv run --frozen pytest -q
```

For local API development, set DATABASE_URL to a dedicated PostgreSQL database using the postgresql+psycopg scheme and REDIS_URL to a dedicated Redis instance. Run `uv run alembic upgrade head`, `uv run uvicorn inkling.api:app` and in a second terminal `uv run python -m inkling.worker`. The gateway serves the browser and proxies /api and /events.

## Reading a replay

The chart starts with $10,000. The passive benchmark invests the same dollar budget. For a “today” condition, the replay checks each completed UTC day until the first tradable signal with a same-day next open. It simulates one run. A live instruction still expires at the next UTC midnight and never renews. The trigger count covers the whole historical window. Signals inspect completed bars and fill at the following open. A five-minute hold rounds up to one 15-minute crypto bar. Fees and slippage are estimates. Funding, dividends, borrow costs and intrabar ordering are omitted. A short, selected window cannot establish an investment edge. No strategy is optimized on its displayed replay.

## Start with an opinion

| Try this idea | Choose an interpretation | What to check |
|---|---|---|
| I think Anthropic is overvalued. | AI sector decline | Compare a simulated QQQ short with indirect company exposures and an alert. None measures private valuation directly. |
| Biotech is going to be massive. | Gradual entry | Compare four weekly XBI entries with a single allocation, a company and a breakout. Try **Make it safer** and **Edit & replay** to inspect the change. |
| I’m nervous about the market this month. | Hypothetical portfolio | Compare losses at full and half exposure. Choose My portfolio for a separate stress estimate on open simulation positions. |
| 以太坊接飞刀 | RSI recovery | Compare a rebound, RSI crossing 30 and a trend with volume. Decide whether to watch or simulate. |

The same workflow supports market themes such as interest rates, utility demand from data centers, semiconductor demand, gold and Bitcoin adoption. The parser recognizes a limited vocabulary in English and Chinese. A signal is a testable interpretation of a phrase. For example, volume can flag unusual activity but cannot identify a news event. Unverified event timing and unspecified holdings lead to watch proposals. Check each assumption before confirming.

## Reproducing the recovery audit

Run `uv run --frozen pytest -q` for the offline suite. With Docker and a local `postgres:16-alpine` image, run `uv run --frozen python -m tests.postgres_recovery` from the repository root. It creates a disposable database, races eight HTTP confirmations, interrupts the process after the durable submission record, restarts PostgreSQL and verifies a partial fill in a fresh process. The venue is simulated. The test needs no signing key or model credentials.

See the [replay and order evidence](contracts/README.md#replay-and-order-evidence) for denominators, fee assumptions and recovery semantics. If the exchange cannot resolve an order ID, investigate the exchange record before considering another order. A missing acknowledgement does not establish rejection.

## Community examples

The signed-in Discover API includes 20 fictional creators with labeled audience statistics. Their profiles and audience do not change strategy performance. Historical results come from 30 completed UTC days of market bars. Follow or remix any example to create a private simulation draft. Joining a registered creator also starts a time-based simulated management fee. Leaving stops further fees and preserves the accrued amount.

For the API flow and the two sources of activity, see [community audience and creator income](contracts/README.md#community-audience-and-creator-income). The catalog start day is persisted by the first successful request after migration 002. Existing deployments should run `alembic upgrade head` before starting the new API. Docker Compose runs migrations on startup.

Run `uv run --frozen pytest -q tests/test_community*.py tests/test_seeded_community_api.py tests/test_creator_lifecycle.py` to exercise every demo ID, registered-user billing, replay consistency, isolation and retries without sending an order.

### Reconnect and reconcile

A retry of the same idea, answer, proposal request or edit uses its original request ID and payload. New decisions need new IDs. See [the recovery contract](contracts/README.md#recovery-and-execution-evidence-additive-to-040). Running the isolated PostgreSQL exercise with `uv run python -m tests.postgres_recovery` requires Docker and the postgres:16-alpine image. It runs fake exchange calls only.

For a Testnet order with no definitive receipt, keep new entries paused and inspect the portfolio and activity. Compare the original client order ID, venue history, open orders, fills and the signed wallet position. A missing order alone proves nothing. After 60 seconds the worker emits one alert and continues checking. An operator with access to the application database can request a read-only review using `docker compose exec api python -m inkling.worker --review-order <cloid>`. This records a review request. The existing worker checks the evidence. Never resubmit the order, clear a pending record manually or start a second signer.

Optional model inference uses the configured model only. The default is GPT-6 Luna on Responses. Set MODEL_ID explicitly for another compatible provider. Invocation metrics include elapsed milliseconds, the outcome and token counts where reported. With Redis the daily call budget defaults to 250. Provider failures and budget exhaustion leave deterministic rules available. Model output cannot authorize an order.
