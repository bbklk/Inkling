# Browser contract

Only routes listed in the handoff status are live. Other samples describe planned requests.
Same-origin JSON under /api. Keep the session cookie, read csrf_token from registration, login or GET /api/me/home, send X-CSRF-Token on authenticated writes. Use HTTPS or localhost in development. Errors contain detail. Ignore responses with a superseded request_id or version. Use UTC Unix seconds, USD decimal strings and percentage points. Treat stale preview data as a dated example. Never use the preview as a fill.

For a same-origin dev proxy preserve the browser Host and Origin. Cookies require a secure context. Use wss://<host>/events?after=<cursor> for replay and live notifications. Each message is a single Activity. GET /api/activity?after=<cursor> returns {events: Activity[]} in pages of 200.

POST /api/ideas with IdeaInput. Submit one {request_id,field,answer} at a time to /api/ideas/{id}/answers. POST {request_id} to /api/ideas/{id}/strategies for {request_id,strategies: Strategy[]}. Defaults are proposals. Review all fields. POST VersionRequest with patch (partial Plan) or instruction to /api/strategies/{id}/versions. POST VersionRequest to /backtest, /pause, /resume, /cancel, /close or /explain under the same strategy. POST Activation to /activate after a 30-day replay. A 409 means refresh the version or check readiness. A Testnet readiness failure never authorizes a fallback. GET /api/strategies/{id} restores strategy, versions and backtest. Use GET /api/me/home for dashboard summaries.

Use /compare, /stress and /council with VersionRequest. Public news metadata is available at GET /api/me/brief. GET /api/discover returns posts and following. GET /api/community/{id} returns a current replay. Both demo posts and other users’ public posts support Join and Remix. Publish a backtested version using VersionRequest plus title, thesis and optional fee_pct. Join a post using {request_id,amount,confirmed_version} or remix with {request_id,amount}. Following accrues illustrative fees on committed simulation AUM. The follower must separately replay and confirm their private simulation before any execution. No wallet transfer occurs.

## Public market preview

GET `/api/preview` keeps the rolling 96 closed ETH bars at 15-minute resolution. Add `symbol=BTC` for Bitcoin. Supplying `days=1` selects the last completed UTC day, with 96 bars. Values of 2 through 30 select whole UTC days at hourly resolution. For example, `/api/preview?symbol=BTC&days=30` returns 720 bars. An invalid symbol or range returns HTTP 422.

The response includes the first bar time `start` and exclusive end `end`. The separate `price` and `as_of` fields describe the current mid quote. An outage can return the dated ETH sample for one-day ETH previews only. Check `stale`, `source` and `fallback_reason` before displaying a live badge. Unavailable windows without a matching example return HTTP 503.

## Exact pullback statistics

New replays include chronological `daily_ranges` with the original opening price and minimum low of every UTC day represented in the sample, even on days with no trigger. Equities include trading days only. The `day_open` map indexes the same opens by date. For a simple drop, use `replay_reference.price` when present and the day's open otherwise. Count each day where the low is at or below the reference multiplied by one minus the drop in percentage points divided by 100. Use decimal arithmetic at the boundary. A trigger need not yield a fill. The server remains authoritative for composite rules and final results. Replays saved before this change may lack these fields.

## Research preferences

Use `GET /api/investors` for the public catalogue. Save one field at a time with authenticated `PUT /api/me/profile`, such as `{"investor":"Jim Simons"}`. Custom accepts a `philosophy` of up to 500 characters. Set `investor` to null for neutral analysis. Restore the selection from `GET /api/me/home`.

Idea creation, clarification, research, proposals, strategy details, edits, replay, comparisons, stress tests and explanations can include an optional `analysis` object. The council returns up to three views, with the selected investor first. Display the investor and source on each response. Use `understood.source` for extraction and `analysis.source` for the research question and counterargument. These can differ. Indicators identify items to investigate. A listed indicator alone does not establish that the data is available.

After changing lenses, use `POST /api/ideas/{id}/research` with `{request_id}` or the existing strategy explanation endpoint to review the same idea. Explicit user choices take precedence over candidate ranking. No profile update triggers a trade.

Start a new explicit ETH idea to use Testnet. A Simulation or Watch plan cannot be promoted in place. Legacy testnet drafts require a fresh proposal. Unsupported instructions and no-op edits return HTTP 422 without creating a version.

## From opinions to alternatives

For each new idea present the `question` and send one answer at a time. A user can preview alternatives before finishing clarification. Treat unanswered fields as proposals. Explicit focus outranks profile preferences.

Use `POST /api/ideas/{id}/comparison` with `{request_id, strategy_ids}` after generating proposals. Pass their IDs in display order. The service checks ownership and parent idea, reads each current version, and compares the same 30 completed UTC days. Match both ID and version before displaying rows. Omitting IDs compares provisional candidates without persisting a strategy. Neither form satisfies the replay requirement for activation.

For each row, check `error` before showing statistics. Percent returns and drawdown use a $10,000 account. A trigger day counts a day meeting the rule. The number of trades counts individual simulated fills, including exits. Watch rows report signal days only. For portfolio concerns display the `exposure.basis` with the scenarios. Signed losses assume the same percentage drop for each holding before costs or protective exits. The separate SPY comparisons are hypothetical.

## Integration details

- The public `GET /api/preview/replay?symbol=ETH&days=30&drop_pct=3` uses 15-minute bars, each UTC day's open, and the shared simulator. The raw preview may use hourly data. Use the replay endpoint for performance. This route never trades.
- `GET /api/me/persona` returns the current investor preference, reaction label, example and explanation. The server leaves unknown reactions unspecified. See `GET /api/investors` for stable IDs and display names. Store the investor's full name.
- Reloading `GET /api/me/home` preserves the visit summary. POST `{"cursor":123}` to `/api/me/visit` after showing the events, using the returned `since_last_visit_cursor`. Markers only move forward. Paginate remaining activity as needed.
- `GET /api/ideas/{id}` reopens a saved idea with its linked strategies. The same proposal request ID returns the original IDs and versions. Query strategy details for current versions. Use a fresh request ID after changing answers or preferences. Older strategies may lack `idea_id`. Avoid matching by text.
- Save one answer per request. Unsupported symbols, modes, exit periods and dollar amounts return HTTP 422. Daily instruments use 7 or 30 days. A move between daily and crypto instruments clears the previous exit. A proposal is an interpretation until the user edits, replays and confirms it.
- Compare, stress and council responses include server-supplied alternatives. Review a patch and submit it through the version endpoint. The explanation against the plan uses the same replay period. It is not independent validation. A missing or empty patch offers no change.
- Publish and remix retries should reuse the original request ID. POST to `/api/community/{id}/leave` or `/unpublish` with a request ID. Leaving stops future accrual, while a private copy remains independent. To change an allocation leave first, then follow again with a new request ID. Unpublishing removes public discovery. No profit sharing is collected. Portfolio returns and allocation returns have different denominators.

## Replay and order evidence

- Replay version 2 reads completed bars. The warmup precedes the window. Signals on 15-minute crypto bars use the last second of the bar. US daily signals use 16:00 Eastern, including early closes, with sessions supplied by the feed. A signal fills at the next available open. A known time limit can expire between sessions. Exits then precede scheduled purchases.
- The anonymous replay accepts `exit_minutes` of 5 (default), 60 or 1440. The five-minute example holds for at least one 15-minute bar if an exit is observed. A window can end before an exit. The last close marks any remaining exposure. Daily hits count distinct trigger dates independently of the single authorization.
- Each fill uses 5 basis points of adverse slippage in its execution price. Estimated fees on executed value are 4.5 basis points for crypto and 1 for equities. `fees` and `slippage` are shown separately in USD to eight decimals. Do not deduct either again. The display fields `profit_loss` and `trading_costs` are rounded to cents.
- Ratios use unrounded P&L. `profit_loss_exact` reports it to eight decimals. `total_return_pct` divides by the starting $10,000. `allocation_return_pct` divides by the full planned budget, even if only partly invested. The passive benchmark buys that budget at the first open without costs. `benchmark_return_pct` uses the same account denominator. `benchmark_price_return_pct` measures the underlying move. Drawdown is relative to the prior equity peak. `trade_count` counts fills. Win rate is null until a position closes.
- Re-run older unconfirmed 30-day replays before activating. A confirmation binds the reviewed plan and version to the data fingerprint and replay window. After confirmation the 30-day report is frozen. Use `/compare` for a fresh window. A different version needs its own replay and confirmation. Preserve the activation key on retries.
- `understood.testnet_eligible` checks the original wording only. Follow the clarification options and server readiness checks. Validate dollar amounts explicitly. A quantity in coins or shares cannot stand for USD. Ambiguous or unsupported constraints can require a new instruction. Research text is advisory. Execution uses the reviewed typed plan.
- `POST /api/strategies/{id}/explain` accepts an optional `question`. Questions about buying or selling in English or Chinese select the latest matching fill and its order reason. Other questions return the current evidence summary. The event cursor matches activity. The history includes all fills for the requested owner, strategy and version.
- New activation events distinguish `action=confirm` from `action=resume`. A watch trigger closes with `action=alert`. Fill events carry the execution side, aggregate quantity, volume-weighted price, fee, fill count and reduce-only flag. Portfolio lists all open positions and the most recent 100 fills and orders. Testnet cash tracks net flows in this ledger. It is not wallet buying power.
- An uncertain submission stays in reconciliation until the venue supplies matching evidence. Never retry with a new order ID. Position mismatch and reconciliation events report changes in wallet agreement. No external position is assigned automatically.

## Editing in context

POST the whole instruction in a single `/api/strategies/{id}/versions` request. Send the current version and strategy ID. The phrase “把金额减半，把跌幅增加两个百分点，其他条件保持不变。” changes a $100 allocation with a 3% drop to $50 with a 5% drop. “把金额减半” changes only the amount. A two-point increase is additive. A single version diff identifies the changed fields. The client should display both sides of that diff and request a new replay.

The bounded amendment schema carries a relative amount action and signed percentage-point change. The server validates both against the complete instruction and applies arithmetic to the current plan. `edit_source` identifies accepted Agno interpretation, local Rules, direct Patch or Restore. If the provider is down or disagrees, only independently recognized changes can proceed. Unsupported clauses, ambiguous compound triggers and fractional-cent budgets reject the entire update. A stale version returns 409.

Explicit simulation is retained in `understood.mode`, `answers.mode` and the proposal. Skip redundant mode prompts. Follow the returned question for the reference and exit. Never infer execution rights from a summary. Older saved strategies remain immutable.

## Portfolio and research

When the user chooses My portfolio, display `portfolio_context.summary` before hypothetical SPY alternatives. Cash, equity and signed and gross market exposure refer to that user's simulation ledger. A cash-only account has zero direct loss in the market decline scenarios. An explicit hypothetical comparison uses the supplied budget separately.

Use `analysis.indicators` for the current idea or strategy version. Catalogue indicators describe the general method. Research questions and counterarguments can revert to complete local sentences if a model response is incomplete or about another domain. Suggested indicators identify what to investigate. Only recorded fills and replay fields establish execution evidence. An unavailable news feed carries `news_status=unavailable` and an empty list. That state says nothing about whether events occurred.

## Reading the new replay fields

- `return_scope=isolated_replay` means a single strategy with idle cash. `allocation_return_pct` uses `allocation_usd`. `account_impact_usd` is the strategy contribution in dollars and `account_impact_pp` the contribution in percentage points of initial equity. `portfolio_return_pct` is the percentage change in the simulated portfolio's full equity. With one strategy and no other flows the last two rates have equal numerical values. These fields do not estimate the user's personal account return.
- Keep `trigger_days`, `entry_count`, `exit_count`, `round_trip_count` and `fill_count` separate. Read `trades[].role` for each fill, especially shorts. A staged entry can have several fills in one round trip.
- Show `requested_hold_minutes` beside `actual_hold_minutes` and `holding_note`. An open position has elapsed time and no realized holding duration. No entry has neither. A time exit with `holding_rounded_up=true` waited for the next available open.

## Community audience and creator income

Use the authenticated `GET /api/discover` response for the wall. The post summary includes `replay.data_version`, source and UTC bounds when available. A cold feed may return a null replay and a retry message. Never substitute a return or count in that case. Fetch `GET /api/community/{id}` for the full curve and individual fills.

| Field | Fictional demo post | Registered creator post |
| --- | --- | --- |
| `demo` and `simulated_activity` | Both true | Both false |
| `creator` | Stable fictional username | Registered username |
| `creator_profile` | Username, personality, bio and avatar with initials, foreground color, background and motif | Omitted |
| `created_at` | Fixed publication time seeded at first catalog use | Actual publication time |
| `follower_count`, `following_amount`, `remix_count` | Illustrative audience, AUM in simulated USD and remixes | Registered participants, simulated USD and actual remix actions |
| `creator_earnings`, `activity_as_of` | Illustrative USD fees through the snapshot at UTC midnight | Omitted. The owner sees private accruals under `/api/creator/earnings` |
| `registered_activity` | Counts and AUM from registered actions on this example only | Same three totals as the top-level fields |

Show the Demo badge and `activity_label` with fictional statistics. Never add the two sets of counts. No simulated identity is an account. No demo audience member generates a registered creator receipt. Real user actions always use simulated funds. The historical replay uses the plan and market bars independently of these statistics.

A participant can join or remix any of `demo-0` through `demo-19`. The demo flag identifies the source and never disables these two actions. A demo cannot be unpublished. A registered creator cannot join or remix their own post. Use `is_owner` for that check.

1. Send `POST /api/community/demo-0/join` with `{"request_id":"follow-1","amount":"100","confirmed_version":1}`. The receipt has `source_demo=true`, `fee_recipient="simulated_creator"` and the private strategy ID. A registered creator uses `fee_recipient="registered_creator"`. A mismatched public version returns 409.
2. Send `POST /api/community/demo-0/remix` with `{"request_id":"remix-1","amount":"50"}`. A remix makes a separate draft and never starts billing. Private strategy versions retain `source_post_id`, `source_creator` and `source_demo`. Neither action activates a strategy.
3. Send `POST /api/community/demo-0/leave` with `{"request_id":"leave-1"}`. This stops following and leaves the private copy untouched. Reusing a request ID replays the original receipt. Reload `/api/discover` for current following state. Use new IDs for new actions, including a rejoin.
4. For a registered creator, `GET /api/creator/earnings` reports active AUM, distinct active followers, current daily fee and cumulative accrued fees. Each interval earns allocation × annual percent × active seconds / (100 × 365 × 86400). Upon leaving, the interval closes, its daily fee goes to zero and accrued income remains visible. Rejoining opens a fresh interval.

## Recovery and execution evidence (additive to 0.4.0)

Create a distinct request ID for each new action. For network retries reuse the entire original body, including the request ID. Creation, answers, proposal generation and version edits keep receipts within the signed-in account and operation. A different payload under a successful ID returns HTTP 409. An in-progress model request returns 409 with Retry-After in seconds. Retry that exact request after the indicated delay. A disconnected client can safely retry. A crashed inference lease expires in two minutes.

1. POST /api/ideas with {"request_id":"start-1","text":"If ETH drops 3% today, buy $100. Simulation only."}. The new idea starts at idea_revision 0. quote_time is the time a usable mid was received. quote_source and quote_symbol identify the observation. A missing or mismatched instruction snapshot requires a new idea or an explicit UTC open choice.
2. POST /api/ideas/{id}/answers with {"request_id":"basis-1","expected_revision":0,"field":"basis","answer":"UTC open"}. The returned revision advances to 1. Render question and valid steps in order. A step records step_id, field, answer, question, revision and valid. Replaced choices include invalidated_at_revision and reason. Legacy steps at revision 0 may have unknown order and null question. The answers map includes explicit constraints from the original text.
3. Submit the exit with a new request ID and expected_revision 1. POST /api/ideas/{id}/strategies with {"request_id":"choices-1","expected_revision":2}. Older clients may omit expected_revision. A stale revision returns 409. Reload GET /api/ideas/{id} before retrying a changed decision. A replayed receipt can be older than the current draft. Never overwrite a newer view with it. A proposal retains its original version and idea_revision. Readiness is refreshed independently. Unconfirmed proposals from a superseded revision cannot be edited or activated.
4. Review the latest strategy, run its 30-day backtest and use a separate explicit confirmation. POST /api/strategies/{id}/explain with the strategy ID, version, request ID and optional question. The evidence object separates recommendation, rule, execution, and historical counts. Its top-level fill_count refers to the execution ledger. Historical bars do not prove a live execution. Unknown orders can have partial or full fills until reconciled.
5. Poll portfolio and the event cursor after reconnecting. Orders can expose reconciliation_started_at, last_checked_at, reconciliation_reason, reconciliation_checks, reconciliation_source, manual_review_requested_at, reconciliation_alerted_at and reconciliation_resolved_at. An unresolved order raises RECONCILIATION_ALERT once after 60 seconds. An operator review emits RECONCILIATION_REVIEW_REQUESTED. Neither event authorizes a resubmission. Continue to check the original client order ID. When reason_code is VENUE_UNAVAILABLE, prefer blocking_reason if supplied. Values include ENTRIES_PAUSED, WALLET_OCCUPIED and DAILY_LIMIT_REACHED. max_order_amount gives the available amount when known.

## Same-day historical entries

For a “today” plan, the historical replay tests each UTC day until the first eligible entry. The entry signal and next open must fall on the same UTC date. A final-bar touch counts towards trigger_days but requires a new signal on a later day. Exits still follow the filled position across midnight. An activated order retains its single original expires_at.

The optional replay_entry_policy distinguishes daily_until_first_entry, single_window and watch_only. Display no_entry_reason when supplied. The replay_version remains 2. Earlier confirmed replays remain attached to their confirmations. Old unconfirmed same-day reports without the new policy need a fresh 30-day replay before activation. The strategy detail endpoint returns a null backtest for these drafts.
