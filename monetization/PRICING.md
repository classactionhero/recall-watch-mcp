# Pricing — Product Recall Watch (PROPOSALS, not yet approved)

Recorded at build time, 2026-12-30. Everything below is a
proposal in the build receipt; no price here is live billing
beyond the chassis paidRequired gate mechanics (a paid-tier
fleet key unlocks recall_monitor; what a paid-tier key costs is
set by the fleet key program, not by this server).

## Live shape from day one

- recall_check, recall_search, recall_latest: free (fleet caps:
  25 anonymous calls/day, 1,000/day with a free fleet key).
- All MCP resources (index, changes firehose, per-category,
  per-brand): free, subscribable. Per the free-resources study,
  resources are the attachment surface; they are never sold
  per-read.
- recall_watchlist: free on any fleet key, up to 5 watched terms.
- recall_monitor: paid-tier fleet key (paid, growth, data or
  license tier), gate live from day one via chassis v1.2.7
  paidRequired.

## Proposals

1. **recall_monitor at $9 per monitoring report** (the figure
   stamped in the tool's paidPrice today). Follows the fleet
   per-report convention (permits permit_history, $9 per address
   report, approved Dec 28, 2026). A report covers up to 50
   watched terms evaluated per call against the full FDA corpus
   and the 365-day CPSC window.
2. **$499/mo compliance license** (from the free-resources
   study): the scale rung for compliance SaaS and insurer or law
   firm platforms embedding the watch: watchlists to 500, the
   full change feed, and license-tier keys. Arranged off-server
   through the fleet key program; nothing to wire in this server
   beyond the license tier already passing the gate.
3. Watchlist caps as the tier ladder: 5 terms free key, 500
   terms paid tier. No per-term metering proposed; per-term
   pricing would fight the subscription shape of the product
   (the study: the watching is the product).

## Rules

Prices are proposals until the owner approves them. The gate being
live means unpaid callers get the paid_required envelope with
the proposed price named in it; if the owner sets a different
figure, the change is one line in tools.js (paidPrice) plus a
rebuild.
