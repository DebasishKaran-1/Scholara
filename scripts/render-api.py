#!/usr/bin/env python3
"""Creates and inspects the Scholara Render Free web service through Render's REST API, without printing secrets.
  render-api.py owners      list workspaces (id and name)
  render-api.py create      create the Free Node web service from the private GitHub repo (plan is fixed to "free")
  render-api.py status      service state and URL
  render-api.py deploys     latest deploys and their status
  render-api.py env-names   names of the configured environment variables (never values)
The API key is read from .env.render, the other secrets from .env.neon-app and .env.local. Nothing sensitive is printed."""
import json, os, re, sys, urllib.request, urllib.error
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
def load(name, var):
    m = re.search(r"^\s*" + re.escape(var) + r"\s*=\s*'?([^'\n]+)'?\s*$", open(os.path.join(ROOT, name)).read(), re.M)
    if not m: sys.exit(f"{var} missing in {name}")
    return m.group(1)
KEY = load(".env.render", "RENDER_API_KEY")
def api(method, path, body=None):
    req = urllib.request.Request("https://api.render.com/v1" + path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": "Bearer " + KEY, "Accept": "application/json", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r: return r.status, json.loads(r.read() or "null")
    except urllib.error.HTTPError as e:
        return e.code, (json.loads(e.read() or "null") if e.headers.get("content-type", "").startswith("application/json") else None)
def find():
    st, js = api("GET", "/services?name=scholara&limit=20")
    if st != 200: sys.exit(f"list failed: {st}")
    for it in js: 
        if it["service"]["name"] == "scholara": return it["service"]
cmd = sys.argv[1] if len(sys.argv) > 1 else ""
if cmd == "owners":
    st, js = api("GET", "/owners?limit=20"); print(st)
    for o in js or []: print(o["owner"]["id"], o["owner"]["name"], o["owner"]["type"])
elif cmd == "create":
    if find(): sys.exit("a service named scholara already exists; not creating another")
    st, js = api("GET", "/owners?limit=20")
    owners = [o["owner"] for o in js or []]
    if len(owners) != 1: sys.exit(f"expected exactly one workspace, found {len(owners)}; run owners")
    env = [("SCHOLARA_DATABASE_URL_APP", load(".env.neon-app", "NEON_APP_URL")), ("SCHOLARA_DATABASE_URL_AUTH", load(".env.neon-app", "NEON_AUTH_URL")),
           ("GROQ_API_KEY", load(".env.local", "GROQ_API_KEY")), ("SCHOLARA_OBJECT_STORE", "none")]
    body = {"type": "web_service", "name": "scholara", "ownerId": owners[0]["id"], "repo": "https://github.com/DebasishKaran-1/Scholara",
            "branch": "main", "autoDeploy": "no", "envVars": [{"key": k, "value": v} for k, v in env],
            "serviceDetails": {"runtime": "node", "plan": "free", "region": "singapore",
                "envSpecificDetails": {"buildCommand": "npm ci --include=dev && npm run build", "startCommand": "npx next start -H 0.0.0.0 -p $PORT"}}}
    assert body["serviceDetails"]["plan"] == "free"
    st, js = api("POST", "/services", body)
    print("status", st)
    if st >= 300: print(json.dumps({k: v for k, v in (js or {}).items() if k in ("message", "id", "error")}))
    else:
        s = js["service"]; print("service", s["id"], s["name"], "plan:", s["serviceDetails"].get("plan"), "url:", s["serviceDetails"].get("url"))
elif cmd in ("status", "deploys", "env-names"):
    s = find()
    if not s: sys.exit("no service named scholara")
    if cmd == "status": print(s["id"], "suspended:", s["suspended"], "plan:", s["serviceDetails"].get("plan"), "url:", s["serviceDetails"].get("url"), "region:", s["serviceDetails"].get("region"))
    elif cmd == "deploys":
        st, js = api("GET", f"/services/{s['id']}/deploys?limit=5")
        for d in js or []: d = d["deploy"]; print(d["id"], d["status"], d["trigger"], d["createdAt"], (d.get("commit") or {}).get("id", "")[:7])
    else:
        st, js = api("GET", f"/services/{s['id']}/env-vars?limit=50"); print(sorted(e["envVar"]["key"] for e in js or []))
else:
    sys.exit(__doc__)
