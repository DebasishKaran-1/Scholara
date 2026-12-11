#!/bin/zsh
# Builds a Cloudflare Workers (OpenNext) copy of Scholara in .local/workers-preview WITHOUT touching this project's build.
# The copy gets the three changes the spike found necessary (per-request database connections, Cache Components off, the
# oversized WASM asset removed) and the free-host settings (client-side password stretch, no cloud PDF storage).
#   scripts/workers-preview.sh build     build the copy
#   scripts/workers-preview.sh dev       run it locally in workerd (http://127.0.0.1:8787); needs the dev database (npm run db:start)
# Nothing is deployed. See docs/workers-free-verify.md for the real-Free-plan check.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/.local/workers-preview"
case "$1" in
  build)
    mkdir -p "$OUT"
    rsync -a --delete --exclude node_modules --exclude .next --exclude .open-next --exclude .local --exclude .git --exclude qa --exclude test-results --exclude .dev.vars --exclude '.env*' --exclude wrangler.log "$ROOT/" "$OUT/"
    cd "$OUT"
    # never carry local settings or secrets into the copy that gets deployed
    ls -A | grep -E "^\.env|^\.dev\.vars" && { echo "refusing: env files present in the copy"; exit 1; } || true
    npm install --no-audit --no-fund >/dev/null
    npm install -D @opennextjs/cloudflare wrangler --no-audit --no-fund >/dev/null
    cat > wrangler.jsonc <<'JSON'
{ "$schema": "node_modules/wrangler/config-schema.json", "name": "scholara", "main": ".open-next/worker.js", "compatibility_date": "2026-06-01", "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"], "vars": { "SCHOLARA_AUTH_MODE": "client", "SCHOLARA_OBJECT_STORE": "none" }, "assets": { "binding": "ASSETS", "directory": ".open-next/assets" } }
JSON
    printf 'import { defineCloudflareConfig } from "@opennextjs/cloudflare";\n\nexport default defineCloudflareConfig();\n' > open-next.config.ts
    sed -i '' 's/cacheComponents: true,/cacheComponents: false,/; /partialPrefetching/d' next.config.ts
    python3 - <<'PY'
import re
p='lib/server/db/scope.ts'; s=open(p).read()
for name in ('appPool','authPool'):
    s=re.sub(r"return \(%s \?\?= new Pool\(\{[^}]*\}\)\);"%name,"return new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 1 }); // Workers: no connection sharing between requests",s)
open(p,'w').write(s)
PY
    env -u GROQ_API_KEY npx opennextjs-cloudflare build
    # the on-device embedding runtime exceeds Workers' 25 MiB per-asset limit; semantic search is unavailable on this host until it is hosted elsewhere
    find .open-next/assets -name "ort-wasm-simd-threaded.asyncify*.wasm" -delete
    echo "built: $OUT" ;;
  dev)
    cd "$OUT"
    U="$("$ROOT/scripts/dev-postgres.sh" url)"
    APP="$(echo "$U" | sed 's#//[^@]*@#//scholara_app@#')"; AUTH="$(echo "$U" | sed 's#//[^@]*@#//scholara_auth@#')"
    printf "SCHOLARA_DATABASE_URL_APP=%s\nSCHOLARA_DATABASE_URL_AUTH=%s\nAI_PROVIDER=mock\nAI_LIMIT_RPM=1000\nAI_LIMIT_TPM=1000000\nAI_LIMIT_RPD=100000\nAI_LIMIT_TPD=10000000\n" "$APP" "$AUTH" > .dev.vars
    exec npx wrangler dev --port 8787 --ip 127.0.0.1 ;;
  *) echo "usage: $0 build|dev"; exit 2 ;;
esac
