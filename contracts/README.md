# Browser contract

Only routes listed in the handoff status are live. Other samples describe planned requests.
Same-origin JSON under /api. Keep the session cookie, read csrf_token from registration, login or GET /api/me/home, send X-CSRF-Token on authenticated writes. Use HTTPS or localhost in development. Errors contain detail. Ignore responses with a superseded request_id or version. Use UTC Unix seconds, USD decimal strings and percentage points. Treat stale preview data as a dated example. Never use the preview as a fill.

For a same-origin dev proxy preserve the browser Host and Origin. Cookies require a secure context. Use wss://<host>/events?after=<cursor> for replay and live notifications. Each message is a single Activity. GET /api/activity?after=<cursor> returns {events: Activity[]} in pages of 200.

POST /api/ideas with IdeaInput. Submit one {request_id,field,answer} at a time to /api/ideas/{id}/answers. POST {request_id} to /api/ideas/{id}/strategies for {request_id,strategies: Strategy[]}. Defaults are proposals. Review all fields. POST VersionRequest with patch (partial Plan) or instruction to /api/strategies/{id}/versions. POST VersionRequest to /backtest, /pause, /resume, /cancel, /close or /explain under the same strategy. POST Activation to /activate after a 30-day replay. A 409 means refresh the version or check readiness. A Testnet readiness failure never authorizes a fallback. GET /api/strategies/{id} restores strategy, versions and backtest. Use GET /api/me/home for dashboard summaries.

Use /compare, /stress and /council with VersionRequest. Public news metadata is available at GET /api/me/brief. GET /api/discover returns posts and following. GET /api/community/{id} returns a current replay. Demo posts are read-only. Publish a backtested version using VersionRequest plus title, thesis and optional fee_pct. Join a user post using {request_id,amount,confirmed_version} or remix with {request_id,amount}. Following accrues illustrative fees on committed simulation AUM. The follower must separately replay and confirm their private simulation before any execution. No wallet transfer occurs.

## Public market preview

GET `/api/preview` keeps the rolling 96 closed ETH bars at 15-minute resolution. Add `symbol=BTC` for Bitcoin. Supplying `days=1` selects the last completed UTC day, with 96 bars. Values of 2 through 30 select whole UTC days at hourly resolution. For example, `/api/preview?symbol=BTC&days=30` returns 720 bars. An invalid symbol or range returns HTTP 422.

The response includes the first bar time `start` and exclusive end `end`. The separate `price` and `as_of` fields describe the current mid quote. An outage can return the dated ETH sample for one-day ETH previews only. Check `stale`, `source` and `fallback_reason` before displaying a live badge. Unavailable windows without a matching example return HTTP 503.

## Exact pullback statistics

New replays include chronological `daily_ranges` with the original opening price and minimum low of every UTC day represented in the sample, even on days with no trigger. Equities include trading days only. The `day_open` map indexes the same opens by date. For a simple drop, use `replay_reference.price` when present and the day's open otherwise. Count each day where the low is at or below the reference multiplied by one minus the drop in percentage points divided by 100. Use decimal arithmetic at the boundary. A trigger need not yield a fill. The server remains authoritative for composite rules and final results. Replays saved before this change may lack these fields.

## Research preferences

Use `GET /api/investors` for the public catalogue. Save one field at a time with authenticated `PUT /api/me/profile`, such as `{"investor":"Jim Simons"}`. Custom accepts a `philosophy` of up to 500 characters. Set `investor` to null for neutral analysis. Restore the selection from `GET /api/me/home`.

Idea creation, clarification, research, proposals, strategy details, edits, replay, comparisons, stress tests and explanations can include an optional `analysis` object. The council returns up to three views, with the selected investor first. Display the investor and source on each response. Use `understood.source` for extraction and `analysis.source` for the research question and counterargument. These can differ. Indicators identify items to investigate. A listed indicator alone does not establish that the data is available.

After changing lenses, use `POST /api/ideas/{id}/research` with `{request_id}` or the existing strategy explanation endpoint to review the same idea. Explicit user choices take precedence over candidate ranking. No profile update triggers a trade.

A switch from Simulation or Watch to Testnet requires a patch that explicitly supplies `symbol`, `side`, `amount` and `entry` alongside the mode, followed by a new replay and confirmation. An unqualified change of mode returns HTTP 422.

## From opinions to alternatives

For each new idea present the `question` and send one answer at a time. A user can preview alternatives before finishing clarification. Treat unanswered fields as proposals. Explicit focus outranks profile preferences.

Use `POST /api/ideas/{id}/comparison` with `{request_id, strategy_ids}` after generating proposals. Pass their IDs in display order. The service checks ownership and parent idea, reads each current version, and compares the same 30 completed UTC days. Match both ID and version before displaying rows. Omitting IDs compares provisional candidates without persisting a strategy. Neither form satisfies the replay requirement for activation.

For each row, check `error` before showing statistics. Percent returns and drawdown use a $10,000 account. A trigger day counts a day meeting the rule. The number of trades counts individual simulated fills, including exits. Watch rows report signal days only. For portfolio concerns display the `exposure.basis` with the scenarios. Signed losses assume the same percentage drop for each holding before costs or protective exits. The separate SPY comparisons are hypothetical.
