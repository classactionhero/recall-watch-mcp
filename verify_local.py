#!/usr/bin/env python3
"""Standard chassis verification. Usage:

  python3 verify.py <base_url> <calls.json> [--cap-tool <tool>] [--cap-calls 30]

calls.json: [{"name": "...", "arguments": {...}, "note": "..."}]
Runs: /health, GET index, initialize (2025-06-18), tools/list, each
sample tools/call (checks: result present, second text block starts
with "Source:", structuredContent present on non-error results),
/server-card, /.well-known/ai-catalog.json, /llms.txt,
/.well-known/glama.json, /admin/tool-stats (403 without secret, 200
with the fleet secret from ~/.config/cah-api-tiers-admin-secret).
With --cap-tool, fires --cap-calls anonymous calls at one tool and
reports whether the anonymous daily cap message appears.
Prints a compact PASS/FAIL log; exits nonzero on any hard failure.
"""
import json
import os
import sys
import urllib.request

BASE = sys.argv[1].rstrip("/")
CALLS_FILE = sys.argv[2]
args = sys.argv[3:]
CAP_TOOL = None
CAP_CALLS = 30
if "--cap-tool" in args:
    CAP_TOOL = args[args.index("--cap-tool") + 1]
if "--cap-calls" in args:
    CAP_CALLS = int(args[args.index("--cap-calls") + 1])

fails = []


def req(method, path, body=None, headers=None, raw=False):
    # Transport note (2026-12-28): the stock urllib transport sends
    # "Connection: close", and the workers.dev edge intermittently
    # truncates responses to such requests from this VM (IncompleteRead
    # and RemoteDisconnected in the stock run, fleet-wide). This local
    # copy keeps every check identical and swaps only the transport
    # to curl, which reads the same responses completely.
    import subprocess
    cmd = ["curl", "-s", "-m", "60", "-X", method, "-H", "User-Agent: mcp-seven-verify/1.0", "-w", "\n%{http_code}"]
    data = None
    if body is not None:
        data = json.dumps(body)
        cmd += ["-H", "Content-Type: application/json", "--data-binary", "@-"]
    for k, v in (headers or {}).items():
        cmd += ["-H", f"{k}: {v}"]
    cmd.append(BASE + path)
    out = subprocess.run(cmd, input=data, capture_output=True, text=True, timeout=90)
    text, _, code = out.stdout.rpartition("\n")
    s = int(code) if code.isdigit() else 0
    if raw:
        return s, text
    try:
        return s, json.loads(text)
    except Exception:
        return s, text


def check(label, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + label + (f" — {detail}" if detail else ""))
    if not ok:
        fails.append(label)


def rpc(method, params=None, rid=1):
    body = {"jsonrpc": "2.0", "id": rid, "method": method}
    if params is not None:
        body["params"] = params
    return req("POST", "/mcp", body)


s, health = req("GET", "/health")
check("health", s == 200 and health.get("ok") is True, json.dumps(health)[:120])

s, index = req("GET", "/")
check("index", s == 200 and "tools" in index, f"tools={index.get('tools')}")
print("  data block:", json.dumps(index.get("data"))[:300])

s, init = rpc("initialize", {
    "protocolVersion": "2025-06-18",
    "capabilities": {},
    "clientInfo": {"name": "chassis-verify", "version": "1.0"},
})
res = init.get("result", {}) if isinstance(init, dict) else {}
check("initialize", s == 200 and res.get("protocolVersion") == "2025-06-18",
      f"server={res.get('serverInfo')}")

s, tl = rpc("tools/list")
tools = tl.get("result", {}).get("tools", []) if isinstance(tl, dict) else []
check("tools/list", s == 200 and len(tools) > 0,
      ", ".join(t["name"] for t in tools))
for t in tools:
    d = t.get("description", "")
    if len(d) < 80:
        check(f"tool description depth: {t['name']}", False, f"only {len(d)} chars")

with open(CALLS_FILE) as f:
    calls = json.load(f)
for i, c in enumerate(calls):
    s, out = rpc("tools/call", {"name": c["name"], "arguments": c.get("arguments", {})}, rid=10 + i)
    result = out.get("result", {}) if isinstance(out, dict) else {}
    content = result.get("content", [])
    texts = [b.get("text", "") for b in content if b.get("type") == "text"]
    ok = s == 200 and bool(texts)
    src_ok = len(texts) >= 2 and texts[1].startswith("Source:")
    if result.get("isError"):
        print(f"  call {c['name']}: isError — {texts[0][:160] if texts else ''}")
    else:
        ok = ok and src_ok and "structuredContent" in result
    check(f"tools/call {c['name']} ({c.get('note', '')})", ok,
          (texts[0][:200] if texts else "no text"))

for path, label in [("/server-card", "server-card"),
                    ("/.well-known/ai-catalog.json", "ai-catalog"),
                    ("/.well-known/glama.json", "glama")]:
    s, _ = req("GET", path)
    check(label, s == 200, f"HTTP {s}")
s, txt = req("GET", "/llms.txt", raw=True)
check("llms.txt", s == 200 and "MCP endpoint" in txt, f"HTTP {s}")

s, _ = req("GET", "/admin/tool-stats")
check("tool-stats forbidden without secret", s == 403, f"HTTP {s}")
secret = open(os.path.expanduser("~/.config/cah-api-tiers-admin-secret")).read().strip()
s, stats = req("GET", "/admin/tool-stats", headers={"X-Admin-Secret": secret})
check("tool-stats with secret", s == 200, json.dumps(stats)[:240])

if CAP_TOOL:
    cap_seen = False
    for i in range(CAP_CALLS):
        s, out = rpc("tools/call", {"name": CAP_TOOL, "arguments": {}}, rid=100 + i)
        result = out.get("result", {}) if isinstance(out, dict) else {}
        texts = [b.get("text", "") for b in result.get("content", []) if b.get("type") == "text"]
        if texts and "Daily limit reached for anonymous" in texts[0]:
            cap_seen = True
            print(f"  cap fired at anonymous call #{i + 1}")
            break
    print(("PASS " if cap_seen else "NOTE ") +
          f"anonymous cap probe ({CAP_CALLS} calls, per-isolate buckets make this best-effort)")

print("\nRESULT:", "ALL PASS" if not fails else f"{len(fails)} FAILURES: {fails}")
sys.exit(1 if fails else 0)
