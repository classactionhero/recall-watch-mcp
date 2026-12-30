// recall-watch — Product Recall Watch MCP server (fleet chassis v1.1.1).
//
// Model Context Protocol server over Streamable HTTP (JSON-RPC 2.0),
// implemented with no dependencies so it runs as a plain Cloudflare
// Worker module. Chassis forked from granary-mcp / cah-mcp (the proven
// fleet pattern), with the milk-program Lane 2 key funnel built in.
//
// Routes:
//   POST / or /mcp                  MCP JSON-RPC endpoint
//   GET  / or /mcp                  JSON index (with live data block)
//   GET  /health                    liveness
//   GET  /llms.txt                  plain-text server summary for agents
//   GET  /server-card, /mcp/server-card
//                                   SEP-2127 MCP Server Card
//   GET  /.well-known/ai-catalog.json
//                                   AI Catalog entry pointing at the card
//   GET  /.well-known/glama.json   Glama ownership file
//   GET  /.well-known/skills/index.json,
//        /.well-known/agent-skills/index.json
//                                   Agent Skills discovery index (v0.2.0)
//   GET  /.well-known/skills/<name>/SKILL.md (and agent-skills twin)
//                                   skill payload the index points at
//   GET  /admin/tool-stats         ToolStats DO read (X-Admin-Secret)
//   GET  /trust                     trust page (live data + golden sample)
//   GET  /robots.txt, /sitemap.xml  crawler directives + public-page map
//   GET  /.well-known/mcp/server-card.json
//                                   well-known server card (static
//                                   Smithery-format card when the
//                                   server's config stamps one, else
//                                   the live SEP-2127 card)
//   GET  /receipts/{id}             receipt lookup (requester key or admin)
//   POST /receipts/verify           verify a held receipt (unauthenticated)
//   GET  /.well-known/receipt-keys.json
//                                   receipt signing keys (receipts servers)
//
// KEY FUNNEL (fleet-shared): every tools/call resolves an optional
// Bearer key against the shared fleet key store (the cah-api-tiers
// worker's GET /v1/usage on its workers.dev host; a Worker fetching
// another Worker's custom domain on the same zone does not reliably
// reach it, verified 2026-12-12). Any verified tier, free included,
// makes the caller keyed. Invalid or unreachable store = anonymous,
// fail soft, never an outage. Daily caps on tools/call ONLY:
// anonymous 25 per IP per PT day, keyed 1,000 per key-hash per PT day
// (SHA-256 prefix; the raw key is never stored or logged). Buckets are
// per-isolate in-memory: a funnel nudge, not a hard billing gate.
// initialize / tools/list / ping are never capped.
//
// Every data result carries the source line as a second text block.
// Error results carry NO structuredContent (an error payload cannot
// satisfy a tool's outputSchema; strict validators would reject the
// error itself). No em dashes in any user-facing string.

// Fleet chassis version. Reported on /health, the GET index,
// /admin/tool-stats and llms.txt, so "which chassis is live where" is
// a fact read from the server, never a guess from a ledger.
// v1.1.0 (2026-12-28, synergy audit BUILD-NOW #1): cross-server
// pointer engine (one pointer max, adjacency or cap-hit only, never
// on paid-tier results, no extra upstream call to decide it) +
// pointer_fired counters + per-key-hash usage counting in ToolStats
// for the cross-server key rollup. See
// mcp-fleet/synergies-2026-12-28/specs/cross-pointer-and-fleet-key.md
// v1.2.2 (2026-12-29): MCP-advertised surface reduced to tools only.
// initialize no longer advertises the resources capability or the
// SEP-2640 skills extension, and resources/*, prompts/* and skills/*
// over MCP return method-not-found, matching the shape Anthropic's
// Connectors Directory reader approved on the non-chassis servers
// (CAH, UK Companies). The directory reader failed all 10 chassis
// servers with "couldn't read everything that your server lists"
// while the tools themselves measured clean; see
// mcp-fleet/claude-submissions-2026-12-29/NEEDS-CHANGES-DIAGNOSIS.md.
// Skills are still published over HTTP at /.well-known/skills/
// (the skills.sh surface, unchanged). If the skills extension is
// ever re-advertised over MCP, first make skills/list return the
// sha256:-prefixed digest format the well-known index uses and
// implement resources/templates/list (empty list) under any
// declared resources capability.
// v1.2.3 (2026-12-30, CTR program W1): agent measurement in the
// ToolStats DO. initialize events carry a privacy-preserving agent
// fingerprint (SHA-256 over clientInfo name+version +
// protocolVersion + key-id-or-IP-/24; no raw IPs stored, ever),
// tools/list and tools/call events join to sessions (Mcp-Session-Id
// when the client sends one, else a hash of IP /24 + presented-key
// hash + user-agent), and GET /admin/tool-stats gains an `agents`
// block: initialize events, unique fingerprints, tools/list events,
// first-call and repeat-call sessions, payoff sessions, keyed
// sessions, per-client-family counts. Known crawler/inspector
// clients (fleet-health, ctr-program-probe, glama, registry,
// validator patterns) are bucketed `crawler` and excluded from the
// agent metrics. Spec: mcp-fleet/agent-ctr-2026-12-30/MEASUREMENT.md.
// Tool behavior is unchanged: measurement is awaited but
// fail-silent, and no response byte depends on it.
// v1.2.4 (2026-12-30, SEO pass): head layer only. /trust gains a
// task-language title + meta description + canonical + JSON-LD from
// config seo_title/seo_description; new GET routes /robots.txt
// (content-signals preamble preserved + allow-all + sitemap),
// /sitemap.xml, and /.well-known/mcp/server-card.json (static
// Smithery-format card when config stamps one, else the live
// SEP-2127 card). No tool, price, cap or data behavior changed.
// v1.2.5 (2026-12-30, CTR program W4 funnel pilot, config-gated):
// funnel responses per mcp-fleet/agent-ctr-2026-12-30/FUNNEL.md,
// live first on Commerce Verify. When a server's config carries a
// "funnel" block: (1) an anonymous cap hit returns a normal
// (isError: false) structured envelope — status cap_reached, the
// limit, a bounded honest taste from the tools module's optional
// funnelTaste(data, tool) hook (counts / verdict class / standing
// summary only, never records, never fabricated; once per caller
// per day, later hits get the short form), a machine-readable
// next_step an agent can execute, and the paid_path from config —
// instead of the plain error text; the receipt still writes for
// the denied call and rides in _meta as usual. (2) A tool declaring
// keyRequired answers keyless callers with the same envelope
// family at status key_required (no Commerce Verify tool is keyed
// today; the branch is harness-verified). (3) A tool may declare
// routeError(args, message) returning {tool, why, with}; when it
// returns one, the error result gains that object as a second text
// block (the {error, try_instead} shape) and in _meta.try_instead
// (error results still carry NO structuredContent, per the header
// rule). (4) Successful results from config "hero_tools" gain the
// _meta.fleet state footer {keyed, calls_today_scope,
// sibling_hint?}. Servers without a funnel block keep the exact
// pre-v1.2.5 behavior in every path. No tier, cap, or price change.
// v1.2.6 (2026-12-30, surface-pruning pass, craft study L8): a
// client may connect with ?profile=lite (or the header
// X-MCP-Profile: lite) to receive only the server's lite tool set
// (config.json "lite_tools": hero/verdict tools plus discovery).
// No profile requested, or no lite set stamped, = the full surface,
// byte-identical to pre-v1.2.6 behavior in every path. tools/call
// for a tool outside the lite set answers -32602, the same shape
// as an unknown tool. No tier, cap, or price change.
// v1.2.7 (2026-12-30, paid-gate wave 1): tool-level paidRequired
// flag in dispatch. A tool declaring paidRequired runs only for a
// verified paid-tier key (tier rank >= paid in the fleet key
// store's table, the same ranks the CAH worker uses: free 0,
// paid 1, growth 2, data 3, license 4, elevated 5; unknown tiers
// rank 0). Everyone else (anonymous, free key, invalid or
// unreachable key) gets the paid_required envelope in the v1.2.5
// funnel family: status paid_required, the tool's declared price,
// an executable next_step for getting a paid key, would_return
// from the tool's paidRequiredNote, an optional try_instead free
// sibling, and an optional bounded taste from the tool's
// paidTaste(args, data, callCtx) hook (counts and a standing line
// only, never the paid payload). The tool does not run for unpaid
// callers, so nothing it would have charged for is computed or
// leaked. NOT gated on a config funnel block: enforcement must
// not depend on funnel opt-in. Servers whose tools declare no
// paidRequired behave exactly as before. Wave 1: license-roster
// roster_check ($1 per member checked, hard gate; check_license
// stays the free taste) and permits permit_history ($9 per
// address report, with the count + most-recent-permit taste).
// Prices approved by Jordan 2026-12-28, gate approved 2026-12-30.
// Audit: mcp-fleet/paid-tools-2026-12-30/PAID-TOOLS.md; build
// receipt: mcp-fleet/paid-gate-wave1-2026-12-30/RECEIPT.md.
// v1.2.8 (2026-12-30, paid-gate wave 1B): close the trust-page
// bypass and correct the access copy on servers with paid-tier
// tools. The trust page's golden sample ran the configured tool
// inside the worker, bypassing dispatch, so a server whose golden
// tool is paidRequired published the full paid output on a public
// page (permits: the $9 permit_history report for the golden
// address). The sample now renders the tool's free layer instead:
// the paidTaste hook's taste when the tool declares one, labeled
// as the free taste with the tool's paid price named; a paid-tier
// golden tool with no taste hook renders the label only, never
// the tool. The llms.txt Access section, the trust page Access
// paragraph, and the index tier line gain a paid-tier sentence
// (the paid-tier tools and their declared prices, and that a free
// key does not unlock them) on servers that declare paidRequired
// tools. Servers with no paidRequired tools are byte-unaffected
// in every path. No price, tier, cap, or gate change.
// Receipt: mcp-fleet/paid-gate-wave1-2026-12-30/RECEIPT-WAVE1B.md.
// v1.3.0 (2026-12-30, recall-watch build): opt-in MCP resources
// extension. A server whose config stamps "resources": true gains
// the resources primitive end to end: initialize advertises
// resources {subscribe, listChanged}; resources/list,
// resources/templates/list, resources/read, resources/subscribe
// and resources/unsubscribe are served from the tools module's
// resource hooks (resourceCatalog, RESOURCE_TEMPLATES,
// resourceRead, resourceVersion, resourceListVersion,
// RESOURCE_DOC); subscriptions and per-URI change epochs persist
// in the ToolStats DO store; a GET /mcp request with
// Accept: text/event-stream opens the server-to-client stream
// that carries notifications/resources/updated and
// notifications/resources/list_changed when a subscribed URI's
// version (content version + recorder-bumped epoch) advances;
// POST /admin/resource-changed (X-Admin-Secret) bumps epochs,
// which is how the external daily recorder signals new data.
// Servers that do not stamp the flag are byte-identical to
// v1.2.8 in every path: initialize advertises tools only and
// resources/* still answers -32601, the shape the Claude
// Connectors Directory approved (see the v1.2.2 note; a future
// directory submission of a resources-enabled server must be
// re-checked against that reader). First and only deployment:
// recall-watch. SEP-2575 (2026-07-28 spec) replaces
// resources/subscribe with subscriptions/listen; the negotiated
// protocol versions here (2025-11-25 and earlier) use classic
// subscribe, so that is what this extension implements.
// Build receipt: mcp-fleet/recall-watch-build-2026-12-30/RECEIPT.md.
// v1.3.1 (2026-12-30, resources proof): resource + prompt
// measurement and the prompt primitive, layered on the v1.3.0
// resources extension. (1) Agent measurement gains resource
// events: resources/list, resources/read (attributed per URI),
// resources/subscribe and resources/unsubscribe join the agent
// funnel in the ToolStats DO under the same SHA-256 fingerprint
// scheme (the fingerprint computed at initialize rides the
// session record; events from sessions that never initialized
// are counted but not fingerprint-attributed), and the agents
// block gains a resources view (per-day totals, unique readers,
// per-URI reads/subscribes) plus live subscription counts read
// from the subs store. (2) Opt-in prompts, mirroring the
// resources pattern: a server whose config stamps "prompts": true
// AND whose tools module defines promptCatalog/promptGet gains
// prompts/list + prompts/get and the prompts initialize
// capability. The fleet resources standard v0 pairs one prompt
// with each resource. (3) POST /admin/resource-content
// (X-Admin-Secret, resources-enabled servers only) stores a
// resource document in the DO store (resourceContent namespace)
// and bumps that URI's change epoch in the same call, so an
// external publisher (the daily recorder) publishes and notifies
// in one step. Servers that stamp neither flag are
// byte-identical to v1.3.0 in every path. First deployment:
// game-deals. Receipt: mcp-fleet/resources-proof-2026-12-30/
// RECEIPT.md.
const CHASSIS_VERSION = "1.3.1";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]; // latest supported

// === FLEET CHASSIS CONFIG (per-server, stamped by build.py) =========
// CONFIG-BEGIN
// slug, name, hostname, tools module placeholder, data config live in config.json
// CONFIG-END
const SERVER_INFO = {
  name: "recall-watch-mcp",
  version: "1.0.0",
  title: "Product Recall Watch",
  websiteUrl: "https://recall-watch-mcp.jzeichner.workers.dev/",
};
const REGISTRY_NAME = "app.classactionhero/recall-watch";
const SOURCE = "US product recall records from the US Food and Drug Administration (openFDA enforcement reports for food, drugs and medical devices), the US Consumer Product Safety Commission (SaferProducts.gov recall API) and the National Highway Traffic Safety Administration (NHTSA recalls API). All three are US government public-domain sources, read live.";
const HUMAN_URL = "https://recall-watch-mcp.jzeichner.workers.dev/";
const MCP_ENDPOINT = "https://recall-watch-mcp.jzeichner.workers.dev/mcp";
const SOURCE_LINE = "Source: FDA openFDA enforcement reports, CPSC SaferProducts.gov and the NHTSA recalls API (US government public-domain data), read live at call time. A no-match result means no matching record was found in those sources; it is not a guarantee that a product is safe or unrecalled. Follow the agency link on each record before acting on it.";
const INSTRUCTIONS = "Use recall_check first when the question is whether one product, brand, UPC, lot or vehicle is under recall: it returns a yes or no verdict with the matching official records. Use recall_search to scan recall records by text, category or date across FDA, CPSC and NHTSA. Use recall_latest for the newest recalls across all sources. The same data is served as subscribable MCP resources (recalls://changes, recalls://category/<category>, recalls://brand/<brand>): subscribe and the server notifies you when a watched category or brand gains a recall. Use recall_watchlist to keep up to 5 watched products or brands on a free fleet key, and recall_monitor (paid tier) for watchlists up to 500 with since-date change reports. Built for marketplace sellers checking a SKU before listing, product-liability and consumer law firms tracking a brand, and insurers watching product lines.";
const CARD_DESCRIPTION = "This is the fleet canonical US product recall server. It answers one question fast: is this product under recall? Live recall records from FDA (food, drugs, medical devices), CPSC (consumer products) and NHTSA (vehicles), normalized into one shape with the agency link on every record. The verdict tool checks a product, brand, UPC, lot or vehicle before a seller lists it, a law firm takes a case, or an insurer prices a product line. Recall data is also served as subscribable MCP resources per category and per brand, with a changes firehose, so an agent can watch a category instead of polling. Monitoring at scale (watchlists to 500, since-date change reports) is the paid tier; single checks and search are free.";
// SEP-2127 conformance (2026-12-30): the server card's description
// is capped at 100 chars by the normative schema, so the card uses
// this short description (config.json "card_description" — the
// server's Official Registry description, verbatim) and falls back
// to CARD_DESCRIPTION when a server has not stamped one.
const CARD_SHORT_DESCRIPTION = "Is this product under recall? FDA, CPSC and NHTSA checks, watches and alerts.";
// Search/answer-engine head layer (SEO pass 2026-12-30, chassis
// v1.2.4): per-server task-language title + meta description for the
// one HTML page this server serves (/trust), stamped by build.py
// from config.json "seo_title" / "seo_description" (empty = fall
// back to the server title / card description). WELLKNOWN_CARD is
// the static Smithery-format server card stamped from config
// "wellknown_card_file" (null = serve the live SEP-2127 card at the
// well-known path instead).
const SEO_TITLE = "Is this product under recall? FDA, CPSC and NHTSA recall checks and watches";
const SEO_DESCRIPTION = "Check a product, brand, UPC, lot or vehicle against live FDA, CPSC and NHTSA recall records, and subscribe to a category or brand so new recalls come to your agent instead of being polled for.";
const WELLKNOWN_CARD = null;
// robots.txt: Cloudflare's content-signals reservation preamble
// (the text the platform served for /robots.txt before the worker
// owned the route; preserved verbatim) plus an explicit allow-all
// group and the sitemap pointer, appended in robotsTxt().
const ROBOTS_PREAMBLE = `# As a condition of accessing this website, you agree to abide by the following
# content signals:

# (a)  If a content-signal = yes, you may collect content for the corresponding
#      use.
# (b)  If a content-signal = no, you may not collect content for the
#      corresponding use.
# (c)  If the website operator does not include a content signal for a
#      corresponding use, the website operator neither grants nor restricts
#      permission via content signal with respect to the corresponding use.

# The content signals and their meanings are:

# search:   building a search index and providing search results (e.g., returning
#           hyperlinks and short excerpts from your website's contents). Search does not
#           include providing AI-generated search summaries.
# ai-input: inputting content into one or more AI models (e.g., retrieval
#           augmented generation, grounding, or other real-time taking of content for
#           generative AI search answers).
# ai-train: training or fine-tuning AI models.

# ANY RESTRICTIONS EXPRESSED VIA CONTENT SIGNALS ARE EXPRESS RESERVATIONS OF
# RIGHTS UNDER ARTICLE 4 OF THE EUROPEAN UNION DIRECTIVE 2019/790 ON COPYRIGHT
# AND RELATED RIGHTS IN THE DIGITAL SINGLE MARKET.`;
function robotsTxt() {
  return ROBOTS_PREAMBLE +
    "\n\nUser-agent: *\nAllow: /\n\nSitemap: https://recall-watch-mcp.jzeichner.workers.dev/sitemap.xml\n";
}
function sitemapXml() {
  const paths = ["/", "/trust", "/llms.txt", "/server-card"];
  if (PRIVACY) paths.push("/privacy");
  const rows = paths.map((p) =>
    `  <url><loc>https://recall-watch-mcp.jzeichner.workers.dev${p}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</urlset>\n`;
}
function trustJsonLd() {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SERVER_INFO.title,
    description: SEO_DESCRIPTION || CARD_DESCRIPTION,
    url: "https://recall-watch-mcp.jzeichner.workers.dev/",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Any (MCP client)",
    publisher: {
      "@type": "Organization",
      name: "Class Action Hero",
      url: "https://classactionhero.app",
    },
  });
}
// Cross-server pointers for THIS server (stamped from config.json
// "pointers" by build.py; empty array = no pointers, the default).
// Entry: {sibling_slug, sibling_name, sibling_host, trigger_tools[],
// triggers: ["adjacency"|"cap"], condition: {field, op, value},
// line_template}. line_template may use {field} placeholders read
// from the result payload and {sibling} for the sibling slug.
const POINTERS = [];
// Funnel responses (chassis v1.2.5, CTR program W4; stamped by
// build.py from config.json "funnel": {taste_mode, hero_tools: [],
// paid_path: {summary, url} | null}; null = funnel off, the
// default for every server that does not opt in).
const FUNNEL = null;
// Lite tool set for the ?profile=lite surface (chassis v1.2.6;
// stamped by build.py from config.json "lite_tools": an array of
// tool names, or null = no lite profile on this server).
const LITE_TOOLS = ["recall_check", "recall_search", "recall_latest"];
// Agent Skills served by this server (SEP-2640, stamped by build.py
// from config.json "skills": [{name, description, content}]).
const SKILLS = [{"name": "recall-check-before-listing", "description": "Use when a seller, buyer, law firm or insurer asks whether a product, brand, UPC, lot or vehicle is under recall, or wants to be told when one is recalled. Teaches the canonical flow: one recall_check verdict first, recall_search for the wider scan, then a watch (resource subscription or watchlist) when the question will be asked again.", "content": "---\nname: recall-check-before-listing\ndescription: Use when a seller, buyer, law firm or insurer asks whether a product, brand, UPC, lot or vehicle is under recall, or wants to be told when one is recalled. Teaches the canonical flow: one recall_check verdict first, recall_search for the wider scan, then a watch (resource subscription or watchlist) when the question will be asked again.\n---\n\n## What the skill teaches\n\nWhen the question is recall status for a specific product, brand, UPC, lot code or vehicle (make, model, year); what a verdict covers (FDA enforcement reports, CPSC recalls, NHTSA vehicle campaigns) and what it cannot see (state actions, retailer-only withdrawals, recalls under a different product name). A no-match verdict is reported as no matching record in those sources, never as proof a product is safe.\n\n## Canonical call sequence\n\n1) recall_check with the strongest identifier available (UPC or lot beats a product nickname; vehicles need make, model and year). 2) recall_search when the first check is ambiguous or the question is a category scan. 3) For anything that will be re-asked: subscribe to recalls://category/<category> or recalls://brand/<brand>, or add the term to recall_watchlist; recall_monitor is the paid tier for watchlists up to 500 and since-date change reports.\n\n## Presentation rules (skill body)\n\nVerdict first, then the matching records with agency, date, hazard and the agency link. Show the source line and the as-of stamp. Name the sources searched on a no-match verdict.\n\n## Serving notes (SEP-2640)\n\n- At publish, this spec becomes a single-file `SKILL.md` (frontmatter `name` = `recall-check-before-listing`, description above, body = teaches + sequence + presentation) served at `skill://recall-check-before-listing/SKILL.md`.\n- Server advertises `io.modelcontextprotocol/skills` under `capabilities.extensions` alongside `resources`; `skills/list` and `skills/get` return the manifest (SHA-256 + size per file); files served via `resources/read`.\n- Keep it compact: one file, no references folder unless a real second file earns its place. Any content edit changes the digest and revokes persisted host approvals, so edits batch into version bumps.\n- Fleet presentation standard inherited by every skill: verdict first, source line verbatim from the server result, freshness stamp shown, paid rungs named only at the point they unlock something.\n"}];
// Per-server privacy page (stamped by build.py from config "privacy").
const PRIVACY = "# Privacy \u2014 Product Recall Watch MCP\n\nLast updated December 30, 2026.\n\nOperated by Class Action Hero. Contact: classactionherohq@proton.me\nMCP endpoint: https://recall-watch-mcp.jzeichner.workers.dev/mcp\nRegistry name: app.classactionhero/recall-watch\n\n## Cookies\n\n**This server sets no cookies.** Cloudflare, which hosts the\nserver, may set cookies under its own policy.\n\n## What the server receives when you call it\n\n- **Tool-call arguments**: product names, brand names, UPCs, lot\n  codes, and vehicle make, model and year values. Text queries are\n  forwarded to the FDA openFDA API as the search, because FDA\n  records are searched over the full upstream corpus at call time.\n  CPSC and NHTSA data is read from their public APIs.\n- **Resource reads and subscriptions**: the resource URIs you\n  read, and the URIs you subscribe to. Subscriptions are stored\n  against a hash of your API key when you send one, or against a\n  session fingerprint (IP range plus client identity, hashed)\n  when you do not. They exist so the server can notify you about\n  the URIs you asked to watch, and for no other purpose.\n- **Watchlists**: the terms you save with recall_watchlist or\n  recall_monitor, stored against the SHA-256 hash prefix of your\n  fleet API key. The raw key is never stored or logged by this\n  server.\n- **Tool-call metadata**: per-tool and per-day call counts in\n  aggregate (fleet ToolStats store, operator-only).\n- **API key identifier, if you use a key.** Anonymous callers are\n  limited to 25 tool calls per day per IP address. A free fleet\n  API key raises the limit to 1,000 per day; send it as an\n  Authorization: Bearer header. Only a SHA-256 hash prefix of the\n  key is kept. Keys are issued at https://classactionhero.app/api/ .\n\n## What the server does not do\n\nNo sale of data. No advertising or third-party trackers. Recall\nrecords are US government public records, republished as the\nagencies publish them. A no-match verdict is reported as absence\nof a matching record in the sources searched, never as a\nguarantee that a product is safe.\n\n## Retention\n\nAggregate per-tool, per-day counts; per-key-hash daily limit\ncounters; subscriptions and watchlists until you remove them\n(unsubscribe, remove the term, or write to the contact above).\nRecall records themselves are the agencies' public records;\ncorrections to them belong to the publishing agency (FDA, CPSC\nor NHTSA).\n\n## What this server's tools access\n\nrecall_check and recall_search query the FDA openFDA enforcement\nAPIs (food, drug and device) and the CPSC SaferProducts.gov\nrecall API at call time, and the NHTSA recalls API when a vehicle\nis given. recall_latest, the MCP resources, and watchlist checks\nread a recent corpus assembled from the same sources (FDA newest\n100 reports per center, CPSC last 180 days, NHTSA campaigns for a\ndisclosed seed set of best-selling models), cached for 15\nminutes.\n";
// Golden sample for the trust page (stamped by build.py from config
// "golden": {tool, args}; null = no sample configured).
const GOLDEN = {"args": {"query": "Vuly Play"}, "tool": "recall_check"};
// Audit receipts on/off for this server (config "receipts": true).
// Live only when the server also holds a RECEIPT_SIGNING_KEY secret.
const RECEIPTS_ENABLED = false;
// MCP resources extension on/off for this server (chassis v1.3.0;
// config "resources": true). Off = the pre-v1.3.0 shape in every
// path. On = this server serves resources/list, resources/read
// and subscriptions from the tools module's resource hooks.
const RESOURCES_ENABLED = true;
// MCP prompts on/off for this server (chassis v1.3.1; config
// "prompts": true). On = prompts/list + prompts/get are served
// from the tools module's prompt hooks (promptCatalog/promptGet)
// and initialize advertises the prompts capability. The fleet
// resources standard v0 pairs one prompt with each resource.
const PROMPTS_ENABLED = false;
// === END SERVER CONFIG ==============================================

const KEY_VERIFY_URL = "https://cah-api-tiers.jzeichner.workers.dev/v1/usage";
const KEY_PREFIX = "cah_live_";
const KEY_SIGNUP_URL = "https://classactionhero.app/api/";
const DATA_TTL_MS = 15 * 60 * 1000; // in-isolate cache

function todayPT() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

// === DATA LAYER (per-server: loadData + dataBlock) ===================
// loadData(env) returns the server's data handle (cached in-isolate).
// dataBlock(data) returns the runtime freshness block (counts + as-of)
// derived from the loaded data, never from baked constants.
// === END DATA LAYER ==================================================

// ---------------------------------------------------------------------------
// Result envelope: payload as text block + structuredContent, source
// line as a second text block (first block stays plain JSON so
// existing parsers are unaffected).
// ---------------------------------------------------------------------------

function envelope(payload, data) {
  return {
    ...payload,
    source: SOURCE,
    data: dataBlock(data),
    version: todayPT(),
    generated_at: new Date().toISOString(),
  };
}

function dataResult(payload, data) {
  const full = envelope(payload, data);
  return {
    content: [
      { type: "text", text: JSON.stringify(full) },
      { type: "text", text: SOURCE_LINE },
    ],
    structuredContent: full,
  };
}

// Error results intentionally have no structuredContent (see header).
function toolError(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}

// ---------------------------------------------------------------------------
// Cross-server pointer engine (chassis v1.1.0, synergy spec
// cross-pointer-and-fleet-key.md). Hard rules, enforced here, not in
// per-server code:
// - AT MOST ONE pointer per result.
// - Fires only on an adjacency trigger whose declarative condition
//   checks out against the payload the server ALREADY produced (no
//   extra upstream call), or on a cap hit (capPointer below).
// - NEVER on a paid-tier result: pointers are a free/keyed-funnel
//   device. Anonymous and free-tier keyed results are eligible; any
//   other verified tier is paid and stays clean.
// - NEVER on error results.
// The line is appended AFTER the source line as its own text block.
// ---------------------------------------------------------------------------

function payloadOf(result) {
  if (result && result.structuredContent) return result.structuredContent;
  try {
    const t = result && result.content && result.content[0] &&
      result.content[0].text;
    return t ? JSON.parse(t) : null;
  } catch { return null; }
}

function fieldOf(payload, path) {
  let cur = payload;
  for (const part of String(path || "").split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function conditionMet(cond, payload) {
  if (!cond) return false; // no checkable condition, no pointer
  const v = fieldOf(payload, cond.field);
  if (v === undefined || v === null) return false;
  switch (cond.op) {
    case "gt": return typeof v === "number" && v > Number(cond.value);
    case "gte": return typeof v === "number" && v >= Number(cond.value);
    case "eq": return String(v) === String(cond.value);
    case "exists": return true;
    case "contains":
      return Array.isArray(v)
        ? v.map(String).includes(String(cond.value))
        : String(v).includes(String(cond.value));
    default: return false;
  }
}

function renderPointerLine(entry, payload) {
  const tpl = entry.line_template || "";
  const filled = tpl.replace(/\{([a-zA-Z0-9_.]+)\}/g, (m, f) => {
    if (f === "sibling") return entry.sibling_slug;
    const v = fieldOf(payload, f);
    return v === undefined || v === null ? m : String(v);
  });
  return filled.startsWith("Related:") ? filled : "Related: " + filled;
}

// Returns {entry, line} or null. Eligible callers: anonymous, or a
// verified FREE tier key. Paid tiers and everything else: null.
function adjacencyPointer(toolName, result, callCtx) {
  if (!Array.isArray(POINTERS) || !POINTERS.length) return null;
  if (!result || result.isError) return null;
  const tier = callCtx && callCtx.auth && callCtx.auth.tier;
  if (tier && tier !== "free") return null; // paid result stays clean
  const payload = payloadOf(result);
  if (!payload) return null;
  for (const entry of POINTERS) {
    if (!entry || !Array.isArray(entry.trigger_tools)) continue;
    if (!entry.trigger_tools.includes(toolName)) continue;
    if (Array.isArray(entry.triggers) && !entry.triggers.includes("adjacency")) continue;
    if (conditionMet(entry.condition, payload)) {
      return { entry, line: renderPointerLine(entry, payload) };
    }
  }
  return null;
}

// Cap-hit pointer (trigger T2): ONE sibling relevant to the capped
// tool, named inside the cap message. No payload exists on a cap hit,
// so no condition is evaluated; relevance is the trigger_tools match.
function capPointer(toolName) {
  if (!Array.isArray(POINTERS)) return null;
  for (const entry of POINTERS) {
    if (!entry || !Array.isArray(entry.trigger_tools)) continue;
    if (!entry.trigger_tools.includes(toolName)) continue;
    if (Array.isArray(entry.triggers) && !entry.triggers.includes("cap")) continue;
    const line = entry.cap_line || entry.line_template || "";
    if (!line) continue;
    return { entry, line: line.startsWith("Related:") ? line : "Related: " + line };
  }
  return null;
}

const FLEET_KEY_SENTENCE = "One free key, every Fleet server.";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

function envelopeSchema(props, required) {
  return {
    type: "object",
    properties: { ...props, source: { type: "string" } },
    required: [...(required || []), "source"],
    additionalProperties: true,
  };
}

// === TOOLS MODULE PLACEHOLDER (injected by build.py from tools.js) ===
// TOOLS-BEGIN
// Product Recall Watch: data layer, resource hooks and tools.
// Data: FDA openFDA enforcement reports (food / drug / device),
// CPSC SaferProducts.gov recall API, NHTSA recalls API. All US
// government public-domain data, read live; the corpus is cached
// in-isolate for 15 minutes (the fleet DATA_TTL pattern). The
// verdict tools search the full upstream corpora, not just the
// cached recent corpus; the cached corpus backs the resources,
// recall_latest and match counting.

const UA = "recall-watch-mcp/1.0 (https://recall-watch-mcp.jzeichner.workers.dev/mcp)";
const CORPUS_TTL_MS = 15 * 60 * 1000;
const KEY_SIGNUP = "https://classactionhero.app/api/";

const CATEGORIES = {
  "food": { label: "Food and beverages", agency: "FDA" },
  "drugs": { label: "Drugs and pharmaceuticals", agency: "FDA" },
  "medical-devices": { label: "Medical devices", agency: "FDA" },
  "consumer-products": { label: "Consumer products", agency: "CPSC" },
  "vehicles": { label: "Vehicles", agency: "NHTSA" },
};
const FDA_CENTERS = { food: "food", drug: "drugs", device: "medical-devices" };

// Disclosed seed set for the vehicles category: NHTSA publishes
// recalls per vehicle, not as a dated firehose, so the vehicles
// corpus leg reads campaigns for the best-selling US models of
// the current and prior model years. The coverage note in every
// vehicles payload says exactly this; recall_check always queries
// NHTSA live for the exact vehicle asked about.
const NHTSA_SEED_MODELS = [
  ["Ford", "F-150"], ["Chevrolet", "Silverado"], ["Toyota", "RAV4"],
  ["Tesla", "Model Y"], ["Honda", "CR-V"], ["Toyota", "Camry"],
  ["GMC", "Sierra"], ["Jeep", "Grand Cherokee"], ["Toyota", "Tacoma"],
  ["Honda", "Civic"], ["Tesla", "Model 3"], ["Nissan", "Rogue"],
];

function ctxEnv(ctx) { return (ctx && ctx.env) || {}; }
function isoDate(d) { return d.toISOString().slice(0, 10); }
function daysAgo(n) { return isoDate(new Date(Date.now() - n * 86400000)); }
function slugify(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}
function hashStr(s) {
  // Small synchronous content hash for resource version strings
  // (change detection only, not a security primitive).
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
function fdaDate(s) {
  const t = String(s || "");
  return /^\d{8}$/.test(t) ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : null;
}
function nhtsaDate(s) {
  const m = String(s || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}
function trimText(s, n) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

async function fetchJson(url, timeoutMs) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs || 20000),
  });
  if (res.status === 404) return { __notFound: true };
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return res.json();
}

function fdaUrl(env, center, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  if (env && env.OPENFDA_API_KEY) qs.set("api_key", env.OPENFDA_API_KEY);
  return `https://api.fda.gov/${center}/enforcement.json?${qs.toString()}`;
}

function normFda(center, r) {
  const category = FDA_CENTERS[center];
  return {
    id: `fda-${center}:${r.recall_number || r.event_id}`,
    agency: "FDA",
    source: `openFDA ${center} enforcement reports`,
    category,
    brand: r.recalling_firm || null,
    title: trimText(r.product_description, 240),
    hazard: r.reason_for_recall || null,
    classification: r.classification || null,
    status: r.status || null,
    date: fdaDate(r.report_date),
    recall_initiation_date: fdaDate(r.recall_initiation_date),
    identifiers: {
      recall_number: r.recall_number || null,
      event_id: r.event_id || null,
      product_quantity: r.product_quantity || null,
      code_info: trimText(r.code_info, 300) || null,
    },
    url: `https://api.fda.gov/${center}/enforcement.json?search=recall_number:%22${encodeURIComponent(r.recall_number || "")}%22`,
  };
}

function cpscTitleFirm(title) {
  const t = String(title || "");
  const prefix = t.split(" Recalls ")[0];
  return prefix && prefix !== t && prefix.length <= 60 ? prefix : null;
}

function normCpsc(r) {
  const names = (arr) => (Array.isArray(arr) ? arr.map((x) => x && x.Name).filter(Boolean) : []);
  const manufacturers = names(r.Manufacturers);
  const importers = names(r.Importers);
  const products = (Array.isArray(r.Products) ? r.Products : [])
    .map((p) => p && p.Name).filter(Boolean);
  return {
    id: `cpsc:${r.RecallNumber || r.RecallID}`,
    agency: "CPSC",
    source: "CPSC SaferProducts.gov recall API",
    category: "consumer-products",
    // Many CPSC records leave every firm array empty; the recalling
    // firm then only appears in the title, before " Recalls ".
    brand: manufacturers[0] || importers[0] || cpscTitleFirm(r.Title),
    firms: [...manufacturers, ...importers, ...names(r.Distributors)],
    title: trimText(r.Title, 240),
    products,
    hazard: (Array.isArray(r.Hazards) && r.Hazards[0] && r.Hazards[0].Name) || null,
    remedy: (Array.isArray(r.Remedies) && r.Remedies[0] && r.Remedies[0].Name) || null,
    date: (r.RecallDate || "").slice(0, 10) || null,
    identifiers: {
      recall_number: r.RecallNumber || null,
      upcs: (Array.isArray(r.ProductUPCs) ? r.ProductUPCs : [])
        .map((u) => (typeof u === "string" ? u : u && u.UPC)).filter(Boolean),
    },
    url: r.URL || "https://www.cpsc.gov/Recalls",
  };
}

function normNhtsa(make, model, year, r) {
  return {
    id: `nhtsa:${r.NHTSACampaignNumber}:${year}:${slugify(make)}-${slugify(model)}`,
    agency: "NHTSA",
    source: "NHTSA recalls API",
    category: "vehicles",
    brand: r.Manufacturer || null,
    vehicle: { make, model, model_year: year },
    title: trimText(`${year} ${make} ${model}: ${r.Component || "recall"}`, 240),
    component: r.Component || null,
    hazard: trimText(r.Summary, 400) || null,
    consequence: trimText(r.Consequence, 300) || null,
    remedy: trimText(r.Remedy, 300) || null,
    date: nhtsaDate(r.ReportReceivedDate),
    identifiers: { campaign_number: r.NHTSACampaignNumber || null },
    url: `https://www.nhtsa.gov/recalls?nhtsaId=${encodeURIComponent(r.NHTSACampaignNumber || "")}`,
  };
}

async function nhtsaVehicle(env, make, model, year) {
  const url = "https://api.nhtsa.gov/recalls/recallsByVehicle?make=" +
    encodeURIComponent(make) + "&model=" + encodeURIComponent(model) +
    "&modelYear=" + encodeURIComponent(year);
  const body = await fetchJson(url, 15000);
  if (!body || body.__notFound || !Array.isArray(body.results)) return [];
  return body.results.map((r) => normNhtsa(make, model, year, r));
}

// --- Corpus (recent window across all sources) ---------------------

let _corpus = null;

async function loadData(env) {
  if (_corpus && Date.now() - _corpus.built_ms < CORPUS_TTL_MS) return _corpus;
  const e = env || {};
  const items = [];
  const sources = {};
  const seen = new Set();
  const push = (it) => {
    if (it && !seen.has(it.id)) { seen.add(it.id); items.push(it); }
  };
  // FDA: newest 100 enforcement reports per center (in parallel).
  await Promise.all(Object.keys(FDA_CENTERS).map(async (center) => {
    try {
      const body = await fetchJson(fdaUrl(e, center, { sort: "report_date:desc", limit: 100 }));
      const rows = body && Array.isArray(body.results) ? body.results : [];
      rows.forEach((r) => push(normFda(center, r)));
      sources[`fda_${center}`] = { ok: true, records: rows.length };
    } catch (err) {
      sources[`fda_${center}`] = { ok: false, error: String(err.message || err).slice(0, 120) };
    }
  }));
  // CPSC: last 180 days of recalls.
  try {
    const body = await fetchJson(
      "https://www.saferproducts.gov/RestWebServices/Recall?format=json&RecallDateStart=" + daysAgo(180));
    const rows = Array.isArray(body) ? body : [];
    rows.forEach((r) => push(normCpsc(r)));
    sources.cpsc = { ok: true, records: rows.length, window: "last 180 days" };
  } catch (err) {
    sources.cpsc = { ok: false, error: String(err.message || err).slice(0, 120) };
  }
  // NHTSA: campaigns for the disclosed seed models, current and
  // prior model years (fetched in small parallel chunks).
  try {
    const year = new Date().getFullYear();
    const jobs = [];
    for (const [make, model] of NHTSA_SEED_MODELS) {
      for (const y of [year, year - 1]) jobs.push([make, model, y]);
    }
    let n = 0;
    for (let i = 0; i < jobs.length; i += 6) {
      const chunk = jobs.slice(i, i + 6);
      const results = await Promise.all(chunk.map(async ([make, model, y]) => {
        try { return await nhtsaVehicle(e, make, model, y); }
        catch { return []; } // one seed vehicle failing must not sink the corpus
      }));
      for (const rows of results) { rows.forEach(push); n += rows.length; }
    }
    sources.nhtsa = {
      ok: true, records: n,
      window: `seed set: ${NHTSA_SEED_MODELS.length} best-selling models, model years ${year - 1} and ${year}`,
    };
  } catch (err) {
    sources.nhtsa = { ok: false, error: String(err.message || err).slice(0, 120) };
  }
  items.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const corpus = {
    items,
    built_ms: Date.now(),
    built_at: new Date().toISOString(),
    sources,
    version: hashStr(items.map((i) => i.id).join("|")),
  };
  _corpus = corpus;
  return corpus;
}

function dataBlock(data) {
  const c = data || _corpus;
  if (!c) return { mode: "live federal recall sources", corpus: "not loaded yet" };
  const byCategory = {};
  const byAgency = {};
  for (const it of c.items) {
    byCategory[it.category] = (byCategory[it.category] || 0) + 1;
    byAgency[it.agency] = (byAgency[it.agency] || 0) + 1;
  }
  return {
    mode: "live federal recall sources; recent corpus cached in-isolate for 15 minutes, verdict searches query the full upstream corpora at call time",
    corpus_built_at: c.built_at,
    corpus_version: c.version,
    corpus_records: c.items.length,
    by_category: byCategory,
    by_agency: byAgency,
    sources: c.sources,
  };
}

async function dataBlockSafe(env) {
  try { return dataBlock(await loadData(env)); } catch { return dataBlock(null); }
}

// --- Matching --------------------------------------------------------

function itemText(it) {
  return [
    it.brand, it.title, it.hazard, (it.products || []).join(" "),
    (it.firms || []).join(" "), it.component,
    it.identifiers && it.identifiers.code_info,
  ].filter(Boolean).join(" ").toLowerCase();
}
function itemMatchesTerm(it, term) {
  const t = String(term || "").toLowerCase().trim();
  if (!t) return false;
  if ((it.identifiers && Array.isArray(it.identifiers.upcs)) &&
      it.identifiers.upcs.some((u) => String(u).replace(/\D/g, "") === t.replace(/\D/g, "") && t.replace(/\D/g, "").length >= 8)) {
    return true;
  }
  return itemText(it).includes(t);
}
function brandSlugOf(it) { return it.brand ? slugify(it.brand) : null; }

// --- Full-corpus searches (verdict path) ------------------------------

async function fdaSearch(env, query, limit) {
  const tokens = String(query || "").toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length >= 3).slice(0, 4);
  if (!tokens.length) return { items: [], total: 0 };
  const search = tokens
    .map((t) => `(product_description:${t} OR recalling_firm:${t} OR reason_for_recall:${t})`)
    .join(" AND ");
  const out = [];
  let total = 0;
  for (const center of Object.keys(FDA_CENTERS)) {
    try {
      const body = await fetchJson(fdaUrl(env, center, { search, limit: Math.min(limit, 50) }));
      if (body && Array.isArray(body.results)) {
        total += (body.meta && body.meta.results && body.meta.results.total) || body.results.length;
        body.results.forEach((r) => out.push(normFda(center, r)));
      }
    } catch { /* one center failing narrows, never sinks, the search */ }
  }
  return { items: out, total };
}

let _cpscYear = null;
async function cpscSearchWindow(env) {
  if (_cpscYear && Date.now() - _cpscYear.built_ms < CORPUS_TTL_MS) return _cpscYear.items;
  const body = await fetchJson(
    "https://www.saferproducts.gov/RestWebServices/Recall?format=json&RecallDateStart=" + daysAgo(365));
  const items = (Array.isArray(body) ? body : []).map(normCpsc);
  _cpscYear = { items, built_ms: Date.now() };
  return items;
}

async function searchAll(env, query, opts) {
  const o = opts || {};
  const out = { fda: { items: [], total: 0 }, cpsc: { items: [], total: 0 }, nhtsa: { items: [], total: 0 } };
  if (query) {
    const f = await fdaSearch(env, query, o.limit || 25);
    out.fda = { items: f.items, total: f.total };
    try {
      const window = await cpscSearchWindow(env);
      const matched = window.filter((it) => itemMatchesTerm(it, query));
      out.cpsc = { items: matched.slice(0, o.limit || 25), total: matched.length };
    } catch { out.cpsc = { items: [], total: 0, error: "CPSC search window unavailable" }; }
  }
  if (o.upc) {
    try {
      const window = await cpscSearchWindow(env);
      const matched = window.filter((it) => itemMatchesTerm(it, o.upc));
      const ids = new Set(out.cpsc.items.map((i) => i.id));
      matched.forEach((it) => { if (!ids.has(it.id)) out.cpsc.items.push(it); });
      out.cpsc.total = Math.max(out.cpsc.total, matched.length);
    } catch { /* window already attempted above */ }
  }
  if (o.vehicle && o.vehicle.make && o.vehicle.model && o.vehicle.year) {
    try {
      const rows = await nhtsaVehicle(env, o.vehicle.make, o.vehicle.model, o.vehicle.year);
      out.nhtsa = { items: rows, total: rows.length };
    } catch { out.nhtsa = { items: [], total: 0, error: "NHTSA lookup unavailable" }; }
  }
  return out;
}

// --- MCP resources (chassis v1.3.0 hooks) ------------------------------
// The resources are the watch surface: attach a category or brand
// once, subscribe, and get notifications/resources/updated when
// new recalls land in it. Content is derived from the same live
// corpus the tools use; every payload carries the source line,
// the corpus version and a generated-at stamp.

const RESOURCE_DOC = [
  { uri: "recalls://index", name: "Recall watch index", description: "What this server watches: category and agency counts, top watched brands, corpus version and how to subscribe." },
  { uri: "recalls://changes", name: "Recall changes firehose", description: "The newest recalls across FDA, CPSC and the NHTSA seed set, newest first. Subscribe to be notified when new recalls land anywhere in the corpus." },
  { uri: "recalls://category/food", name: "Food recalls (FDA)", description: "Newest FDA food enforcement reports in the current corpus." },
  { uri: "recalls://category/drugs", name: "Drug recalls (FDA)", description: "Newest FDA drug enforcement reports in the current corpus." },
  { uri: "recalls://category/medical-devices", name: "Medical device recalls (FDA)", description: "Newest FDA device enforcement reports in the current corpus." },
  { uri: "recalls://category/consumer-products", name: "Consumer product recalls (CPSC)", description: "Newest CPSC recalls in the current corpus (last 180 days)." },
  { uri: "recalls://category/vehicles", name: "Vehicle recalls (NHTSA seed set)", description: "NHTSA campaigns for the disclosed seed set of best-selling models, current and prior model years. Exact-vehicle checks always run live through recall_check." },
  { uri: "recalls://brand/{brand}", name: "Brand recall watch (template)", description: "Newest recalls in the current corpus for one brand or manufacturer, by slug, for example recalls://brand/vuly-play. Brands present in the corpus are listed by resources/list; any brand slug can be read or subscribed to." },
];

const RESOURCE_TEMPLATES = [
  {
    uriTemplate: "recalls://brand/{brand}",
    name: "Brand recall watch",
    title: "Recalls for one brand or manufacturer",
    description: "Newest recalls in the current corpus whose recalling firm or manufacturer matches the brand slug. Subscribe to be notified when the brand gains a recall.",
    mimeType: "application/json",
  },
];

function topBrands(data, n) {
  const counts = {};
  for (const it of data.items) {
    const s = brandSlugOf(it);
    if (s) counts[s] = (counts[s] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n || 25)
    .map(([slug, count]) => ({ slug, count }));
}

function resourceCatalog(data) {
  const base = RESOURCE_DOC
    .filter((r) => !r.uri.includes("{"))
    .map((r) => ({
      uri: r.uri, name: r.name, title: r.name,
      description: r.description, mimeType: "application/json",
    }));
  for (const b of topBrands(data, 25)) {
    base.push({
      uri: `recalls://brand/${b.slug}`,
      name: `Brand recall watch: ${b.slug}`,
      title: `Recalls for ${b.slug}`,
      description: `${b.count} recall record(s) for this brand in the current corpus. Subscribe for notifications when it gains another.`,
      mimeType: "application/json",
    });
  }
  return base;
}

function resourceItemsFor(uri, data) {
  if (uri === "recalls://changes") return data.items.slice(0, 50);
  const cat = /^recalls:\/\/category\/([a-z-]+)$/.exec(uri);
  if (cat && CATEGORIES[cat[1]]) {
    return data.items.filter((i) => i.category === cat[1]).slice(0, 50);
  }
  const brand = /^recalls:\/\/brand\/([a-z0-9-]+)$/.exec(uri);
  if (brand) return data.items.filter((i) => brandSlugOf(i) === brand[1]).slice(0, 50);
  return null;
}

function resourcePayload(uri, data) {
  const block = dataBlock(data);
  if (uri === "recalls://index") {
    return {
      uri,
      about: "US product recall watch over FDA, CPSC and NHTSA public-domain recall data.",
      categories: Object.entries(CATEGORIES).map(([slug, c]) => ({
        slug, label: c.label, agency: c.agency,
        resource: `recalls://category/${slug}`,
        records_in_corpus: data.items.filter((i) => i.category === slug).length,
      })),
      top_brands: topBrands(data, 25),
      corpus_version: data.version,
      corpus_built_at: data.built_at,
      generated_at: new Date().toISOString(),
      subscribe: "Send resources/subscribe with a resource URI and keep the GET stream on /mcp open (Accept: text/event-stream) to receive notifications/resources/updated when that URI gains recalls.",
      data: block,
    };
  }
  const items = resourceItemsFor(uri, data);
  if (!items) return null;
  return {
    uri,
    count: items.length,
    corpus_version: data.version,
    corpus_built_at: data.built_at,
    generated_at: new Date().toISOString(),
    coverage_note: uri.startsWith("recalls://brand/")
      ? "Brand resources cover the current recent corpus (FDA newest 100 per center, CPSC last 180 days, NHTSA seed set). For a full-history brand scan use the recall_search tool."
      : uri === "recalls://category/vehicles"
        ? "Vehicle resources cover the disclosed NHTSA seed set (best-selling models, current and prior model years). For any exact vehicle use recall_check, which queries NHTSA live."
        : "The recent corpus: FDA newest 100 enforcement reports per center, CPSC recalls from the last 180 days, NHTSA seed-set campaigns.",
    recalls: items,
    data: block,
  };
}

async function resourceRead(uri, data, ctx) {
  const payload = resourcePayload(uri, data);
  if (!payload) return null;
  const full = { ...payload, source: SOURCE };
  return {
    contents: [{
      uri,
      mimeType: "application/json",
      text: JSON.stringify(full, null, 2),
    }],
  };
}

function resourceVersion(uri, data) {
  if (uri === "recalls://index") {
    return hashStr(data.version + "|" + data.items.length);
  }
  const items = resourceItemsFor(uri, data);
  if (!items) return hashStr("unknown:" + uri);
  return hashStr(items.map((i) => i.id).join("|"));
}

function resourceListVersion(data) {
  return hashStr(resourceCatalog(data).map((r) => r.uri).join("|") + "|" + data.version);
}

// --- Watchlists (stored per verified key, chassis DO store) -----------

const FREE_WATCHLIST_CAP = 5;
const PAID_WATCHLIST_CAP = 500;

async function getWatchlist(env, identity) {
  const rec = await storeGet(env, "watchlists", identity);
  return rec && Array.isArray(rec.terms) ? rec : { terms: [], updated_at: null };
}
async function putWatchlist(env, identity, terms) {
  const rec = { terms, updated_at: new Date().toISOString() };
  await storePut(env, "watchlists", identity, rec);
  return rec;
}
function watchlistCap(auth) {
  return auth && (PAID_TIER_RANK[auth.tier] ?? 0) >= PAID_TIER_RANK.paid
    ? PAID_WATCHLIST_CAP : FREE_WATCHLIST_CAP;
}
function normTerm(t) {
  if (typeof t === "string") return { term: t.trim(), kind: "text" };
  if (t && typeof t.term === "string") {
    return { term: t.term.trim(), kind: ["text", "upc", "brand", "vehicle"].includes(t.kind) ? t.kind : "text" };
  }
  return null;
}

// --- Tools --------------------------------------------------------------

const TOOLS = {
  recall_check: {
    title: "Recall Check by Product, Brand, UPC, Lot or Vehicle",
    example: "recall_check with query Vuly Play",
    description: "Is this product under recall? The verdict tool: give a product or brand name, a UPC, a lot code, or a vehicle (make, model, year) and get a yes or no verdict with the matching official recall records from FDA, CPSC and NHTSA. Sellers run it on a SKU before listing; law firms run it on a product before taking a case; insurers run it on a product line. A no-match verdict names the sources searched and means no matching record was found in them, never that a product is guaranteed safe. Use recall_search instead for a broad scan across many products or a category.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Product name, brand or manufacturer to check, for example Vuly Play or a specific product line." },
        upc: { type: "string", description: "UPC barcode number to check exactly (matched against CPSC product UPCs and FDA code information)." },
        lot: { type: "string", description: "Lot or batch code to check (matched against FDA code information and product text)." },
        make: { type: "string", description: "Vehicle make for an NHTSA check, for example Ford. Needs model and year too." },
        model: { type: "string", description: "Vehicle model, for example F-150." },
        year: { type: "integer", description: "Vehicle model year, for example 2021." },
        limit: { type: "integer", description: "Max matching records to return, default 15, max 50." },
      },
    },
    outputSchema: envelopeSchema({
      verdict: { type: "string" },
      recalled: { type: "boolean" },
      matches: { type: "array" },
      sources_searched: { type: "object" },
    }, ["verdict", "recalled"]),
    annotations: READ_ONLY,
    async run(args, data, ctx) {
      const env = ctxEnv(ctx);
      const limit = Math.min(Math.max(parseInt(args.limit) || 15, 1), 50);
      const vehicle = args.make && args.model && args.year
        ? { make: String(args.make), model: String(args.model), year: parseInt(args.year) } : null;
      if (!args.query && !args.upc && !args.lot && !vehicle) {
        return toolError("Give a query (product or brand), a upc, a lot, or a vehicle (make, model and year) to check.");
      }
      const textQuery = args.query || args.lot || null;
      let found;
      try {
        found = await searchAll(env, textQuery, { upc: args.upc || null, vehicle, limit });
      } catch (e) {
        return toolError(`Recall search failed: ${e.message}`);
      }
      let matches = [...found.fda.items, ...found.cpsc.items, ...found.nhtsa.items];
      if (args.lot && textQuery === args.lot) {
        // A lot-only check leans on FDA code_info; CPSC text hits on
        // a bare lot string are noise, so keep CPSC UPC-shaped hits
        // only when the lot looks like a UPC.
        if (!/^\d{8,14}$/.test(String(args.lot).replace(/\D/g, ""))) {
          matches = [...found.fda.items, ...found.nhtsa.items];
        }
      }
      matches.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      matches = matches.slice(0, limit);
      const sources_searched = {
        fda: { total_matching: found.fda.total, returned: found.fda.items.length },
        cpsc: { total_matching: found.cpsc.total, returned: found.cpsc.items.length, window: "last 365 days" },
        nhtsa: vehicle
          ? { total_matching: found.nhtsa.total, returned: found.nhtsa.items.length, vehicle }
          : { total_matching: null, note: "NHTSA is per-vehicle; pass make, model and year to include it." },
      };
      const subject = vehicle
        ? `${vehicle.year} ${vehicle.make} ${vehicle.model}`
        : (args.query || (args.upc ? `UPC ${args.upc}` : `lot ${args.lot}`));
      const verdict = matches.length
        ? `RECALLED: ${matches.length} matching recall record(s) found for ${subject}. Newest: ${matches[0].agency} ${matches[0].date || "undated"}, ${trimText(matches[0].title, 120)}. Read the hazard and remedy on each record and follow its agency link.`
        : `NO MATCH: no recall record matching ${subject} was found in the FDA, CPSC${vehicle ? " or NHTSA" : ""} records searched. That is absence of a match in these sources, not a guarantee the product is safe or unrecalled; recalls can be filed under a different product or manufacturer name.`;
      return dataResult({ verdict, recalled: matches.length > 0, subject, matches, sources_searched }, data);
    },
  },

  recall_search: {
    title: "Search Recalls by Text, Category and Date",
    example: "recall_search with query peanut butter and category food",
    description: "Scan recall records across FDA, CPSC and NHTSA by free text, with optional category and since-date filters. Returns matching normalized records with agency, date, hazard and the agency link, plus per-source totals so a partial window is never mistaken for the whole picture. FDA is searched over its full enforcement corpus; CPSC over the last 365 days; NHTSA needs the vehicle fields (make, model, year) because it is a per-vehicle source. Use recall_check instead when the question is one specific product and you want the verdict phrasing.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free text matched against product descriptions, brands, hazards and code information." },
        category: { type: "string", description: "Optional category filter: food, drugs, medical-devices, consumer-products or vehicles." },
        since: { type: "string", description: "Only recalls dated on or after this date, YYYY-MM-DD." },
        make: { type: "string", description: "Vehicle make (with model and year) to include NHTSA." },
        model: { type: "string", description: "Vehicle model." },
        year: { type: "integer", description: "Vehicle model year." },
        limit: { type: "integer", description: "Max records to return, default 25, max 50." },
      },
      required: ["query"],
    },
    outputSchema: envelopeSchema({
      verdict: { type: "string" },
      count_returned: { type: "integer" },
      recalls: { type: "array" },
      sources_searched: { type: "object" },
    }, ["verdict"]),
    annotations: READ_ONLY,
    async run(args, data, ctx) {
      const env = ctxEnv(ctx);
      if (!args.query) return toolError("query is required.");
      if (args.category && !CATEGORIES[args.category]) {
        return toolError("category must be one of: " + Object.keys(CATEGORIES).join(", ") + ".");
      }
      const limit = Math.min(Math.max(parseInt(args.limit) || 25, 1), 50);
      const vehicle = args.make && args.model && args.year
        ? { make: String(args.make), model: String(args.model), year: parseInt(args.year) } : null;
      let found;
      try {
        found = await searchAll(env, args.query, { vehicle, limit: 50 });
      } catch (e) {
        return toolError(`Recall search failed: ${e.message}`);
      }
      let all = [...found.fda.items, ...found.cpsc.items, ...found.nhtsa.items];
      if (args.category) all = all.filter((i) => i.category === args.category);
      if (args.since) all = all.filter((i) => (i.date || "") >= args.since);
      all.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      const total = all.length;
      all = all.slice(0, limit);
      const verdict = all.length
        ? `${total} recall record(s) matched "${args.query}"${args.category ? ` in ${args.category}` : ""}${args.since ? ` since ${args.since}` : ""}. Newest: ${all[0].agency} ${all[0].date || "undated"}, ${trimText(all[0].title, 120)}.`
        : `No recall records matched "${args.query}"${args.category ? ` in ${args.category}` : ""}. FDA was searched in full, CPSC over the last 365 days${vehicle ? ", NHTSA for the given vehicle" : ""}.`;
      return dataResult({
        verdict, count_returned: all.length, recalls: all,
        sources_searched: {
          fda: { total_matching: found.fda.total },
          cpsc: { total_matching: found.cpsc.total, window: "last 365 days" },
          nhtsa: vehicle ? { total_matching: found.nhtsa.total, vehicle } : { total_matching: null, note: "pass make, model and year to include NHTSA" },
        },
      }, data);
    },
  },

  recall_latest: {
    title: "Latest Recalls Across FDA, CPSC and NHTSA",
    example: "recall_latest with category consumer-products",
    description: "The newest recalls across all three sources, newest first, from the live corpus (FDA newest 100 enforcement reports per center, CPSC last 180 days, NHTSA seed-set campaigns). Optional category filter. This is the tool-shaped mirror of the recalls://changes resource, for clients that do not surface MCP resources; clients that do should subscribe to the resource instead of polling this tool.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Optional category filter: food, drugs, medical-devices, consumer-products or vehicles." },
        limit: { type: "integer", description: "Max records, default 25, max 50." },
      },
    },
    outputSchema: envelopeSchema({
      verdict: { type: "string" },
      count_returned: { type: "integer" },
      recalls: { type: "array" },
    }, ["verdict"]),
    annotations: READ_ONLY,
    async run(args, data, ctx) {
      if (args.category && !CATEGORIES[args.category]) {
        return toolError("category must be one of: " + Object.keys(CATEGORIES).join(", ") + ".");
      }
      const limit = Math.min(Math.max(parseInt(args.limit) || 25, 1), 50);
      const items = (args.category
        ? data.items.filter((i) => i.category === args.category)
        : data.items).slice(0, limit);
      const verdict = items.length
        ? `${items.length} newest recall(s)${args.category ? ` in ${args.category}` : " across FDA, CPSC and NHTSA"}. Newest: ${items[0].agency} ${items[0].date || "undated"}, ${trimText(items[0].title, 120)}.`
        : "No recalls in the current corpus for that filter.";
      return dataResult({ verdict, count_returned: items.length, recalls: items }, data);
    },
  },

  recall_watchlist: {
    title: "Recall Watchlist (Free Tier)",
    example: "recall_watchlist with action add and term Vuly Play",
    description: "Keep a small watchlist of products, brands, UPCs or vehicle models and check it against the live recall corpus. Free tier on any fleet key: up to 5 watched terms. Actions: list, add, remove, check. Checking matches your terms against the current corpus (FDA newest reports, CPSC 180 days, NHTSA seed set). For watchlists up to 500 and since-date change reports over the full corpora, use recall_monitor (paid tier). A fleet key is required so the watchlist persists; anonymous callers get the signup pointer instead.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", description: "One of: list, add, remove, check." },
        term: { type: "string", description: "The product, brand, UPC or model text to add or remove." },
        kind: { type: "string", description: "Term kind: text, upc, brand or vehicle. Default text." },
      },
      required: ["action"],
    },
    outputSchema: envelopeSchema({
      verdict: { type: "string" },
      watchlist: { type: "array" },
    }, ["verdict"]),
    annotations: READ_ONLY,
    async run(args, data, ctx) {
      const env = ctxEnv(ctx);
      if (!ctx.keyHash) {
        return dataResult({
          verdict: "A free fleet key is needed to keep a watchlist, so it persists between calls. Get one at " + KEY_SIGNUP + " and resend with the key as an Authorization: Bearer header. No key is needed for recall_check, recall_search or recall_latest.",
          watchlist: [], key_required: true,
        }, data);
      }
      const identity = "key:" + ctx.keyHash;
      const cap = watchlistCap(ctx.auth);
      const action = String(args.action || "list").toLowerCase();
      let rec = await getWatchlist(env, identity);
      if (action === "add") {
        const t = normTerm({ term: args.term, kind: args.kind });
        if (!t || !t.term) return toolError("add needs a term.");
        if (rec.terms.some((x) => x.term.toLowerCase() === t.term.toLowerCase())) {
          return dataResult({ verdict: `"${t.term}" is already on your watchlist.`, watchlist: rec.terms, cap }, data);
        }
        if (rec.terms.length >= cap) {
          return dataResult({
            verdict: `Your watchlist is at the ${cap}-term cap for your key tier. Remove a term, or use recall_monitor (paid tier) for watchlists up to ${PAID_WATCHLIST_CAP}.`,
            watchlist: rec.terms, cap,
          }, data);
        }
        rec = await putWatchlist(env, identity, [...rec.terms, { ...t, added_at: new Date().toISOString() }]);
        return dataResult({ verdict: `Watching "${t.term}". ${rec.terms.length} of ${cap} terms used.`, watchlist: rec.terms, cap }, data);
      }
      if (action === "remove") {
        const term = String(args.term || "").toLowerCase();
        const next = rec.terms.filter((x) => x.term.toLowerCase() !== term);
        if (next.length === rec.terms.length) {
          return dataResult({ verdict: `"${args.term}" was not on your watchlist.`, watchlist: rec.terms, cap }, data);
        }
        rec = await putWatchlist(env, identity, next);
        return dataResult({ verdict: `Removed "${args.term}". ${rec.terms.length} of ${cap} terms used.`, watchlist: rec.terms, cap }, data);
      }
      if (action === "check") {
        const results = rec.terms.map((t) => {
          const hits = data.items.filter((i) => itemMatchesTerm(i, t.term));
          return {
            term: t.term, kind: t.kind, matches_in_corpus: hits.length,
            newest_match: hits.length ? { agency: hits[0].agency, date: hits[0].date, title: trimText(hits[0].title, 140), url: hits[0].url } : null,
          };
        });
        const total = results.reduce((a, r) => a + r.matches_in_corpus, 0);
        return dataResult({
          verdict: rec.terms.length
            ? `${total} corpus match(es) across ${rec.terms.length} watched term(s). The corpus is the recent window; recall_monitor reports over the full FDA corpus and a 365-day CPSC window with since-date diffs.`
            : "Your watchlist is empty. Add a term first.",
          watchlist: rec.terms, cap, check: results,
        }, data);
      }
      return dataResult({
        verdict: `${rec.terms.length} watched term(s), cap ${cap} on your key tier.`,
        watchlist: rec.terms, cap,
      }, data);
    },
  },

  recall_monitor: {
    title: "Recall Monitoring at Scale (Paid Tier)",
    example: "recall_monitor with action report and since 2026-12-01",
    description: "Monitoring at scale for sellers, law firms and insurers: a watchlist of up to 500 products, brands, UPCs or vehicle models, and change reports that search the full FDA corpus and the 365-day CPSC window for recalls matching watched terms since a date you name. Actions: sync (replace the watchlist, up to 500 terms) and report (new matches since a date, full records). This is the paid rung of the watch product; the free rung is recall_watchlist (5 terms, corpus checks) and the subscribable resources.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", description: "report (default) or sync." },
        since: { type: "string", description: "Report matches dated on or after this date, YYYY-MM-DD. Default 30 days ago." },
        terms: { type: "array", description: "For sync: the full replacement watchlist, up to 500 entries, each a string or {term, kind}. For report: optional one-off terms to report on instead of the stored watchlist.", items: {} },
      },
    },
    outputSchema: envelopeSchema({
      verdict: { type: "string" },
      new_matches: { type: "array" },
    }, ["verdict"]),
    annotations: READ_ONLY,
    // Paid gate (chassis v1.2.7 flag): monitoring at scale runs
    // only for a paid-tier fleet key. Price is a PROPOSAL
    // (2026-12-30, follows the fleet per-report convention of
    // permits permit_history at $9); the $499/mo compliance
    // license rung from the free-resources study is the scale
    // path and is arranged off-server. See the build receipt.
    paidRequired: true,
    paidPrice: { amount_usd: 9, unit: "per monitoring report", label: "$9 per monitoring report" },
    paidRequiredNote: "a monitoring report over a watchlist of up to 500 watched products, brands, UPCs or vehicle models: every recall matching a watched term since the date you name, with full records, plus bulk watchlist sync in the same tool",
    paidRequiredFreeSibling: { tool: "recall_watchlist", why: "the free tier of the same watch product: up to 5 watched terms with corpus checks on any fleet key" },
    paidTaste: async (args, data, ctx) => {
      const terms = Array.isArray(args.terms)
        ? args.terms.map(normTerm).filter(Boolean).slice(0, 5) : [];
      if (!terms.length) {
        return {
          note: "Free taste: pass up to 5 terms in the terms array with this call and the taste returns match counts per term from the current corpus. The paid report searches the full FDA corpus and the 365-day CPSC window and returns full records since your date.",
          corpus_records: data.items.length,
        };
      }
      const counts = terms.map((t) => ({
        term: t.term,
        matches_in_corpus: data.items.filter((i) => itemMatchesTerm(i, t.term)).length,
      }));
      const total = counts.reduce((a, c) => a + c.matches_in_corpus, 0);
      return {
        terms_checked: counts, total_matches_in_corpus: total,
        note: "Free taste: match counts from the current recent corpus only, no records. The paid report returns full records since your date over the full FDA corpus and the 365-day CPSC window.",
      };
    },
    async run(args, data, ctx) {
      const env = ctxEnv(ctx);
      const identity = "key:" + ctx.keyHash;
      const action = String(args.action || "report").toLowerCase();
      if (action === "sync") {
        const terms = (Array.isArray(args.terms) ? args.terms : [])
          .map(normTerm).filter((t) => t && t.term).slice(0, PAID_WATCHLIST_CAP);
        if (!terms.length) return toolError("sync needs a terms array with at least one entry.");
        const rec = await putWatchlist(env, identity,
          terms.map((t) => ({ ...t, added_at: new Date().toISOString() })));
        return dataResult({
          verdict: `Watchlist synced: ${rec.terms.length} term(s) watched (cap ${PAID_WATCHLIST_CAP}).`,
          watchlist: rec.terms, cap: PAID_WATCHLIST_CAP,
        }, data);
      }
      // report
      const since = /^\d{4}-\d{2}-\d{2}$/.test(String(args.since || ""))
        ? String(args.since) : daysAgo(30);
      let terms;
      if (Array.isArray(args.terms) && args.terms.length) {
        terms = args.terms.map(normTerm).filter(Boolean);
      } else {
        const rec = await getWatchlist(env, identity);
        terms = rec.terms;
      }
      if (!terms.length) {
        return toolError("Nothing to monitor: sync a watchlist first (action sync with terms), or pass terms with this call.");
      }
      const evaluated = terms.slice(0, 50);
      const perTerm = [];
      const allMatches = [];
      const seenIds = new Set();
      for (const t of evaluated) {
        let found;
        try {
          found = await searchAll(env, t.term, { upc: t.kind === "upc" ? t.term : null, limit: 25 });
        } catch { found = { fda: { items: [], total: 0 }, cpsc: { items: [], total: 0 }, nhtsa: { items: [], total: 0 } }; }
        const hits = [...found.fda.items, ...found.cpsc.items]
          .filter((i) => (i.date || "") >= since);
        perTerm.push({ term: t.term, kind: t.kind, new_matches: hits.length });
        for (const h of hits) {
          if (!seenIds.has(h.id)) { seenIds.add(h.id); allMatches.push({ ...h, matched_term: t.term }); }
        }
      }
      allMatches.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      return dataResult({
        verdict: allMatches.length
          ? `${allMatches.length} recall(s) matching your watched terms since ${since}. Newest: ${allMatches[0].agency} ${allMatches[0].date || "undated"}, ${trimText(allMatches[0].title, 120)}.`
          : `No recalls matching your watched terms since ${since}.`,
        since,
        terms_evaluated: evaluated.length,
        terms_total: terms.length,
        terms_note: terms.length > evaluated.length
          ? `Evaluated the first ${evaluated.length} terms this call; split the watchlist or narrow the window for the rest.`
          : null,
        per_term: perTerm,
        new_matches: allMatches.slice(0, 100),
      }, data);
    },
  },
};

// TOOLS-END
// === TOOLS (per-server) ==============================================
// Each tool: { example, title, description (say exactly when to call
// it and what it returns), inputSchema, outputSchema, annotations,
// async run(args, data, callCtx) }.
// === END TOOLS =======================================================

// Surface profile resolution (chassis v1.2.6). Returns "lite"
// only when this server stamps a lite set AND the request asks
// for it; anything else is the full surface (null).
function requestProfile(ctx) {
  if (!Array.isArray(LITE_TOOLS) || !LITE_TOOLS.length) return null;
  const req = ctx && ctx.request;
  if (!req) return null;
  try {
    if (new URL(req.url).searchParams.get("profile") === "lite") return "lite";
  } catch { /* fall through to the header check */ }
  const h = req.headers && req.headers.get("X-MCP-Profile");
  if (h && h.trim().toLowerCase() === "lite") return "lite";
  return null;
}

function liteAllows(ctx, name) {
  if (requestProfile(ctx) !== "lite") return true;
  return LITE_TOOLS.includes(name);
}

function toolList(profile) {
  return Object.entries(TOOLS)
    .filter(([name]) => profile !== "lite" || !Array.isArray(LITE_TOOLS) || LITE_TOOLS.includes(name))
    .map(([name, t]) => {
    const entry = {
      name,
      title: t.title || name,
      description: t.example ? `${t.description} Example: ${t.example}.` : t.description,
      inputSchema: t.inputSchema,
    };
    if (t.outputSchema) entry.outputSchema = t.outputSchema;
    if (t.annotations) entry.annotations = { ...t.annotations, title: t.title || name };
    return entry;
  });
}

// ---------------------------------------------------------------------------
// Funnel responses (chassis v1.2.5, CTR program W4; spec:
// mcp-fleet/agent-ctr-2026-12-30/FUNNEL.md). Everything in this
// section is inert unless the server's config stamps a FUNNEL
// block. The taste itself is per-server: the tools module may
// define funnelTaste(data, toolName) returning the bounded taste
// object (counts / verdict class / standing summary only, computed
// from the same live data the caller asked about). One taste per
// caller per day; tasteServed is per-isolate in-memory, like the
// cap buckets it rides beside.
// ---------------------------------------------------------------------------

const tasteServed = new Map();

function tasteAlreadyServed(bucketId) {
  const day = todayPT();
  const id = day + "|" + bucketId;
  if (tasteServed.has(id)) return true;
  if (tasteServed.size > 5000) {
    for (const k of tasteServed.keys()) {
      if (!k.startsWith(day + "|")) tasteServed.delete(k);
    }
  }
  tasteServed.set(id, true);
  return false;
}

function funnelNextStep() {
  return {
    action: "get_free_key",
    url: KEY_SIGNUP_URL,
    key_works_on: "all 13 fleet servers",
    keyed_cap_per_day: KEYED_DAILY_CAP,
    how: "Send the key as 'Authorization: Bearer <key>' on later calls.",
  };
}

function funnelPaidPath() {
  if (!FUNNEL || !FUNNEL.paid_path) return null;
  return {
    exists: true,
    summary: FUNNEL.paid_path.summary,
    url: FUNNEL.paid_path.url,
  };
}

// Shape 1: an anonymous cap hit as a normal tool result (a cap is
// a state, not a failure). Returns null when the data layer cannot
// load, so the dispatch falls back to the legacy cap message: the
// funnel must never turn a cap hit into an outage.
async function funnelCapResult(env, name, bucketId) {
  let data = null;
  try { data = await loadData(env); } catch { data = null; }
  if (!data) return null;
  const payload = {
    status: "cap_reached",
    server: REGISTRY_NAME,
    tool: name,
    limit: {
      scope: "anonymous", cap_per_day: ANON_DAILY_CAP,
      resets: "PT midnight",
    },
    next_step: funnelNextStep(),
  };
  const pp = funnelPaidPath();
  if (pp) payload.paid_path = pp;
  if (tasteAlreadyServed(bucketId)) {
    payload.taste_note =
      "The once-a-day taste was already served to this caller today.";
  } else {
    let taste = null, tasteErr = null;
    try {
      taste = (typeof funnelTaste === "function")
        ? await funnelTaste(data, name) : null;
    } catch (e) { tasteErr = e; }
    if (taste) {
      payload.taste = taste;
    } else {
      payload.taste_note = "No taste is available for this server" +
        (tasteErr
          ? `: ${String(tasteErr.message || tasteErr).slice(0, 80)}`
          : ".");
    }
  }
  const full = envelope(payload, data);
  const text =
    `Daily free limit reached on ${SERVER_INFO.name} ` +
    `(${ANON_DAILY_CAP} anonymous calls/day). A free fleet key ` +
    `raises this to ${KEYED_DAILY_CAP.toLocaleString("en-US")}/day: ` +
    `${KEY_SIGNUP_URL}.`;
  return {
    content: [
      { type: "text", text },
      { type: "text", text: SOURCE_LINE },
    ],
    structuredContent: full,
  };
}

// Shape 2: a keyRequired tool called without a key. Same envelope
// family as Shape 1; the tool states what it would have returned
// (keyRequiredNote, from its description's answer shape) — a batch
// tool cannot honestly taste without running, so no taste is
// computed here. A declared free sibling rides as try_instead.
function funnelKeyRequiredResult(name, tool, data) {
  const payload = {
    status: "key_required",
    server: REGISTRY_NAME,
    tool: name,
    next_step: funnelNextStep(),
  };
  if (tool.keyRequiredNote) payload.would_return = tool.keyRequiredNote;
  const pp = funnelPaidPath();
  if (pp) payload.paid_path = pp;
  if (tool.keyRequiredFreeSibling) {
    payload.try_instead = tool.keyRequiredFreeSibling;
  }
  const full = envelope(payload, data);
  const text =
    `${name} requires a free fleet key (no key was sent with this ` +
    `call). Get one at ${KEY_SIGNUP_URL} and resend with the key ` +
    `as an 'Authorization: Bearer <key>' header.`;
  return {
    content: [
      { type: "text", text },
      { type: "text", text: SOURCE_LINE },
    ],
    structuredContent: full,
  };
}

// Shape 3: attach a tool-declared routing answer to an error
// result. The first text block stays the existing error text
// verbatim; the routing object rides as a second text block (the
// {error, try_instead} shape) and in _meta.try_instead. Error
// results still carry no structuredContent (header rule).
function funnelTryInstead(result, tool, args) {
  if (!FUNNEL || !result || !result.isError) return;
  if (!tool || typeof tool.routeError !== "function") return;
  const first = (result.content && result.content[0] &&
    result.content[0].text) || "";
  let ti = null;
  try { ti = tool.routeError(args || {}, first); } catch { ti = null; }
  if (!ti || !ti.tool) return;
  const block = JSON.stringify({ error: first, try_instead: ti });
  result.content = [...(result.content || []),
    { type: "text", text: block }];
  result._meta = { ...(result._meta || {}), try_instead: ti };
}

// Shape 4: the success footer. The state an agent needs to plan
// its next call (keyed? how much room in this scope?), plus the
// adjacency pointer line as sibling_hint when the pointer engine
// already fired one for this result. Hero tools only (config
// "hero_tools"); never a fleet directory dump.
function funnelFooter(result, name, keyed, ptr) {
  if (!FUNNEL || !result || result.isError) return;
  if (!Array.isArray(FUNNEL.hero_tools) ||
      !FUNNEL.hero_tools.includes(name)) return;
  const fleet = {
    keyed: !!keyed,
    calls_today_scope: keyed
      ? `keyed ${KEYED_DAILY_CAP}/day`
      : `anonymous ${ANON_DAILY_CAP}/day`,
  };
  if (ptr && ptr.line) fleet.sibling_hint = ptr.line;
  result._meta = { ...(result._meta || {}), fleet };
}

// ---------------------------------------------------------------------------
// Paid gate (chassis v1.2.7, paid-gate wave 1). A tool declaring
// paidRequired runs only for a verified paid-tier key. The tier
// ranks are the fleet key store's own table, identical to the one
// the CAH worker gates get_changes with; a tier the table does
// not know ranks 0 and never passes. The denial is a normal tool
// result in the v1.2.5 envelope family (a gate is a state, not a
// failure): status paid_required, the declared price, an
// executable next_step, would_return, an optional try_instead
// free sibling, and an optional bounded taste computed by the
// tool's paidTaste hook. This section is deliberately NOT gated
// on a config funnel block: the funnel shapes are opt-in
// presentation, the paid gate is enforcement.
// ---------------------------------------------------------------------------

const PAID_TIER_RANK = { free: 0, paid: 1, growth: 2, data: 3, license: 4, elevated: 5 };

function isPaidTier(auth) {
  return !!(auth && typeof auth === "object" &&
    (PAID_TIER_RANK[auth.tier] ?? 0) >= PAID_TIER_RANK.paid);
}

function paidNextStep(tool) {
  const step = {
    action: "get_paid_key",
    url: KEY_SIGNUP_URL,
    key_works_on: "all 13 fleet servers",
    how: "Get a paid-tier fleet key (paid, growth, data or license tier) " +
      "at the URL, then resend this call with the key as an " +
      "'Authorization: Bearer <key>' header. A free key raises daily " +
      "call limits but does not unlock paid-tier tools.",
  };
  if (tool && tool.paidPrice) step.price = tool.paidPrice;
  return step;
}

function paidRequiredResult(name, tool, data, taste) {
  const payload = {
    status: "paid_required",
    server: REGISTRY_NAME,
    tool: name,
    next_step: paidNextStep(tool),
  };
  if (tool.paidPrice) payload.price = tool.paidPrice;
  if (tool.paidRequiredNote) payload.would_return = tool.paidRequiredNote;
  if (taste) payload.taste = taste;
  const pp = funnelPaidPath();
  if (pp) payload.paid_path = pp;
  if (tool.paidRequiredFreeSibling) {
    payload.try_instead = tool.paidRequiredFreeSibling;
  }
  const full = envelope(payload, data);
  const priceBit = tool.paidPrice && tool.paidPrice.label
    ? ` (${tool.paidPrice.label})` : "";
  const text =
    `${name} is a paid-tier tool${priceBit}. This call was not run: ` +
    `it needs a fleet key on a paid tier (paid, growth, data or ` +
    `license); no key, a free key, or an unverifiable key does not ` +
    `unlock it. Get a paid-tier key at ${KEY_SIGNUP_URL} and resend ` +
    `with the key as an 'Authorization: Bearer <key>' header.` +
    (taste ? " A free taste is included in this result." : "");
  return {
    content: [
      { type: "text", text },
      { type: "text", text: SOURCE_LINE },
    ],
    structuredContent: full,
  };
}

// Paid-tier surface copy (chassis v1.2.8, wave 1B). The server's
// own summary surfaces (the llms.txt Access section, the trust
// page Access paragraph, the index tier line) name the paid-tier
// tools and their declared prices, and state that a free key does
// not unlock them. The sentence is empty on servers that declare
// no paidRequired tools, so their copy is unchanged.
function paidTierTools() {
  return Object.entries(TOOLS).filter(([, t]) => t && t.paidRequired);
}

function paidTierSentence() {
  const paid = paidTierTools();
  if (!paid.length) return "";
  const list = paid.map(([n, t]) =>
    `${n}${t.paidPrice && t.paidPrice.label
      ? ` (${t.paidPrice.label})` : ""}`).join(", ");
  return `Paid-tier tools on this server: ${list}. Paid-tier tools ` +
    `need a paid-tier fleet key; a free key raises call limits ` +
    `but does not unlock them.`;
}

// ---------------------------------------------------------------------------
// MCP resources extension (chassis v1.3.0). Everything in this
// section is inert unless the server's config stamps
// RESOURCES_ENABLED. The per-server surface comes from the tools
// module's resource hooks:
//   resourceCatalog(data)      -> [{uri, name, title, description,
//                                  mimeType}] concrete resources
//   RESOURCE_TEMPLATES         -> [{uriTemplate, name, title,
//                                  description, mimeType}]
//   resourceRead(uri, data, ctx) -> {contents: [{uri, mimeType,
//                                  text}]} or null when unknown
//   resourceVersion(uri, data) -> content version string for one URI
//   resourceListVersion(data)  -> version string for the list itself
//   RESOURCE_DOC               -> static [{uri, name, description}]
//                                  for llms.txt / index / trust copy
// Subscriptions persist in the ToolStats DO store under the
// caller's identity: "key:<sha256 prefix>" for verified key
// holders, else the agent join key ("join:..."). A resource's
// effective change version is its content version plus a
// recorder-bumped epoch (POST /admin/resource-changed), so an
// open GET stream fires notifications/resources/updated when
// either the served content changes or the daily recorder
// signals new data for that URI.
// ---------------------------------------------------------------------------

async function storeGet(env, ns, key) {
  if (!env || !env.TOOL_STATS) return null;
  try {
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    const res = await stub.fetch("https://tool-stats/store-get?ns=" +
      encodeURIComponent(ns) + "&key=" + encodeURIComponent(key));
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    return body ? body.value : null;
  } catch { return null; }
}

async function storePut(env, ns, key, value) {
  if (!env || !env.TOOL_STATS) return false;
  try {
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    const res = await stub.fetch("https://tool-stats/store-put", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ns, key, value }),
    });
    return res.ok;
  } catch { return false; }
}

// The identity a subscription or watchlist belongs to. Verified
// key holders get a stable per-key identity; everyone else gets
// the session join key (IP /24 + presented-key hash + UA), which
// is stable for a client setup but not across networks.
async function callerIdentity(request, ctx) {
  if (!request) return "join:unknown";
  const auth = await resolveKey(request, ctx);
  if (auth && typeof auth === "object") {
    const raw = extractBearerKey(request);
    if (raw) return "key:" + (await hashKey(raw));
  }
  return "join:" + (await agentJoinKey(request, await presentedKeyHash(request)));
}

async function getSubscriptions(env, identity) {
  const rec = await storeGet(env, "resourceSubs", identity);
  return rec && Array.isArray(rec.uris) ? rec.uris : [];
}

async function setSubscription(env, identity, uri, on) {
  const uris = await getSubscriptions(env, identity);
  const next = on
    ? [...new Set([...uris, uri])]
    : uris.filter((u) => u !== uri);
  await storePut(env, "resourceSubs", identity, {
    uris: next, updated_at: new Date().toISOString(),
  });
  return next;
}

async function resourceEpochs(env) {
  return (await storeGet(env, "resourceEpochs", "epochs")) || {};
}

function safeResourceVersion(uri, data) {
  try {
    return typeof resourceVersion === "function"
      ? String(resourceVersion(uri, data)) : "";
  } catch { return ""; }
}

function safeResourceListVersion(data) {
  try {
    return typeof resourceListVersion === "function"
      ? String(resourceListVersion(data)) : "";
  } catch { return ""; }
}

async function effectiveResourceVersion(env, uri, data, epochs) {
  const ep = epochs && typeof epochs[uri] === "number" ? epochs[uri] : 0;
  return safeResourceVersion(uri, data) + "|e" + ep;
}

function resourceDocList() {
  return typeof RESOURCE_DOC !== "undefined" && Array.isArray(RESOURCE_DOC)
    ? RESOURCE_DOC : [];
}

// Server-to-client stream (Streamable HTTP GET stream). Opened
// only on resources-enabled servers when the client asks for
// text/event-stream on /mcp. Polls the caller's subscribed URIs
// every 15 seconds; when a URI's effective version advances past
// the version baselined at stream open, sends
// notifications/resources/updated for it, and
// notifications/resources/list_changed when the list version
// moves. The stream closes itself after about 9 minutes (clients
// reconnect; isolates do not live forever) and sends comment
// heartbeats so intermediaries keep it open.
async function resourceStream(request, env, cfCtx) {
  const ctx = {
    request, env: env || {}, authCache: new Map(),
    waitUntil: cfCtx && typeof cfCtx.waitUntil === "function"
      ? cfCtx.waitUntil.bind(cfCtx) : null,
  };
  const identity = await callerIdentity(request, ctx);
  const stream = new TransformStream();
  const writer = stream.writable.getWriter();
  const enc = new TextEncoder();
  const sendEvent = async (obj) => {
    await writer.write(enc.encode(
      "event: message\ndata: " + JSON.stringify(obj) + "\n\n"));
  };
  const run = (async () => {
    try {
      await writer.write(enc.encode(": resource stream open\n\n"));
      let data = null;
      try { data = await loadData(env); } catch { data = null; }
      let epochs = await resourceEpochs(env);
      let listVer = data ? safeResourceListVersion(data) : null;
      const versions = {};
      if (data) {
        for (const uri of await getSubscriptions(env, identity)) {
          versions[uri] = await effectiveResourceVersion(env, uri, data, epochs);
        }
      }
      const deadline = Date.now() + 9 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15000));
        try { data = await loadData(env); } catch { data = null; }
        epochs = await resourceEpochs(env);
        if (data) {
          const lv = safeResourceListVersion(data);
          if (listVer !== null && lv !== listVer) {
            await sendEvent({
              jsonrpc: "2.0",
              method: "notifications/resources/list_changed",
            });
          }
          listVer = lv;
          for (const uri of await getSubscriptions(env, identity)) {
            const v = await effectiveResourceVersion(env, uri, data, epochs);
            if (versions[uri] === undefined) { versions[uri] = v; continue; }
            if (versions[uri] !== v) {
              versions[uri] = v;
              await sendEvent({
                jsonrpc: "2.0",
                method: "notifications/resources/updated",
                params: { uri },
              });
            }
          }
        }
        await writer.write(enc.encode(": keep-alive\n\n"));
      }
    } catch { /* client went away or stream errored: just end */ }
    try { await writer.close(); } catch { /* already closed */ }
  })();
  if (cfCtx && typeof cfCtx.waitUntil === "function") cfCtx.waitUntil(run);
  return new Response(stream.readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    },
  });
}

// ---------------------------------------------------------------------------
// JSON-RPC handling
// ---------------------------------------------------------------------------

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

// ---------------------------------------------------------------------------
// Key funnel (milk-program Lane 2 pattern)
// ---------------------------------------------------------------------------


// Fleet fetch: prefer a Cloudflare service binding (env.<NAME>, no
// public HTTP hop) and fall back to a plain fetch. A Worker fetching
// a *.workers.dev URL gets Cloudflare error 1042, which silently
// degraded the key funnel to anonymous and broke sibling joins
// until 2026-12-28; service bindings are the fix (see
// ~/workspace/mcp-fleet/chassis-1042-fix-2026-12-28/FIX.md).
async function fleetFetch(env, bindingName, url, init) {
  const svc = env && env[bindingName];
  if (svc && typeof svc.fetch === "function") return svc.fetch(url, init);
  return fetch(url, init);
}

async function resolveKey(request, ctx) {
  if (!request) return null;
  const authz = request.headers.get("Authorization") || "";
  const m = authz.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const key = m[1].trim();
  if (!key.startsWith(KEY_PREFIX)) return "invalid";
  if (ctx && ctx.authCache && ctx.authCache.has(key)) return ctx.authCache.get(key);
  let out = null;
  try {
    const res = await fleetFetch(ctx && ctx.env, "API_TIERS", KEY_VERIFY_URL, {
      headers: {
        Authorization: `Bearer ${key}`,
        "User-Agent": `${SERVER_INFO.name}-mcp/1.0 (${MCP_ENDPOINT})`,
      },
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 200) {
      const body = await res.json().catch(() => null);
      if (body && typeof body.tier === "string") out = { tier: body.tier };
    } else if (res.status === 401 || res.status === 403) {
      out = "invalid";
    } else {
      out = "unreachable";
    }
  } catch {
    out = "unreachable"; // store unreachable: anonymous depth, never an outage
  }
  if (ctx && ctx.authCache) ctx.authCache.set(key, out);
  return out;
}

const ANON_DAILY_CAP = 25;
const KEYED_DAILY_CAP = 1000;
const capBuckets = new Map();

function capExceeded(bucketId, limit) {
  const day = todayPT();
  const id = day + "|" + bucketId;
  let b = capBuckets.get(id);
  if (!b) {
    if (capBuckets.size > 5000) {
      for (const k of capBuckets.keys()) {
        if (!k.startsWith(day + "|")) capBuckets.delete(k);
      }
    }
    b = { count: 0 };
    capBuckets.set(id, b);
  }
  b.count += 1;
  return b.count > limit;
}

function extractBearerKey(request) {
  if (!request) return null;
  const authz = request.headers.get("Authorization") || "";
  const m = authz.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

async function hashKey(key) {
  const buf = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

const ANON_CAP_MESSAGE =
  `Daily limit reached for anonymous MCP calls (${ANON_DAILY_CAP} per day). ` +
  "A free API key raises the limit to 1,000 calls per day and works across " +
  `the whole fleet: sign up with your email at ${KEY_SIGNUP_URL} and send ` +
  "the key as an Authorization: Bearer header with your MCP requests. " +
  SOURCE_LINE;

const KEYED_CAP_MESSAGE =
  `Daily limit reached for keyed MCP calls (${KEYED_DAILY_CAP} per day). ` +
  "Your API key has used its 1,000 MCP calls for today. " + SOURCE_LINE;

// Best-effort ToolStats fire-and-forget; a counting failure never
// affects the call.
function statsFire(env, ctx, path) {
  if (!env || !env.TOOL_STATS) return;
  try {
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    const p = stub.fetch("https://tool-stats" + path).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
  } catch { /* counting is best-effort */ }
}

const METHOD_BUCKETS = [
  "initialize", "tools/list", "tools/call", "ping",
  "resources/list", "resources/read", "prompts/list", "prompts/get",
  "resources/templates/list", "resources/subscribe",
  "resources/unsubscribe",
  "notifications/initialized", "skills/list", "skills/get", "other",
];

// ---------------------------------------------------------------------------
// Agent measurement (chassis v1.2.3, CTR program W1; spec in
// mcp-fleet/agent-ctr-2026-12-30/MEASUREMENT.md). Three event types
// are recorded in the ToolStats DO: initialize (with a fingerprint),
// tools/list, tools/call (with outcome). The fingerprint is a
// SHA-256 over clientInfo name + version + protocolVersion +
// (verified key id | caller IP /24): it identifies an agent
// software setup, never a person, and no raw IP is ever stored (the
// /24 enters only as hash input). Sessions join on the
// Mcp-Session-Id header when the client sends one, else on a hash
// of IP /24 + presented-key hash + user-agent; the join is an
// approximation for stateless clients and the stats read says so
// via field naming, not fine print. Recording is awaited (so a
// session's events land in order) but fail-silent: a measurement
// failure never changes a response.
// ---------------------------------------------------------------------------

const AGENT_CRAWLER_PATTERNS = [
  "fleet-health", "ctr-program-probe", "glama", "registry", "validator",
];

function agentIsCrawler(clientName, ua) {
  const n = String(clientName || "").toLowerCase();
  const u = String(ua || "").toLowerCase();
  return AGENT_CRAWLER_PATTERNS.some((p) => n.includes(p) || u.includes(p));
}

function ipPrefix(ip) {
  const s = String(ip || "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) {
    return s.split(".").slice(0, 3).join(".") + ".0/24";
  }
  if (s.includes(":")) return s.split(":").slice(0, 3).join(":") + "::/48";
  return "unknown";
}

// Hash of the fleet key as presented (no store verification): used
// only to keep a session's join key stable across its requests.
async function presentedKeyHash(request) {
  const raw = extractBearerKey(request);
  if (!raw || !raw.startsWith(KEY_PREFIX)) return null;
  return hashKey(raw);
}

async function agentJoinKey(request, keyHash) {
  if (!request) return "f:unknown";
  const sid = request.headers.get("Mcp-Session-Id");
  if (sid) return "s:" + (await fleetSha256Hex(sid)).slice(0, 32);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ua = request.headers.get("User-Agent") || "";
  const input = ipPrefix(ip) + "|" + (keyHash || "anon") + "|" + ua.slice(0, 120);
  return "f:" + (await fleetSha256Hex(input)).slice(0, 32);
}

async function agentEvent(env, payload) {
  if (!env || !env.TOOL_STATS) return;
  try {
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    await stub.fetch("https://tool-stats/agent-event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch { /* measurement is best-effort; never affects the call */ }
}

async function agentObserveInitialize(env, ctx, params) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    const ci = (params && params.clientInfo) || {};
    const name = typeof ci.name === "string" ? ci.name.slice(0, 80) : "";
    const version = typeof ci.version === "string" ? ci.version.slice(0, 40) : "";
    const proto = params && typeof params.protocolVersion === "string"
      ? params.protocolVersion : "";
    const auth = await resolveKey(request, ctx);
    const keyed = !!(auth && typeof auth === "object");
    const pkh = await presentedKeyHash(request);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const identity = keyed && pkh ? "key:" + pkh : "ip:" + ipPrefix(ip);
    const fp = (await fleetSha256Hex(
      [name, version, proto, identity].join("\n"))).slice(0, 32);
    await agentEvent(env, {
      type: "init", fp, family: name || "unknown", keyed,
      crawler: agentIsCrawler(name, request.headers.get("User-Agent")),
      join: await agentJoinKey(request, pkh),
    });
  } catch { /* best-effort */ }
}

async function agentObserveList(env, ctx) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    await agentEvent(env, {
      type: "list",
      join: await agentJoinKey(request, await presentedKeyHash(request)),
    });
  } catch { /* best-effort */ }
}

async function agentObserveCall(env, ctx, ok) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    await agentEvent(env, {
      type: "call", ok: !!ok,
      join: await agentJoinKey(request, await presentedKeyHash(request)),
    });
  } catch { /* best-effort */ }
}

// Resource + prompt measurement (chassis v1.3.1). Same best-effort
// contract as the tool observers: the event joins the caller's
// session, and the DO attributes the day's fingerprint from the
// session record written at initialize. kind is one of list /
// read / sub / unsub for resources (uri set for all but list) and
// list / get for prompts.
async function agentObserveResource(env, ctx, kind, uri) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    await agentEvent(env, {
      type: "res", kind,
      uri: uri ? String(uri).slice(0, 200) : "",
      join: await agentJoinKey(request, await presentedKeyHash(request)),
    });
  } catch { /* best-effort */ }
}

async function agentObservePrompt(env, ctx, kind) {
  try {
    const request = ctx && ctx.request;
    if (!request) return;
    await agentEvent(env, {
      type: "prompt", kind,
      join: await agentJoinKey(request, await presentedKeyHash(request)),
    });
  } catch { /* best-effort */ }
}


// ---------------------------------------------------------------------------
// Skills manifest helper. Through chassis v1.2.1 this backed the
// SEP-2640 skills/list + skills/get MCP methods and the skill://
// resources; v1.2.2 removed those MCP methods (method-not-found now)
// after the Claude Connectors Directory rejection, so skillManifest
// is retained only for a possible future re-advertisement (see the
// v1.2.2 note at CHASSIS_VERSION for the two fixes that must land
// first). The live skills surface is the HTTP well-known index
// below (skillsWellKnownIndex), which is unchanged.
// ---------------------------------------------------------------------------

async function fleetSha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function skillManifest() {
  const out = [];
  for (const sk of SKILLS) {
    out.push({
      name: sk.name,
      description: sk.description,
      files: [{
        path: "SKILL.md",
        digest: await fleetSha256Hex(sk.content),
        size: new TextEncoder().encode(sk.content).length,
      }],
    });
  }
  return out;
}

// Agent Skills discovery index (agentskills.io discovery v0.2.0, the
// document skills.sh and the npx skills installer crawl). Entries are
// generated from the same SKILLS stamped into this server, so
// the index can never drift from the served skills; the digest is the
// SHA-256 of the exact SKILL.md bytes served at the entry's url.
async function skillsWellKnownIndex(origin) {
  const out = [];
  for (const sk of SKILLS) {
    out.push({
      name: sk.name,
      description: sk.description,
      type: "skill-md",
      url: `${origin}/.well-known/skills/${sk.name}/SKILL.md`,
      digest: "sha256:" + (await fleetSha256Hex(sk.content)),
    });
  }
  return {
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: out,
  };
}

export async function handleRpc(msg, env, ctx) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;

  if (method !== "tools/call") {
    const bucket = METHOD_BUCKETS.includes(method) ? method : "other";
    let path = "/count-method?method=" + encodeURIComponent(bucket);
    if (method === "initialize" && params && params.clientInfo &&
        typeof params.clientInfo.name === "string" && params.clientInfo.name) {
      path += "&client=" + encodeURIComponent(params.clientInfo.name.slice(0, 80));
    }
    statsFire(env, ctx, path);
  }

  switch (method) {
    case "initialize": {
      await agentObserveInitialize(env, ctx, params);
      // Honest versioning: negotiate to the client's version when
      // supported, else our latest supported. Never echo a version
      // this server does not implement.
      const requested = params && params.protocolVersion;
      const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : PROTOCOL_VERSION;
      const caps = { tools: { listChanged: false } };
      if (RESOURCES_ENABLED) {
        caps.resources = { subscribe: true, listChanged: true };
      }
      if (PROMPTS_ENABLED) caps.prompts = { listChanged: false };
      return rpcResult(id, {
        protocolVersion: negotiated,
        capabilities: caps,
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
        data: await dataBlockSafe(env),
      });
    }
    case "ping":
      return isNotification ? null : rpcResult(id, {});
    case "tools/list":
      await agentObserveList(env, ctx);
      return rpcResult(id, { tools: toolList(requestProfile(ctx)) });
    // v1.2.2: skills/list and skills/get are intentionally NOT
    // handled here, and neither are resources/* on servers that
    // do not stamp the v1.3.0 resources extension or prompts/*
    // on servers that do not stamp the v1.3.1 prompts flag.
    // They fall through to the default method-not-found
    // (-32601), the proven-approved shape (see the v1.2.2 note
    // at CHASSIS_VERSION). Skills remain available over HTTP at
    // /.well-known/skills/ only.
    case "resources/list": {
      if (!RESOURCES_ENABLED) {
        return rpcError(id, -32601, `method not found: ${method}`);
      }
      try {
        const data = await loadData(env);
        const resources = typeof resourceCatalog === "function"
          ? resourceCatalog(data) : [];
        await agentObserveResource(env, ctx, "list", "");
        return rpcResult(id, { resources });
      } catch (e) {
        return rpcError(id, -32603, `resources/list failed: ${e.message}`);
      }
    }
    case "resources/templates/list": {
      if (!RESOURCES_ENABLED) {
        return rpcError(id, -32601, `method not found: ${method}`);
      }
      const templates = typeof RESOURCE_TEMPLATES !== "undefined" &&
        Array.isArray(RESOURCE_TEMPLATES) ? RESOURCE_TEMPLATES : [];
      return rpcResult(id, { resourceTemplates: templates });
    }
    case "resources/read": {
      if (!RESOURCES_ENABLED) {
        return rpcError(id, -32601, `method not found: ${method}`);
      }
      const uri = params && typeof params.uri === "string" ? params.uri : "";
      if (!uri) return rpcError(id, -32602, "resources/read requires a uri");
      try {
        const data = await loadData(env);
        const out = typeof resourceRead === "function"
          ? await resourceRead(uri, data, {
              env: env || {},
              request: ctx && ctx.request,
              auth: await resolveKey(ctx && ctx.request, ctx),
            })
          : null;
        if (!out) return rpcError(id, -32002, `resource not found: ${uri}`);
        await agentObserveResource(env, ctx, "read", uri);
        return rpcResult(id, out);
      } catch (e) {
        return rpcError(id, -32603, `resources/read failed: ${e.message}`);
      }
    }
    case "resources/subscribe":
    case "resources/unsubscribe": {
      if (!RESOURCES_ENABLED) {
        return rpcError(id, -32601, `method not found: ${method}`);
      }
      const uri = params && typeof params.uri === "string" ? params.uri : "";
      if (!uri) return rpcError(id, -32602, `${method} requires a uri`);
      const identity = await callerIdentity(ctx && ctx.request, ctx);
      await setSubscription(env, identity, uri, method === "resources/subscribe");
      await agentObserveResource(env, ctx,
        method === "resources/subscribe" ? "sub" : "unsub", uri);
      return rpcResult(id, {});
    }
    case "prompts/list": {
      if (!PROMPTS_ENABLED) {
        return rpcError(id, -32601, `method not found: ${method}`);
      }
      try {
        const prompts = typeof promptCatalog === "function"
          ? promptCatalog() : [];
        await agentObservePrompt(env, ctx, "list");
        return rpcResult(id, { prompts });
      } catch (e) {
        return rpcError(id, -32603, `prompts/list failed: ${e.message}`);
      }
    }
    case "prompts/get": {
      if (!PROMPTS_ENABLED) {
        return rpcError(id, -32601, `method not found: ${method}`);
      }
      const pname = params && typeof params.name === "string"
        ? params.name : "";
      if (!pname) return rpcError(id, -32602, "prompts/get requires a name");
      try {
        const out = typeof promptGet === "function"
          ? promptGet(pname, (params && params.arguments) || {})
          : null;
        if (!out) return rpcError(id, -32602, `unknown prompt: ${pname}`);
        await agentObservePrompt(env, ctx, "get");
        return rpcResult(id, out);
      } catch (e) {
        return rpcError(id, -32603, `prompts/get failed: ${e.message}`);
      }
    }
    case "tools/call": {
      const name = params && params.name;
      const tool = TOOLS[name];
      if (!tool) {
        statsFire(env, ctx, "/count-method?method=" + encodeURIComponent("tools/call"));
        await agentObserveCall(env, ctx, false);
        return rpcError(id, -32602, `unknown tool: ${name}`);
      }
      if (!liteAllows(ctx, name)) {
        statsFire(env, ctx, "/count-method?method=" + encodeURIComponent("tools/call"));
        await agentObserveCall(env, ctx, false);
        return rpcError(id, -32602, `tool ${name} is not served on the lite profile of this server; connect to the same endpoint without ?profile=lite for the full tool surface`);
      }
      // Funnel: resolve the caller's key (memoized per request). A
      // verified key of ANY tier makes the caller keyed. Invalid or
      // unreachable store = anonymous (fail soft, never an outage).
      const request = ctx && ctx.request;
      const auth = await resolveKey(request, ctx);
      const keyed = !!(auth && typeof auth === "object");
      const rawKey = keyed ? extractBearerKey(request) : null;
      statsFire(env, ctx, "/count?tool=" + encodeURIComponent(name));
      statsFire(env, ctx, "/count-method?method=" + encodeURIComponent("tools/call"));
      statsFire(env, ctx, "/count-auth?kind=" + (keyed ? "keyed" : "anonymous"));
      const ip = (request && request.headers.get("CF-Connecting-IP")) || "unknown";
      const keyHash = keyed && rawKey ? await hashKey(rawKey) : null;
      let capped = false;
      if (keyed && keyHash) {
        capped = capExceeded("key:" + keyHash, KEYED_DAILY_CAP);
      } else {
        capped = capExceeded("ip:" + ip, ANON_DAILY_CAP);
      }
      if (capped) {
        statsFire(env, ctx, "/count-cap");
        // Funnel Shape 1 (v1.2.5, config-gated, anonymous only):
        // the structured cap envelope replaces the plain error
        // text. Any failure inside the funnel falls back to the
        // legacy message below, byte for byte.
        let cappedResult = null;
        if (FUNNEL && !keyed) {
          try {
            cappedResult = await funnelCapResult(env, name, "ip:" + ip);
          } catch { cappedResult = null; }
        }
        if (!cappedResult) {
          let msg = (keyed ? KEYED_CAP_MESSAGE : ANON_CAP_MESSAGE) +
            " " + FLEET_KEY_SENTENCE;
          const cp = capPointer(name);
          if (cp) {
            msg += " " + cp.line;
            statsFire(env, ctx, "/count-pointer?tool=" +
              encodeURIComponent(name) + "&sibling=" +
              encodeURIComponent(cp.entry.sibling_slug));
          }
          cappedResult = toolError(msg);
        }
        await maybeReceipt(env, {
          name, args: params.arguments || {}, result: cappedResult,
          state: "denied", policy: "cap_hit", keyed, auth, keyHash,
        });
        await agentObserveCall(env, ctx, false);
        return rpcResult(id, cappedResult);
      }
      if (keyHash) {
        statsFire(env, ctx, "/count-key?hash=" + encodeURIComponent(keyHash));
      }
      const callCtx = {
        env: env || {},
        auth: keyed ? auth : null,
        // keyHash (v1.3.0): the SHA-256 prefix of the caller's
        // verified key, null for anonymous callers. Tools that
        // persist per-caller state (watchlists) key it by this
        // hash, the same identity subscriptions use; the raw key
        // is never exposed to tools. Additive: pre-v1.3.0 tools
        // ignore the field.
        keyHash: keyHash || null,
        authStatus: keyed ? "keyed:" + auth.tier
          : auth === "invalid" ? "invalid_key_ignored"
          : auth === "unreachable" ? "key_store_unreachable_anonymous"
          : "anonymous",
      };
      try {
        const data = await loadData(env);
        // Funnel Shape 2 (v1.2.5, config-gated): a keyRequired tool
        // called without a key gets the key_required envelope
        // instead of running. The tool does not run, so nothing it
        // would have charged for is computed or leaked.
        if (FUNNEL && tool.keyRequired && !keyed) {
          const krResult = funnelKeyRequiredResult(name, tool, data);
          await maybeReceipt(env, {
            name, args: params.arguments || {}, result: krResult,
            state: "denied", policy: "key_required", keyed, auth, keyHash,
          });
          await agentObserveCall(env, ctx, false);
          return rpcResult(id, krResult);
        }
        // Paid gate (v1.2.7): a paidRequired tool runs only for a
        // verified paid-tier key. The tool does not run otherwise,
        // so nothing it would have charged for is computed or
        // leaked; an optional paidTaste hook supplies the bounded
        // free taste that rides inside the envelope. Not gated on
        // FUNNEL: enforcement must not depend on funnel opt-in.
        if (tool.paidRequired && !isPaidTier(auth)) {
          let taste = null;
          if (typeof tool.paidTaste === "function") {
            try {
              taste = await tool.paidTaste(
                params.arguments || {}, data, callCtx);
            } catch { taste = null; }
          }
          const prResult = paidRequiredResult(name, tool, data, taste);
          await maybeReceipt(env, {
            name, args: params.arguments || {}, result: prResult,
            state: "denied", policy: "paid_required", keyed, auth, keyHash,
          });
          await agentObserveCall(env, ctx, false);
          return rpcResult(id, prResult);
        }
        const result = await tool.run(params.arguments || {}, data, callCtx);
        // Funnel Shape 3: routing answer on error results.
        funnelTryInstead(result, tool, params.arguments || {});
        const ptr = adjacencyPointer(name, result, callCtx);
        if (ptr && Array.isArray(result.content)) {
          result.content = [...result.content,
            { type: "text", text: ptr.line }];
          statsFire(env, ctx, "/count-pointer?tool=" +
            encodeURIComponent(name) + "&sibling=" +
            encodeURIComponent(ptr.entry.sibling_slug));
        }
        // Funnel Shape 4: the _meta.fleet state footer on
        // successful hero-tool results.
        funnelFooter(result, name, keyed, ptr);
        await maybeReceipt(env, {
          name, args: params.arguments || {}, result,
          state: result.isError ? "error" : "ok", policy: "allowed",
          keyed, auth, keyHash,
        });
        await agentObserveCall(env, ctx, !result.isError);
        return rpcResult(id, result);
      } catch (e) {
        const errResult = toolError(`tool failed: ${e.message}`);
        funnelTryInstead(errResult, tool, params.arguments || {});
        await maybeReceipt(env, {
          name, args: params.arguments || {}, result: errResult,
          state: "error", policy: "allowed", keyed, auth, keyHash,
        });
        await agentObserveCall(env, ctx, false);
        return rpcResult(id, errResult);
      }
    }
    default:
      if (isNotification) return null;
      return rpcError(id, -32601, `method not found: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Best-effort free-tier rate limit: per-IP fixed window, per isolate.
// ---------------------------------------------------------------------------

const RATE_LIMIT = 600; // requests per window per IP
const RATE_WINDOW_MS = 60 * 60 * 1000;
const rateBuckets = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const b = rateBuckets.get(ip);
  if (!b || now - b.start > RATE_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return false;
  }
  b.count += 1;
  return b.count > RATE_LIMIT;
}

// ---------------------------------------------------------------------------
// ToolStats Durable Object: per-tool counts plus per-day maps for
// methods, initialize clientInfo names, the keyed/anonymous split and
// cap hits (35-day rolling window). Plain class (no cloudflare:workers
// import) so this file stays dependency-free and node-importable.
// Read surface: GET /admin/tool-stats (X-Admin-Secret).
// ---------------------------------------------------------------------------

function dayDiff(a, b) {
  // Whole days between two YYYY-MM-DD dates (PT day strings).
  const ms = Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z");
  return Math.round(ms / 86400000);
}

function pruneDays(map) {
  const keys = Object.keys(map).sort();
  while (keys.length > 35) delete map[keys.shift()];
  return map;
}

// Agent-measurement day record (v1.2.3). fpSet holds the day's
// distinct agent fingerprints (capped at 500; beyond the cap the
// day reports fingerprint_cap: true and unique counts stop growing
// while event counts keep counting). families[fam] tracks
// initialize events, unique fingerprints, tools/list events and
// tools/call events attributed through the session join.
function emptyAgentDay() {
  return {
    init: 0, list: 0, firstCall: 0, repeatCall: 0, payoff: 0,
    keyedSessions: 0, crawlerInit: 0, fpSet: [], fpOverflow: false,
    families: {}, res: null,
  };
}

// Resource + prompt measurement day record (v1.3.1). fpSet holds
// the day's distinct agent fingerprints that touched a resource
// (same 500 cap semantics as the tool funnel's fpSet). byUri
// attributes reads and subscribes per resource URI; each URI's
// readers list holds distinct fingerprints (capped at 200) so
// unique readers per URI is a count, never a guess.
function emptyResDay() {
  return {
    list: 0, reads: 0, subs: 0, unsubs: 0,
    promptList: 0, promptGet: 0, fpSet: [], byUri: {},
  };
}

function agentDayView(d, authBucket) {
  const fams = {};
  for (const [fam, fe] of Object.entries(d.families || {})) {
    fams[fam] = {
      initialize_events: fe.init || 0,
      unique_fingerprints: fe.uniq || 0,
      tools_list_events: fe.list || 0,
      tools_call_events: fe.calls || 0,
    };
  }
  const keyed = (authBucket && authBucket.tools_call_keyed) || 0;
  const anon = (authBucket && authBucket.tools_call_anonymous) || 0;
  return {
    initialize_events: d.init || 0,
    unique_fingerprints: (d.fpSet || []).length,
    fingerprint_cap: d.fpOverflow ? "500+" : null,
    tools_list_events: d.list || 0,
    first_call_sessions: d.firstCall || 0,
    repeat_call_sessions: d.repeatCall || 0,
    payoff_sessions: d.payoff || 0,
    keyed_sessions: d.keyedSessions || 0,
    keyed_share_calls: keyed + anon > 0
      ? Math.round((keyed / (keyed + anon)) * 1000) / 1000 : null,
    crawler_initialize_events: d.crawlerInit || 0,
    by_client_family: fams,
    resources: resDayView(d.res),
  };
}

// Resources view for one agent day (v1.3.1). Days recorded before
// the resource instrumentation shipped have no res record and
// read as zeros.
function resDayView(res) {
  const r = res && typeof res === "object" ? res : emptyResDay();
  const byUri = {};
  for (const [uri, b] of Object.entries(r.byUri || {})) {
    byUri[uri] = {
      reads: b.reads || 0,
      unique_readers: (b.readers || []).length,
      subscribes: b.subs || 0,
      unsubscribes: b.unsubs || 0,
    };
  }
  return {
    list_events: r.list || 0,
    reads: r.reads || 0,
    unique_readers: (r.fpSet || []).length,
    reader_fingerprint_cap: (r.fpSet || []).length >= 500 ? "500+" : null,
    subscribes: r.subs || 0,
    unsubscribes: r.unsubs || 0,
    prompt_list_events: r.promptList || 0,
    prompt_get_events: r.promptGet || 0,
    by_uri: byUri,
  };
}

export class ToolStats {
  constructor(state, env) {
    this.storage = state.storage;
  }

  async bumpDayMap(key, field) {
    const map = (await this.storage.get(key)) || {};
    const day = todayPT();
    const bucket = map[day] || {};
    bucket[field] = (bucket[field] || 0) + 1;
    map[day] = bucket;
    pruneDays(map);
    await this.storage.put(key, map);
    return bucket[field];
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/count") {
      const tool = String(url.searchParams.get("tool") || "unknown").slice(0, 80);
      const counts = (await this.storage.get("counts")) || {};
      counts[tool] = (counts[tool] || 0) + 1;
      const days = (await this.storage.get("days")) || {};
      const day = todayPT();
      const bucket = days[day] || {};
      bucket[tool] = (bucket[tool] || 0) + 1;
      days[day] = bucket;
      pruneDays(days);
      await this.storage.put("counts", counts);
      await this.storage.put("days", days);
      return Response.json({ ok: true, tool, total: counts[tool] });
    }
    if (url.pathname === "/count-method") {
      const raw = String(url.searchParams.get("method") || "other");
      const method = METHOD_BUCKETS.includes(raw) ? raw : "other";
      const total = await this.bumpDayMap("methodDays", method);
      const client = String(url.searchParams.get("client") || "").slice(0, 80);
      if (client) await this.bumpDayMap("clientDays", client);
      return Response.json({ ok: true, method, total });
    }
    if (url.pathname === "/count-auth") {
      const kind = url.searchParams.get("kind") === "keyed"
        ? "tools_call_keyed" : "tools_call_anonymous";
      const total = await this.bumpDayMap("authDays", kind);
      return Response.json({ ok: true, kind, total });
    }
    if (url.pathname === "/count-cap") {
      const total = await this.bumpDayMap("authDays", "cap_hits");
      return Response.json({ ok: true, kind: "cap_hits", total });
    }
    if (url.pathname === "/count-pointer") {
      // Pointer measurement (v1.1.0): one counter per tool>sibling
      // pair per day. The fleet rollup joins this with first-seen
      // key data on the sibling to compute pointer-to-first-call
      // rates; a pair under 0.5% after 60 days loses its map row.
      const tool = String(url.searchParams.get("tool") || "unknown").slice(0, 80);
      const sibling = String(url.searchParams.get("sibling") || "unknown").slice(0, 80);
      const total = await this.bumpDayMap("pointerDays", tool + ">" + sibling);
      return Response.json({ ok: true, kind: "pointer", total });
    }
    if (url.pathname === "/count-key") {
      // Per-key-hash usage (v1.1.0) for the cross-server key rollup:
      // hash prefix only (32 hex chars of SHA-256, as in the cap
      // buckets), never a raw key. Records first/last day + calls
      // on THIS server; the rollup joins across servers by hash.
      const hash = String(url.searchParams.get("hash") || "").slice(0, 32);
      if (!/^[0-9a-f]{16,32}$/.test(hash)) {
        return Response.json({ ok: false, kind: "key_use" }, { status: 400 });
      }
      const keyUse = (await this.storage.get("keyUse")) || {};
      const day = todayPT();
      const rec = keyUse[hash] || { first: day, last: day, calls: 0 };
      rec.last = day;
      rec.calls += 1;
      keyUse[hash] = rec;
      // Bound storage: drop keys idle over 35 days, then oldest-seen
      // beyond 5,000 keys.
      for (const h of Object.keys(keyUse)) {
        if (dayDiff(keyUse[h].last, day) > 35) delete keyUse[h];
      }
      const hashes = Object.keys(keyUse);
      if (hashes.length > 5000) {
        hashes.sort((a, b) => (keyUse[a].last < keyUse[b].last ? -1 : 1));
        for (const h of hashes.slice(0, hashes.length - 5000)) delete keyUse[h];
      }
      await this.storage.put("keyUse", keyUse);
      return Response.json({ ok: true, kind: "key_use", calls: rec.calls });
    }
    if (url.pathname === "/receipt-reserve") {
      // Assigns prev_hash from the chain head, computes receipt_hash
      // over the canonical body (all fields except receipt_hash and
      // sig), stores the receipt unsigned; the worker signs and
      // attaches via /receipt-attach. Serialized here so concurrent
      // isolates cannot fork the chain.
      let f;
      try { f = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
      if (!f || !f.receipt_id) return Response.json({ ok: false }, { status: 400 });
      const genesis = await receiptGenesis();
      const head = (await this.storage.get("receiptHead")) || genesis;
      const withPrev = { ...f, prev_hash: head };
      const hashBody = { ...withPrev };
      delete hashBody.receipt_hash;
      delete hashBody.sig;
      const hash = await fleetSha256Hex(canonicalJson(hashBody));
      const stored = { ...withPrev, receipt_hash: hash, sig: null };
      const order = (await this.storage.get("receiptOrder")) || [];
      await this.storage.put("receipt:" + f.receipt_id, stored);
      await this.storage.put("receiptByHash:" + hash, f.receipt_id);
      order.push(f.receipt_id);
      while (order.length > 1000) {
        const old = order.shift();
        const oldRec = await this.storage.get("receipt:" + old);
        if (oldRec) await this.storage.delete("receiptByHash:" + oldRec.receipt_hash);
        await this.storage.delete("receipt:" + old);
      }
      await this.storage.put("receiptOrder", order);
      await this.storage.put("receiptHead", hash);
      return Response.json({ ok: true, prev_hash: head, receipt_hash: hash });
    }
    if (url.pathname === "/receipt-attach") {
      let f;
      try { f = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
      if (!f || !f.receipt_id) return Response.json({ ok: false }, { status: 400 });
      const rec = await this.storage.get("receipt:" + f.receipt_id);
      if (!rec) return Response.json({ ok: false }, { status: 404 });
      rec.sig = String(f.sig || "");
      await this.storage.put("receipt:" + f.receipt_id, rec);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/receipt-get") {
      let rec = null;
      const id = url.searchParams.get("id");
      const hash = url.searchParams.get("hash");
      if (id) rec = (await this.storage.get("receipt:" + id)) || null;
      if (!rec && hash) {
        const rid = await this.storage.get("receiptByHash:" + hash);
        if (rid) rec = (await this.storage.get("receipt:" + rid)) || null;
      }
      if (!rec) return Response.json({ ok: false }, { status: 404 });
      return Response.json({ ok: true, receipt: rec });
    }
    if (url.pathname === "/receipt-head") {
      const genesis = await receiptGenesis();
      const head = (await this.storage.get("receiptHead")) || genesis;
      const order = (await this.storage.get("receiptOrder")) || [];
      return Response.json({ ok: true, head, genesis, count: order.length });
    }
    if (url.pathname === "/agent-event") {
      // Agent measurement (v1.2.3): initialize / tools/list /
      // tools/call session funnel. Sessions live for 2 hours in
      // `agentSessions` (the join window is 30 minutes; the extra
      // slack absorbs clock skew and slow clients) and are pruned
      // on every event. Crawler sessions are tracked so their
      // list/call events can be excluded, but they bump only
      // crawlerInit. A session record created by a list/call event
      // with no prior initialize is a stub (the client connected
      // before this chassis shipped, or never initialized); stubs
      // still count toward first/repeat/payoff when they qualify.
      let f;
      try { f = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
      if (!f || !["init", "list", "call", "res", "prompt"].includes(f.type)) {
        return Response.json({ ok: false }, { status: 400 });
      }
      const day = todayPT();
      const now = Date.now();
      const agentDays = (await this.storage.get("agentDays")) || {};
      const d = agentDays[day] || emptyAgentDay();
      if (!Array.isArray(d.fpSet)) d.fpSet = [];
      if (!d.families || typeof d.families !== "object") d.families = {};
      const sessions = (await this.storage.get("agentSessions")) || {};
      for (const k of Object.keys(sessions)) {
        if (now - (sessions[k].t || 0) > 2 * 3600 * 1000) delete sessions[k];
      }
      const join = String(f.join || "").slice(0, 80);
      const getSess = () => {
        if (!join) return null;
        if (!sessions[join]) {
          sessions[join] = {
            t: now, listed: false, calls: 0, fc: false, rc: false,
            payoff: false, crawler: false, fam: null, stub: true,
          };
        }
        return sessions[join];
      };
      if (f.type === "init") {
        const s = getSess();
        if (s) {
          s.t = now; s.stub = false; s.crawler = !!f.crawler;
          s.fam = String(f.family || "unknown").slice(0, 80) || "unknown";
          // v1.3.1: the fingerprint rides the session so resource
          // events later in the session attribute to the same
          // agent without re-deriving it.
          s.fp = String(f.fp || "").slice(0, 32) || s.fp || null;
        }
        if (f.crawler) {
          d.crawlerInit += 1;
        } else {
          d.init += 1;
          const fam = String(f.family || "unknown").slice(0, 80) || "unknown";
          const fe = d.families[fam] ||
            (d.families[fam] = { init: 0, uniq: 0, list: 0, calls: 0 });
          fe.init += 1;
          const fp = String(f.fp || "");
          if (fp && !d.fpSet.includes(fp)) {
            if (d.fpSet.length < 500) { d.fpSet.push(fp); fe.uniq += 1; }
            else d.fpOverflow = true;
          }
          if (f.keyed) d.keyedSessions += 1;
        }
      } else if (f.type === "list") {
        const s = getSess();
        if (s) {
          s.t = now; s.listed = true;
          if (!s.crawler) {
            d.list += 1;
            if (s.fam) {
              const fe = d.families[s.fam] ||
                (d.families[s.fam] = { init: 0, uniq: 0, list: 0, calls: 0 });
              fe.list += 1;
            }
          }
        }
      } else if (f.type === "call") {
        const s = getSess();
        if (s) {
          s.t = now;
          if (!s.crawler) {
            if (s.fam) {
              const fe = d.families[s.fam] ||
                (d.families[s.fam] = { init: 0, uniq: 0, list: 0, calls: 0 });
              fe.calls += 1;
            }
            if (s.calls === 0) {
              if (s.listed && !s.fc) { d.firstCall += 1; s.fc = true; }
              if (f.ok && !s.payoff) { d.payoff += 1; s.payoff = true; }
            } else if (s.calls === 1) {
              if (!s.rc) { d.repeatCall += 1; s.rc = true; }
              if (!s.payoff) { d.payoff += 1; s.payoff = true; }
            }
            s.calls += 1;
          }
        }
      } else if (f.type === "res" || f.type === "prompt") {
        // Resource + prompt measurement (v1.3.1). Mirrors the
        // list/call attribution: crawler sessions never count,
        // stub sessions (no initialize seen) count events but
        // cannot attribute a fingerprint.
        const s = getSess();
        if (s) {
          s.t = now;
          if (!s.crawler) {
            if (!d.res || typeof d.res !== "object") d.res = emptyResDay();
            if (!Array.isArray(d.res.fpSet)) d.res.fpSet = [];
            if (!d.res.byUri || typeof d.res.byUri !== "object") {
              d.res.byUri = {};
            }
            if (f.type === "prompt") {
              if (f.kind === "list") d.res.promptList += 1;
              else if (f.kind === "get") d.res.promptGet += 1;
            } else {
              const uri = String(f.uri || "").slice(0, 200);
              const b = uri
                ? (d.res.byUri[uri] || (d.res.byUri[uri] = {
                    reads: 0, subs: 0, unsubs: 0, readers: [],
                  }))
                : null;
              if (f.kind === "list") d.res.list += 1;
              else if (f.kind === "read") {
                d.res.reads += 1;
                if (b) {
                  b.reads += 1;
                  const fp = s.fp || null;
                  if (fp) {
                    if (!d.res.fpSet.includes(fp) &&
                        d.res.fpSet.length < 500) d.res.fpSet.push(fp);
                    if (!b.readers.includes(fp) &&
                        b.readers.length < 200) b.readers.push(fp);
                  }
                }
              } else if (f.kind === "sub") {
                d.res.subs += 1;
                if (b) b.subs += 1;
              } else if (f.kind === "unsub") {
                d.res.unsubs += 1;
                if (b) b.unsubs += 1;
              }
            }
          }
        }
      }
      agentDays[day] = d;
      pruneDays(agentDays);
      await this.storage.put("agentDays", agentDays);
      await this.storage.put("agentSessions", sessions);
      return Response.json({ ok: true, type: f.type });
    }
    if (url.pathname === "/store-put" || url.pathname === "/store-get") {
      // Generic small-value store (chassis v1.3.0, resources
      // extension): per-namespace maps for subscriptions,
      // watchlists and resource change epochs. Only the three
      // allowlisted namespaces exist; values are caller-bounded
      // JSON. This is state the resources/watch features own, not
      // stats, and it lives here because the ToolStats DO is the
      // one durable store every chassis server already has.
      const STORE_NS = ["resourceSubs", "watchlists", "resourceEpochs",
        "resourceContent"];
      if (url.pathname === "/store-put") {
        let f;
        try { f = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
        if (!f || !STORE_NS.includes(f.ns) || typeof f.key !== "string" || !f.key) {
          return Response.json({ ok: false }, { status: 400 });
        }
        const map = (await this.storage.get("store:" + f.ns)) || {};
        if (f.value === null || f.value === undefined) delete map[f.key];
        else map[f.key] = f.value;
        await this.storage.put("store:" + f.ns, map);
        return Response.json({ ok: true });
      }
      const ns = url.searchParams.get("ns") || "";
      const key = url.searchParams.get("key") || "";
      if (!STORE_NS.includes(ns) || !key) {
        return Response.json({ ok: false }, { status: 400 });
      }
      const map = (await this.storage.get("store:" + ns)) || {};
      return Response.json({ ok: true, value: map[key] ?? null });
    }
    if (url.pathname === "/read") {
      const counts = (await this.storage.get("counts")) || {};
      const days = (await this.storage.get("days")) || {};
      const methodDays = (await this.storage.get("methodDays")) || {};
      const clientDays = (await this.storage.get("clientDays")) || {};
      const authDays = (await this.storage.get("authDays")) || {};
      const pointerDays = (await this.storage.get("pointerDays")) || {};
      const keyUse = (await this.storage.get("keyUse")) || {};
      const agentDaysRaw = (await this.storage.get("agentDays")) || {};
      const today = todayPT();
      const agents = agentDayView(agentDaysRaw[today] || emptyAgentDay(),
        authDays[today] || {});
      const agentsDays = {};
      for (const [day, rec] of Object.entries(agentDaysRaw)) {
        agentsDays[day] = agentDayView(rec, authDays[day] || {});
      }
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      // Live subscription counts (v1.3.1), read from the subs
      // store at read time: how many caller identities hold how
      // many resource subscriptions right now. Zero on servers
      // that never serve resources.
      const subsMap = (await this.storage.get("store:resourceSubs")) || {};
      let subIdentities = 0, subTotal = 0;
      const subByUri = {};
      for (const rec of Object.values(subsMap)) {
        const uris = rec && Array.isArray(rec.uris) ? rec.uris : [];
        if (uris.length) subIdentities += 1;
        subTotal += uris.length;
        for (const u of uris) subByUri[u] = (subByUri[u] || 0) + 1;
      }
      const resourceSubs = {
        identities: subIdentities, active_subscriptions: subTotal,
        by_uri: subByUri,
      };
      return Response.json({ total, counts, days, methodDays, clientDays, authDays, pointerDays, keyUse, agents, agentsDays, resourceSubs, chassis: CHASSIS_VERSION });
    }
    return new Response("not found", { status: 404 });
  }
}

// ---------------------------------------------------------------------------
// Discovery documents (SEP-2127 server card + AI Catalog + llms.txt)
// ---------------------------------------------------------------------------

function serverCard() {
  // SEP-2127 (Final): cards describe remote connectivity only and
  // deliberately exclude primitives — no tools/resources/prompts
  // lists (that was the superseded SEP-1649 draft shape, removed
  // 2026-12-30). Description is the <=100-char registry text.
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: REGISTRY_NAME,
    version: SERVER_INFO.version,
    title: SERVER_INFO.title,
    description: CARD_SHORT_DESCRIPTION || CARD_DESCRIPTION,
    websiteUrl: SERVER_INFO.websiteUrl,
    remotes: [
      {
        type: "streamable-http",
        url: MCP_ENDPOINT,
        supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
      },
    ],
  };
}

function aiCatalog() {
  return {
    specVersion: "1.0",
    entries: [
      {
        identifier: `urn:air:recall-watch-mcp.jzeichner.workers.dev:mcp:${SERVER_INFO.name}`,
        displayName: SERVER_INFO.title,
        type: "application/mcp-server-card+json",
        url: `https://${"recall-watch-mcp.jzeichner.workers.dev"}/server-card`,
      },
    ],
  };
}

function glamaJson() {
  return {
    $schema: "https://glama.ai/mcp/schemas/server.json",
    maintainers: ["ultimatejordan"],
  };
}

function llmsTxt() {
  const lines = [
    `# ${SERVER_INFO.title}`,
    "",
    CARD_DESCRIPTION,
    "",
    `MCP endpoint (Streamable HTTP, JSON-RPC 2.0): ${MCP_ENDPOINT}`,
    `Human page: ${HUMAN_URL}`,
    `Trust page: https://recall-watch-mcp.jzeichner.workers.dev/trust`,
    "",
    "## Tools",
    "",
  ];
  for (const [name, t] of Object.entries(TOOLS)) {
    lines.push(`- ${name}: ${t.title || name}. ${t.description}`);
  }
  if (RESOURCES_ENABLED) {
    lines.push("", "## Resources", "");
    for (const r of resourceDocList()) {
      lines.push(`- ${r.uri}: ${r.name}. ${r.description}`);
    }
    lines.push(
      "",
      "Resources are read with resources/list and resources/read, " +
      "and are subscribable: send resources/subscribe for a URI, " +
      "keep the GET stream on this endpoint open " +
      "(Accept: text/event-stream), and the server sends " +
      "notifications/resources/updated when that URI's data " +
      "changes. Clients that do not surface resources can use the " +
      "tools above for the same data.",
      "",
    );
  }
  lines.push(
    "",
    "## Access",
    "",
    `Anonymous callers get ${ANON_DAILY_CAP} tool calls per day. A free API ` +
    `key raises the limit to ${KEYED_DAILY_CAP} per day. ${FLEET_KEY_SENTENCE} ` +
    `${paidTierSentence() ? paidTierSentence() + " " : ""}` +
    `Sign up at ${KEY_SIGNUP_URL} and send the key as an ` +
    "Authorization: Bearer header.",
    "",
    `Fleet chassis: v${CHASSIS_VERSION}`,
    "",
    SOURCE_LINE,
    "",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Trust page + audit receipts (chassis v1.2.0). The trust page is
// generated at request time from data the server already holds: its
// config, its live data block, and one live golden-query run shown
// with its source line. No figure on the page is baked.
//
// Receipts implement AUDIT-RECEIPTS-SPEC.md for servers whose config
// sets "receipts": true AND that hold a RECEIPT_SIGNING_KEY secret
// (per-server Ed25519 JWK). One receipt per tools/call outcome
// (ok / error / denied alike), hash-chained through the ToolStats
// Durable Object (the DO assigns prev_hash and receipt_hash, the
// worker signs, the DO stores the signature). A receipting failure
// degrades /health (receipts: "degraded"); it never changes the
// caller's answer. Argument and result CONTENT is never stored:
// hashes only.
// ---------------------------------------------------------------------------

let receiptsDegraded = false;
let receiptKmCache = null;

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(v).sort();
  return "{" + keys.map((k) =>
    JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
}

function uuidv7() {
  const now = Date.now();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[0] = Math.floor(now / 2 ** 40) & 0xff;
  b[1] = Math.floor(now / 2 ** 32) & 0xff;
  b[2] = Math.floor(now / 2 ** 24) & 0xff;
  b[3] = Math.floor(now / 2 ** 16) & 0xff;
  b[4] = Math.floor(now / 2 ** 8) & 0xff;
  b[5] = now & 0xff;
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function b64urlEncode(buf) {
  let s = "";
  for (const x of new Uint8Array(buf)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  const t = String(s).replace(/-/g, "+").replace(/_/g, "/");
  const pad = t.length % 4 ? "=".repeat(4 - (t.length % 4)) : "";
  const bin = atob(t + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function receiptKeyMaterial(env) {
  const raw = env && env.RECEIPT_SIGNING_KEY;
  if (!raw) return null;
  if (receiptKmCache && receiptKmCache.raw === raw) return receiptKmCache;
  try {
    const jwk = typeof raw === "string" ? JSON.parse(raw) : raw;
    const alg = { name: "Ed25519" };
    const privateKey = await crypto.subtle.importKey(
      "jwk", jwk, alg, true, ["sign"]);
    const publicKey = await crypto.subtle.importKey(
      "jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, alg, true, ["verify"]);
    const km = {
      raw, privateKey, publicKey,
      kid: jwk.kid || (SERVER_INFO.name + "-1"),
      publicX: jwk.x,
      validFrom: jwk.valid_from || null,
    };
    receiptKmCache = km;
    return km;
  } catch {
    return null;
  }
}

function receiptsLive(env) {
  return !!(RECEIPTS_ENABLED && env && env.RECEIPT_SIGNING_KEY && env.TOOL_STATS);
}

async function receiptGenesis() {
  return fleetSha256Hex("fleet-receipts-genesis:" + REGISTRY_NAME);
}

// Writes one receipt for a finished tools/call. Returns the metadata
// block for the result's _meta, or null when receipts are off or the
// write failed (the failure marks the chain degraded on /health).
async function writeReceipt(env, fields) {
  if (!receiptsLive(env)) return null;
  try {
    const km = await receiptKeyMaterial(env);
    if (!km) { receiptsDegraded = true; return null; }
    const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
    const body = { ...fields, kid: km.kid };
    const res = await stub.fetch("https://tool-stats/receipt-reserve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) { receiptsDegraded = true; return null; }
    const { receipt_hash } = await res.json();
    const sigBuf = await crypto.subtle.sign(
      { name: "Ed25519" }, km.privateKey,
      new TextEncoder().encode(receipt_hash));
    const sig = b64urlEncode(sigBuf);
    const att = await stub.fetch("https://tool-stats/receipt-attach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ receipt_id: fields.receipt_id, sig }),
    });
    if (!att.ok) { receiptsDegraded = true; return null; }
    return {
      receipt_id: fields.receipt_id,
      receipt_hash,
      kid: km.kid,
      lookup: `https://recall-watch-mcp.jzeichner.workers.dev/receipts/${fields.receipt_id}`,
      verify: `https://recall-watch-mcp.jzeichner.workers.dev/receipts/verify`,
    };
  } catch {
    receiptsDegraded = true;
    return null;
  }
}

// Attaches a receipt to a tools/call result (as result._meta.receipt)
// when receipts are live. Best-effort by design: any failure leaves
// the caller's result untouched and degrades /health instead.
async function maybeReceipt(env, o) {
  if (!RECEIPTS_ENABLED) return;
  try {
    const payload = payloadOf(o.result);
    const fallbackText = (o.result && o.result.content &&
      o.result.content[0] && o.result.content[0].text) || "";
    const resultHash = await fleetSha256Hex(
      canonicalJson(payload !== null ? payload : fallbackText));
    let freshness;
    if (payload && payload.generated_at) {
      freshness = { generated_at: payload.generated_at, data: payload.data || null };
    } else {
      let block = null;
      try { block = await dataBlockSafe(env); } catch { /* stamp only */ }
      freshness = { generated_at: new Date().toISOString(), data: block };
    }
    const meta = await writeReceipt(env, {
      receipt_id: uuidv7(),
      server: REGISTRY_NAME + "@" + SERVER_INFO.version,
      chassis: CHASSIS_VERSION,
      ts: new Date().toISOString(),
      requester_key_id: o.keyHash || "anon",
      auth_tier: o.keyed && o.auth ? o.auth.tier : "anon",
      tool: o.name,
      args_hash: await fleetSha256Hex(canonicalJson(o.args || {})),
      result_state: o.state,
      result_hash: resultHash,
      data_source: SOURCE,
      data_freshness: freshness,
      policy_result: o.policy,
    });
    if (meta) {
      o.result._meta = { ...(o.result._meta || {}), receipt: meta };
    }
  } catch {
    receiptsDegraded = true;
  }
}

async function receiptGetStored(env, id) {
  const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
  const res = await stub.fetch(
    "https://tool-stats/receipt-get?id=" + encodeURIComponent(id));
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  return body && body.receipt ? body.receipt : null;
}

async function receiptGetByHash(env, hash) {
  const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
  const res = await stub.fetch(
    "https://tool-stats/receipt-get?hash=" + encodeURIComponent(hash));
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  return body && body.receipt ? body.receipt : null;
}

// POST /receipts/verify: verifies a receipt document the caller
// already holds. Unauthenticated by design (it verifies documents,
// it does not disclose them).
async function receiptVerify(env, receipt) {
  const km = await receiptKeyMaterial(env);
  if (!km) return null;
  const out = {
    receipt_id: receipt && receipt.receipt_id || null,
    valid: false,
    signature_valid: false,
    hash_valid: false,
    stored_hash_matches: null,
    chain_intact_to: null,
    chain_anchor: null,
    stored: false,
  };
  if (!receipt || typeof receipt !== "object" || !receipt.receipt_hash) return out;
  const { receipt_hash, sig, ...rest } = receipt;
  const recomputed = await fleetSha256Hex(canonicalJson(rest));
  out.hash_valid = recomputed === receipt_hash;
  if (sig) {
    try {
      out.signature_valid = await crypto.subtle.verify(
        { name: "Ed25519" }, km.publicKey, b64urlDecode(sig),
        new TextEncoder().encode(receipt_hash));
    } catch { out.signature_valid = false; }
  }
  // Chain walk over the stored copy, link by link, as far as the
  // stored chain reaches.
  const stored = await receiptGetStored(env, receipt.receipt_id);
  if (stored) {
    out.stored = true;
    out.stored_hash_matches = stored.receipt_hash === receipt.receipt_hash;
    const genesis = await receiptGenesis();
    let cur = stored;
    let guard = 0;
    while (cur && guard < 500) {
      guard += 1;
      out.chain_intact_to = cur.receipt_id;
      out.chain_anchor = cur.prev_hash;
      if (cur.prev_hash === genesis) break;
      const prev = await receiptGetByHash(env, cur.prev_hash);
      if (!prev) break;
      cur = prev;
    }
  }
  // A receipt is valid only when the body recomputes to its claimed
  // hash, the signature covers that hash, and (when a stored copy
  // exists) the document is the stored receipt, not an edited copy.
  out.valid = !!(out.hash_valid && out.signature_valid &&
    (!out.stored || out.stored_hash_matches));
  return out;
}

// ---------------------------------------------------------------------------
// Trust page (GET /trust): everything on it is read or run at request
// time. The golden sample is the server's configured golden tool call
// (config "golden": {tool, args}), executed live for this page.
// ---------------------------------------------------------------------------

async function trustPage(env) {
  let data = null;
  try { data = await loadData(env); } catch { data = null; }
  let block = null;
  try { block = data ? dataBlock(data) : await dataBlockSafe(env); }
  catch { block = null; }

  const toolRows = Object.entries(TOOLS).map(([name, t]) => {
    const ex = t.example
      ? `<br>Example call: <code>${escHtml(name)} ${escHtml(t.example)}</code>`
      : "";
    return `<li><strong>${escHtml(name)}</strong>: ${escHtml(t.title || name)}.${ex}</li>`;
  }).join("\n");

  let goldenHtml = "<p>No golden sample is configured for this server.</p>";
  if (GOLDEN && GOLDEN.tool && TOOLS[GOLDEN.tool]) {
    const gTool = TOOLS[GOLDEN.tool];
    try {
      if (gTool.paidRequired) {
        // Paid-tier golden tool (chassis v1.2.8): the sample runs
        // inside the worker, so running the tool here would
        // publish the paid output on a public page, bypassing the
        // dispatch gate. Render the free layer instead: the taste
        // the tool's paidTaste hook returns to anonymous and
        // free-key callers, labeled with the tool's paid price. A
        // paid-tier tool with no taste hook renders the label
        // only; the tool itself never runs for this page.
        const priceBit = gTool.paidPrice && gTool.paidPrice.label
          ? ` (${escHtml(gTool.paidPrice.label)})` : "";
        let tasteHtml = "";
        if (typeof gTool.paidTaste === "function") {
          const taste = await gTool.paidTaste(
            GOLDEN.args || {}, data,
            { env, auth: null, authStatus: "trust_page_sample" });
          if (taste) {
            tasteHtml =
              `<p>The free taste for that call, run live when this ` +
              `page was generated:</p>\n<pre>` +
              `${escHtml(JSON.stringify(taste, null, 2).slice(0, 4000))}</pre>\n`;
          }
        }
        goldenHtml =
          `<p>The sample call for this server is <code>${escHtml(GOLDEN.tool)}</code> ` +
          `with <code>${escHtml(JSON.stringify(GOLDEN.args || {}))}</code>. ` +
          `<code>${escHtml(GOLDEN.tool)}</code> is a paid-tier tool${priceBit} ` +
          `on a paid-tier fleet key, so this page does not publish ` +
          `the full result.</p>\n${tasteHtml}` +
          `<p>${escHtml(SOURCE_LINE)}</p>`;
      } else {
        const result = await gTool.run(
          GOLDEN.args || {}, data,
          { env, auth: null, authStatus: "trust_page_sample" });
        const blocks = (result && result.content) || [];
        const main = blocks[0] && blocks[0].text ? blocks[0].text : "";
        const src = blocks[1] && blocks[1].text ? blocks[1].text : SOURCE_LINE;
        goldenHtml =
          `<p>Tool <code>${escHtml(GOLDEN.tool)}</code> called with ` +
          `<code>${escHtml(JSON.stringify(GOLDEN.args || {}))}</code> when ` +
          `this page was generated:</p>\n<pre>${escHtml(main.slice(0, 4000))}</pre>\n` +
          `<p>${escHtml(src)}</p>`;
      }
    } catch (e) {
      goldenHtml =
        `<p>The sample call (${escHtml(GOLDEN.tool)}) failed when this ` +
        `page was generated: ${escHtml(e.message)}</p>`;
    }
  }

  const resourcesHtml = RESOURCES_ENABLED
    ? `<h2>Resources</h2>
<p>This server serves MCP resources (chassis v1.3.0 extension): read-only data at stable URIs that a client can attach once and subscribe to. Send <code>resources/subscribe</code> for a URI and keep the GET stream on <code>/mcp</code> open (Accept: text/event-stream); the server sends <code>notifications/resources/updated</code> when that URI's data changes.</p>
<ul>
${resourceDocList().map((r) => `<li><code>${escHtml(r.uri)}</code>: ${escHtml(r.name)}. ${escHtml(r.description)}</li>`).join("\n")}
</ul>
`
    : "";

  const receiptsHtml = RECEIPTS_ENABLED
    ? `<p>Receipts are enabled on this server: every tool result carries a ` +
      `<code>receipt_id</code> and <code>receipt_hash</code> in its metadata. ` +
      `Signing keys: <a href="/.well-known/receipt-keys.json">/.well-known/receipt-keys.json</a>. ` +
      `Verify a receipt you hold: POST to <code>/receipts/verify</code>. ` +
      `Look up one of your own receipts: GET <code>/receipts/{receipt_id}</code> ` +
      `with your fleet key.</p>`
    : `<p>Receipts are not enabled on this server.</p>`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escHtml(SEO_TITLE || (SERVER_INFO.title + ": trust page"))}</title>
<meta name="description" content="${escHtml(SEO_DESCRIPTION || CARD_DESCRIPTION)}">
<meta name="robots" content="index, follow">
<link rel="canonical" href="https://recall-watch-mcp.jzeichner.workers.dev/trust">
<script type="application/ld+json">${trustJsonLd()}</script>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 52rem; padding: 0 1rem; line-height: 1.5; }
pre { background: #f4f4f4; padding: 1rem; overflow-x: auto; font-size: 0.85em; }
code { font-size: 0.95em; }
</style>
</head>
<body>
<h1>${escHtml(SERVER_INFO.title)}</h1>
<p>Trust page. Everything on this page is read from the live server or run live when the page is generated. Page generated at ${escHtml(new Date().toISOString())}.</p>

<h2>Server</h2>
<ul>
<li>Registry name: <code>${escHtml(REGISTRY_NAME)}</code></li>
<li>Server version: ${escHtml(SERVER_INFO.version)}. Fleet chassis: v${escHtml(CHASSIS_VERSION)}.</li>
<li>MCP endpoint: <code>${escHtml(MCP_ENDPOINT)}</code></li>
<li>Health: <a href="/health">/health</a> (this page rendering means the server is up).</li>
<li>Server card: <a href="/server-card">/server-card</a>. Agent summary: <a href="/llms.txt">/llms.txt</a>.</li>
</ul>

<h2>Data</h2>
<p>${escHtml(SOURCE_LINE)}</p>
<pre>${escHtml(JSON.stringify(block, null, 2))}</pre>

<h2>Tools and worked examples</h2>
<ul>
${toolRows}
</ul>

<h2>Live sample result</h2>
${goldenHtml}

${resourcesHtml}<h2>Privacy</h2>
<p><a href="/privacy">/privacy</a></p>

<h2>Receipts</h2>
${receiptsHtml}

<h2>Access</h2>
<p>Anonymous callers get ${ANON_DAILY_CAP} tool calls per day. A free API key raises the limit to ${KEYED_DAILY_CAP} per day. ${escHtml(FLEET_KEY_SENTENCE)}${paidTierSentence() ? " " + escHtml(paidTierSentence()) : ""} Sign up at <a href="${escHtml(KEY_SIGNUP_URL)}">${escHtml(KEY_SIGNUP_URL)}</a> and send the key as an Authorization: Bearer header.</p>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=120",
    },
  });
}

// ---------------------------------------------------------------------------
// HTTP entry
// ---------------------------------------------------------------------------

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-Id",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function withCors(res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function jsonWithType(payload, contentType, extraHeaders) {
  return new Response(JSON.stringify(payload, null, 2), {
    headers: { "Content-Type": contentType, ...(extraHeaders || {}) },
  });
}

async function indexPayload(env) {
  const payload = {
    name: `${SERVER_INFO.title} — MCP Server`,
    chassis_version: CHASSIS_VERSION,
    description: CARD_DESCRIPTION,
    mcp_endpoint: MCP_ENDPOINT,
    protocol: `MCP over Streamable HTTP (JSON-RPC 2.0), protocols ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}`,
    tools: Object.keys(TOOLS),
    tier: `free: ${ANON_DAILY_CAP} anonymous tool calls/day, ${KEYED_DAILY_CAP}/day with a free API key${paidTierSentence() ? `; ${paidTierSentence()}` : ""}`,
    server_card: `https://${"recall-watch-mcp.jzeichner.workers.dev"}/server-card`,
    ai_catalog: `https://${"recall-watch-mcp.jzeichner.workers.dev"}/.well-known/ai-catalog.json`,
    llms_txt: `https://${"recall-watch-mcp.jzeichner.workers.dev"}/llms.txt`,
    trust_page: `https://${"recall-watch-mcp.jzeichner.workers.dev"}/trust`,
    receipts: RECEIPTS_ENABLED ? "enabled on this server" : "not enabled on this server",
    human_page: HUMAN_URL,
    data: await dataBlockSafe(env),
  };
  if (RESOURCES_ENABLED) {
    payload.resources = {
      subscribable: true,
      list: resourceDocList().map((r) => r.uri),
      how: "resources/list and resources/read over this MCP endpoint; resources/subscribe plus the GET text/event-stream on /mcp delivers notifications/resources/updated when a subscribed URI changes.",
    };
  }
  return payload;
}

export default {
  async fetch(request, env, cfCtx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method === "GET" && path === "/admin/tool-stats") {
      // Fleet admin gate: X-Admin-Secret must match the ADMIN_SECRET
      // worker secret. Fails closed when unset.
      const secret = request.headers.get("X-Admin-Secret") || "";
      if (!env.ADMIN_SECRET || secret !== env.ADMIN_SECRET || !env.TOOL_STATS) {
        return withCors(Response.json({ error: "forbidden" }, { status: 403 }));
      }
      const stub = env.TOOL_STATS.get(env.TOOL_STATS.idFromName("global"));
      const res = await stub.fetch("https://tool-stats/read");
      const body = await res.json().catch(() => ({}));
      return withCors(Response.json({
        server: SERVER_INFO.name, version: SERVER_INFO.version,
        chassis: CHASSIS_VERSION, ...body,
      }));
    }
    if (request.method === "POST" && path === "/admin/resource-changed") {
      // Resources extension (v1.3.0): the external change
      // detector (the daily recorder) reports the URIs its diff
      // found new data under; each named URI's change epoch bumps,
      // which advances its effective version and makes open
      // streams fire notifications/resources/updated. Admin-gated
      // exactly like /admin/tool-stats; 404 on servers that do
      // not serve resources.
      if (!RESOURCES_ENABLED) {
        return withCors(Response.json({ error: "not found" }, { status: 404 }));
      }
      const secret = request.headers.get("X-Admin-Secret") || "";
      if (!env.ADMIN_SECRET || secret !== env.ADMIN_SECRET || !env.TOOL_STATS) {
        return withCors(Response.json({ error: "forbidden" }, { status: 403 }));
      }
      let rbody;
      try { rbody = await request.json(); } catch {
        return withCors(Response.json({ error: "invalid json" }, { status: 400 }));
      }
      const uris = rbody && Array.isArray(rbody.uris)
        ? rbody.uris.filter((u) => typeof u === "string").slice(0, 200) : [];
      if (!uris.length) {
        return withCors(Response.json({ error: "uris required" }, { status: 400 }));
      }
      const epochs = await resourceEpochs(env || {});
      for (const uri of uris) epochs[uri] = (epochs[uri] || 0) + 1;
      await storePut(env || {}, "resourceEpochs", "epochs", epochs);
      const bumped = {};
      for (const uri of uris) bumped[uri] = epochs[uri];
      return withCors(Response.json({ ok: true, bumped }));
    }
    if (request.method === "POST" && path === "/admin/resource-content") {
      // Resources extension (v1.3.1): an external publisher (the
      // daily recorder) stores a resource's current document and
      // bumps its change epoch in one call, so subscribers see
      // notifications/resources/updated on their open streams and
      // later reads serve the new document from the store. The
      // tools module's resourceRead decides how a stored document
      // is served (and what the fallback is before the first
      // publish). Admin-gated exactly like /admin/resource-changed;
      // 404 on servers that do not serve resources.
      if (!RESOURCES_ENABLED) {
        return withCors(Response.json({ error: "not found" }, { status: 404 }));
      }
      const secret = request.headers.get("X-Admin-Secret") || "";
      if (!env.ADMIN_SECRET || secret !== env.ADMIN_SECRET || !env.TOOL_STATS) {
        return withCors(Response.json({ error: "forbidden" }, { status: 403 }));
      }
      let rbody;
      try { rbody = await request.json(); } catch {
        return withCors(Response.json({ error: "invalid json" }, { status: 400 }));
      }
      const uri = rbody && typeof rbody.uri === "string" ? rbody.uri : "";
      if (!uri || !rbody || rbody.content === undefined || rbody.content === null) {
        return withCors(Response.json({ error: "uri and content required" }, { status: 400 }));
      }
      await storePut(env || {}, "resourceContent", uri, rbody.content);
      const epochs = await resourceEpochs(env || {});
      epochs[uri] = (epochs[uri] || 0) + 1;
      await storePut(env || {}, "resourceEpochs", "epochs", epochs);
      return withCors(Response.json({ ok: true, uri, epoch: epochs[uri] }));
    }
    if (request.method === "GET" && path === "/health") {
      return withCors(Response.json({ ok: true, server: SERVER_INFO.name, version: SERVER_INFO.version, chassis: CHASSIS_VERSION, receipts: !RECEIPTS_ENABLED ? "disabled" : receiptsDegraded ? "degraded" : (env && env.RECEIPT_SIGNING_KEY ? "live" : "absent") }));
    }
    if (request.method === "GET" && (path === "/server-card" || path === "/mcp/server-card")) {
      return withCors(jsonWithType(serverCard(), "application/mcp-server-card+json", {
        "Cache-Control": "public, max-age=3600",
      }));
    }
    if (request.method === "GET" && path === "/.well-known/ai-catalog.json") {
      return withCors(jsonWithType(aiCatalog(), "application/ai-catalog+json", {
        "Cache-Control": "public, max-age=300",
      }));
    }
    if (request.method === "GET" && path === "/.well-known/glama.json") {
      return withCors(jsonWithType(glamaJson(), "application/json", {
        "Cache-Control": "public, max-age=300",
      }));
    }
    if (request.method === "GET" && (path === "/.well-known/skills/index.json" || path === "/.well-known/agent-skills/index.json")) {
      if (!SKILLS.length) return withCors(Response.json({ error: "no skills published" }, { status: 404 }));
      return withCors(Response.json(await skillsWellKnownIndex(url.origin), {
        headers: { "Cache-Control": "public, max-age=300" },
      }));
    }
    const skillMdMatch = /^\/.well-known\/(?:skills|agent-skills)\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(path);
    if (request.method === "GET" && skillMdMatch) {
      const sk = SKILLS.find((x) => x.name === skillMdMatch[1]);
      if (!sk) return withCors(Response.json({ error: "unknown skill" }, { status: 404 }));
      return withCors(new Response(sk.content, {
        headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && (path === "/privacy" || path === "/privacy/")) {
      if (!PRIVACY) return withCors(new Response("privacy page not published for this server", { status: 404 }));
      return withCors(new Response(PRIVACY, {
        headers: { "Content-Type": "text/markdown; charset=utf-8" },
      }));
    }
    if (request.method === "GET" && path === "/robots.txt") {
      return withCors(new Response(robotsTxt(), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && path === "/sitemap.xml") {
      return withCors(new Response(sitemapXml(), {
        headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && path === "/.well-known/mcp/server-card.json") {
      if (WELLKNOWN_CARD) {
        return withCors(jsonWithType(WELLKNOWN_CARD, "application/json", {
          "Cache-Control": "public, max-age=3600",
        }));
      }
      return withCors(jsonWithType(serverCard(), "application/mcp-server-card+json", {
        "Cache-Control": "public, max-age=3600",
      }));
    }
    if (request.method === "GET" && path === "/llms.txt") {
      return withCors(new Response(llmsTxt(), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && path === "/mcp" && RESOURCES_ENABLED &&
        (request.headers.get("Accept") || "").includes("text/event-stream")) {
      // Streamable HTTP server-to-client stream (v1.3.0
      // resources extension): carries resources/updated
      // notifications for this caller's subscriptions.
      return withCors(await resourceStream(request, env || {}, cfCtx));
    }
    if (request.method === "GET" && (path === "/" || path === "/mcp")) {
      return withCors(Response.json(await indexPayload(env || {}), {
        headers: { "Cache-Control": "public, max-age=300" },
      }));
    }
    if (request.method === "GET" && path === "/trust") {
      return withCors(await trustPage(env || {}));
    }
    if (request.method === "GET" && path === "/.well-known/receipt-keys.json") {
      const km = RECEIPTS_ENABLED ? await receiptKeyMaterial(env || {}) : null;
      if (!km) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      return withCors(jsonWithType({
        keys: [{
          kid: km.kid, alg: "Ed25519", public_key: km.publicX,
          valid_from: km.validFrom,
        }],
      }, "application/json", { "Cache-Control": "public, max-age=300" }));
    }
    const receiptIdMatch = /^\/receipts\/([0-9a-fA-F-]{36})$/.exec(path);
    if (request.method === "GET" && receiptIdMatch) {
      if (!receiptsLive(env || {})) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      const rec = await receiptGetStored(env, receiptIdMatch[1]);
      if (!rec) {
        return withCors(Response.json({ error: "receipt not found" }, { status: 404 }));
      }
      // A receipt is evidence about its requester: readable by the
      // fleet key that made the call (hash match) or the operator.
      const adminOk = !!(env.ADMIN_SECRET &&
        (request.headers.get("X-Admin-Secret") || "") === env.ADMIN_SECRET);
      let keyOk = false;
      const rawKey = extractBearerKey(request);
      if (rawKey && rawKey.startsWith(KEY_PREFIX)) {
        keyOk = (await hashKey(rawKey)) === rec.requester_key_id;
      }
      if (!adminOk && !keyOk) {
        return withCors(Response.json({
          error: "forbidden: present the fleet key that made this call, or the admin secret",
        }, { status: 403 }));
      }
      return withCors(Response.json(rec));
    }
    if (request.method === "POST" && path === "/receipts/verify") {
      if (!receiptsLive(env || {})) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      let vbody;
      try { vbody = await request.json(); } catch {
        return withCors(Response.json({ error: "invalid json" }, { status: 400 }));
      }
      const vout = await receiptVerify(env || {}, vbody && vbody.receipt);
      if (!vout) {
        return withCors(Response.json({ error: "receipts not enabled on this server" }, { status: 404 }));
      }
      return withCors(Response.json(vout));
    }
    if (request.method === "POST" && (path === "/" || path === "/mcp")) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if (rateLimited(ip)) {
        return withCors(Response.json(rpcError(null, -32002, "rate limit exceeded (free tier)"), { status: 429 }));
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return withCors(Response.json(rpcError(null, -32700, "parse error"), { status: 400 }));
      }
      const ctx = {
        request,
        env: env || {},
        authCache: new Map(),
        waitUntil: cfCtx && typeof cfCtx.waitUntil === "function"
          ? cfCtx.waitUntil.bind(cfCtx) : null,
      };
      const messages = Array.isArray(body) ? body : [body];
      const responses = [];
      for (const msg of messages) {
        const out = await handleRpc(msg, env || {}, ctx);
        if (out) responses.push(out);
      }
      if (!responses.length) return withCors(new Response(null, { status: 202 }));
      return withCors(Response.json(Array.isArray(body) ? responses : responses[0]));
    }
    return withCors(Response.json({ error: "not found" }, { status: 404 }));
  },
};
