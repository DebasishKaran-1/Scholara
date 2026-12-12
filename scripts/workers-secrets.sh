#!/usr/bin/env bash
# Sends the three Worker secrets to Cloudflare from the git-ignored local files, without printing them.
#   SCHOLARA_DATABASE_URL_APP   <- NEON_APP_URL   (.env.neon-app)
#   SCHOLARA_DATABASE_URL_AUTH  <- NEON_AUTH_URL  (.env.neon-app)
#   GROQ_API_KEY                <- GROQ_API_KEY   (.env.local)
# Run after `scripts/workers-preview.sh build` and a first `wrangler deploy`. Changes only the Worker named in
# .local/workers-preview/wrangler.jsonc on the account you are logged in to.
set -euo pipefail
cd "$(dirname "$0")/.."
send() { # secret-name file var
  python3 - "$2" "$3" <<'PY' | (cd .local/workers-preview && npx wrangler secret put "$1" >/dev/null 2>.wrangler-secret.err) \
    && echo "set $1" || { echo "FAILED $1 (details in .local/workers-preview/.wrangler-secret.err; it holds no secret)"; exit 1; }
import re, sys
text = open(sys.argv[1]).read()
m = re.search(r"^\s*" + re.escape(sys.argv[2]) + r"\s*=\s*'?([^'\n]+)'?\s*$", text, re.M)
sys.stdout.write(m.group(1))
PY
}
send SCHOLARA_DATABASE_URL_APP  .env.neon-app NEON_APP_URL
send SCHOLARA_DATABASE_URL_AUTH .env.neon-app NEON_AUTH_URL
send GROQ_API_KEY               .env.local    GROQ_API_KEY
