# Product Recall Watch — status

- **Live:** https://recall-watch-mcp.jzeichner.workers.dev (deployed 2026-12-30, chassis v1.3.1, resources extension ON — first fleet deployment)
- **What:** US product recalls from FDA (openFDA enforcement), CPSC (SaferProducts) and NHTSA as MCP tools + subscribable resources (per category, per brand, changes firehose with resources/updated notifications over the GET stream).
- **Tools (5):** recall_check (free verdict), recall_search (free), recall_latest (free), recall_watchlist (free, key-persisted, 5 free / 500 paid tier), recall_monitor (paidRequired, $9/report PROPOSAL, free taste = per-term corpus counts).
- **Resources:** recalls://index, recalls://changes, recalls://category/{food,drugs,medical-devices,consumer-products,vehicles}, recalls://brand/{brand} (+ template).
- **Data:** live upstream at call time; corpus (newest 100/FDA center, CPSC 180 days, NHTSA seed set of 12 best-selling models × 2 model years) cached 15 min in-isolate. Verdict searches query the full upstream corpora, not just the corpus.
- **History:** daily recorder at ~/workspace/mcp-fleet/recall-watch-build-2026-12-30/recorder.py (first snapshot 2026-12-30, 250 records in the change window). Cron wiring is a follow-up (see build receipt).
- **Fleet registration:** health_check.py LIVE set (added 2026-12-30); portal page /servers/recall-watch live. NOT submitted to any directory/registry yet.
- **Build receipt:** ~/workspace/mcp-fleet/recall-watch-build-2026-12-30/RECEIPT.md (sources/terms, chassis-extension notes, probe evidence, pricing proposals).
- **Golden:** recall_check "Vuly Play" -> cpsc:27137 (GOLDEN.md).
