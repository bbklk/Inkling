# Browser contract

Only routes listed in the handoff status are live. Other samples describe planned requests.
Same-origin JSON under /api. Keep the session cookie, read csrf_token from registration, login or GET /api/me/home, send X-CSRF-Token on authenticated writes. Use HTTPS or localhost in development. Errors contain detail. Ignore responses with a superseded request_id or version. Use UTC Unix seconds, USD decimal strings and percentage points. Treat stale preview data as a dated example. Never use the preview as a fill.

For a same-origin dev proxy preserve the browser Host and Origin. Cookies require a secure context. Use wss://<host>/events?after=<cursor> for replay and live notifications. Each message is a single Activity. GET /api/activity?after=<cursor> returns {events: Activity[]} in pages of 200.

POST /api/ideas with IdeaInput. Submit one {request_id,field,answer} at a time to /api/ideas/{id}/answers. POST {request_id} to /api/ideas/{id}/strategies for {request_id,strategies: Strategy[]}. Defaults are proposals. Review all fields. POST VersionRequest with patch (partial Plan) or instruction to /api/strategies/{id}/versions. POST VersionRequest to /backtest, /pause, /resume, /cancel, /close or /explain under the same strategy. POST Activation to /activate after a 30-day replay. A 409 means refresh the version or check readiness. A Testnet readiness failure never authorizes a fallback. GET /api/strategies/{id} restores strategy, versions and backtest. Use GET /api/me/home for dashboard summaries.
