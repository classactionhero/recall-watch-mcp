# Privacy — Product Recall Watch MCP

Last updated December 30, 2026.

Operated by Class Action Hero. Contact: classactionherohq@proton.me
MCP endpoint: https://recall-watch-mcp.jzeichner.workers.dev/mcp
Registry name: app.classactionhero/recall-watch

## Cookies

**This server sets no cookies.** Cloudflare, which hosts the
server, may set cookies under its own policy.

## What the server receives when you call it

- **Tool-call arguments**: product names, brand names, UPCs, lot
  codes, and vehicle make, model and year values. Text queries are
  forwarded to the FDA openFDA API as the search, because FDA
  records are searched over the full upstream corpus at call time.
  CPSC and NHTSA data is read from their public APIs.
- **Resource reads and subscriptions**: the resource URIs you
  read, and the URIs you subscribe to. Subscriptions are stored
  against a hash of your API key when you send one, or against a
  session fingerprint (IP range plus client identity, hashed)
  when you do not. They exist so the server can notify you about
  the URIs you asked to watch, and for no other purpose.
- **Watchlists**: the terms you save with recall_watchlist or
  recall_monitor, stored against the SHA-256 hash prefix of your
  fleet API key. The raw key is never stored or logged by this
  server.
- **Tool-call metadata**: per-tool and per-day call counts in
  aggregate (fleet ToolStats store, operator-only).
- **API key identifier, if you use a key.** Anonymous callers are
  limited to 25 tool calls per day per IP address. A free fleet
  API key raises the limit to 1,000 per day; send it as an
  Authorization: Bearer header. Only a SHA-256 hash prefix of the
  key is kept. Keys are issued at https://classactionhero.app/api/ .

## What the server does not do

No sale of data. No advertising or third-party trackers. Recall
records are US government public records, republished as the
agencies publish them. A no-match verdict is reported as absence
of a matching record in the sources searched, never as a
guarantee that a product is safe.

## Retention

Aggregate per-tool, per-day counts; per-key-hash daily limit
counters; subscriptions and watchlists until you remove them
(unsubscribe, remove the term, or write to the contact above).
Recall records themselves are the agencies' public records;
corrections to them belong to the publishing agency (FDA, CPSC
or NHTSA).

## What this server's tools access

recall_check and recall_search query the FDA openFDA enforcement
APIs (food, drug and device) and the CPSC SaferProducts.gov
recall API at call time, and the NHTSA recalls API when a vehicle
is given. recall_latest, the MCP resources, and watchlist checks
read a recent corpus assembled from the same sources (FDA newest
100 reports per center, CPSC last 180 days, NHTSA campaigns for a
disclosed seed set of best-selling models), cached for 15
minutes.
