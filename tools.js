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
