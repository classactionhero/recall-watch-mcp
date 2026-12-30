# Product Recall Watch — MCP server

Is this product under recall? Live US recall records from FDA
(openFDA enforcement reports: food, drugs, medical devices), CPSC
(SaferProducts.gov) and NHTSA (vehicles), normalized into one
shape with the agency link on every record.

- Endpoint: https://recall-watch-mcp.jzeichner.workers.dev/mcp
- Registry name: app.classactionhero/recall-watch
- Chassis: fleet chassis v1.3.0 (first server on the resources
  extension: resources/list, resources/read, resources/subscribe
  with notifications/resources/updated over the GET stream)
- Tools: recall_check (verdict), recall_search, recall_latest,
  recall_watchlist (free tier), recall_monitor (paid tier)
- Resources: recalls://index, recalls://changes,
  recalls://category/<category>, recalls://brand/{brand}

Built for marketplace sellers checking a SKU before listing,
product-liability and consumer law firms tracking a brand, and
insurers watching product lines.

Connect:

```json
{
  "mcpServers": {
    "recall-watch": {
      "url": "https://recall-watch-mcp.jzeichner.workers.dev/mcp"
    }
  }
}
```

Build: `python3 build_worker.py` (stamps worker.js from the fleet
chassis + config.json + tools.js). Deploy: `python3 deploy.py`.
Data history: the daily recorder in
`~/workspace/mcp-fleet/recall-watch-build-2026-12-30/` snapshots
the corpus from birth and bumps resource change epochs when it
finds new recalls.
