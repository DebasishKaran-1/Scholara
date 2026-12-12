#!/usr/bin/env python3
"""Summarise `wrangler tail --format json` output (a stream of pretty-printed objects) per route:
count, cpuTime p50/p95/max in ms, outcomes, statuses. Prints no headers, IPs or bodies."""
import json, re, sys, collections
text = open(sys.argv[1]).read()
dec = json.JSONDecoder(); i = 0; evs = []
while True:
    m = re.compile(r"\S").search(text, i)
    if not m: break
    try: o, i = dec.raw_decode(text, m.start())
    except Exception: break
    evs.append(o)
by = collections.defaultdict(list)
for o in evs:
    r = (o.get("event") or {}).get("request") or {}
    if not r: continue
    path = re.sub(r"^https?://[^/]+", "", r.get("url", "")).split("?")[0]
    path = re.sub(r"/api/files/[^/]+", "/api/files/:id", path)
    if path.startswith(("/_next", "/pdfjs", "/ort")): path = "(static)"
    st = (o.get("event") or {}).get("response", {}).get("status")
    by[(r.get("method"), path)].append((o.get("cpuTime"), o.get("wallTime"), o.get("outcome"), st))
def pct(v, p): v = sorted(v); return v[min(len(v) - 1, int(round((len(v) - 1) * p)))]
print(f"{'route':42s} {'n':>4s} {'cpu p50':>8s} {'p95':>6s} {'max':>6s} {'wall max':>8s}  outcomes / non-2xx")
for (m, p), rows in sorted(by.items(), key=lambda kv: -max((r[0] or 0) for r in kv[1])):
    cpu = [r[0] for r in rows if r[0] is not None]
    wall = [r[1] for r in rows if r[1] is not None]
    oc = collections.Counter(r[2] for r in rows); sc = collections.Counter(r[3] for r in rows if r[3] and r[3] >= 300)
    print(f"{(m or '')+' '+p:42.42s} {len(rows):4d} {pct(cpu,.5):8d} {pct(cpu,.95):6d} {max(cpu):6d} {max(wall) if wall else 0:8d}  {dict(oc)} {dict(sc) if sc else ''}")
bad = [o for o in evs if o.get("outcome") not in ("ok", None)]
print(f"\nevents={len(evs)}  non-ok outcomes={len(bad)}  exceeded-cpu={sum(1 for o in bad if 'cpu' in str(o.get('outcome')).lower())}")
print("outcome values:", dict(collections.Counter(o.get('outcome') for o in evs)))
over = [o['cpuTime'] for o in evs if (o.get('cpuTime') or 0) > 10]
print(f"requests with cpuTime > 10 ms: {len(over)} of {len(evs)}")
