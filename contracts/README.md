# Browser contract

Only routes listed in the handoff status are live. Other samples describe planned requests.
Same-origin JSON under /api. Keep the session cookie, read csrf_token from registration, login or GET /api/me/home, send X-CSRF-Token on authenticated writes. Use HTTPS or localhost in development. Errors contain detail. Ignore responses with a superseded request_id or version. Use UTC Unix seconds, USD decimal strings and percentage points. Treat stale preview data as a dated example. Never use the preview as a fill.

For a same-origin dev proxy preserve the browser Host and Origin. Cookies require a secure context. Use wss://<host>/events?after=<cursor> for replay and live notifications. Each message is a single Activity. GET /api/activity?after=<cursor> returns {events: Activity[]} in pages of 200.
