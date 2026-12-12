#!/usr/bin/env bash
# Enter or check the two secrets used by the Workers Free test, without ever
# printing them.
#
#   scripts/local-secrets.sh set     hidden prompts; writes ignored files (mode 600)
#   scripts/local-secrets.sh check   prints only SET / MISSING and shape checks
#
# Files (both are matched by .gitignore's `.env*` rule):
#   .env.local        GROQ_API_KEY       (read by `next dev` for real AI locally)
#   .env.neon-owner   NEON_OWNER_URL     (NOT auto-loaded by Next.js or the app;
#                                         read only by the Step B migration command)
#
# Values are passed to the writer through the environment, never on a command
# line, so they do not appear in shell history or the process list.
set -euo pipefail
cd "$(dirname "$0")/.."

GROQ_FILE=.env.local
OWNER_FILE=.env.neon-owner

put() { # file name  (value in $SECRET_VALUE)
  umask 077
  python3 - "$1" "$2" <<'PY'
import os, re, sys
path, name = sys.argv[1], sys.argv[2]
val = os.environ["SECRET_VALUE"]
lines = open(path).read().splitlines() if os.path.exists(path) else []
keep = [l for l in lines if not re.match(r"^\s*" + re.escape(name) + r"\s*=", l)]
keep.append(f"{name}='{val}'")
open(path, "w").write("\n".join(keep) + "\n")
PY
  chmod 600 "$1"
}

getval() { # file name -> value on stdout (internal use only, never echoed to the terminal)
  [ -f "$1" ] || return 0
  python3 - "$1" "$2" <<'PY'
import re, sys
for l in open(sys.argv[1]).read().splitlines():
    m = re.match(r"^\s*" + re.escape(sys.argv[2]) + r"\s*=\s*(.*)$", l)
    if m:
        v = m.group(1).strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
            v = v[1:-1]
        print(v, end="")
PY
}

case "${1:-}" in
  set)
    read -rs -p "Neon OWNER connection string (direct, not pooled; hidden): " OWNER; echo
    case "$OWNER" in
      postgres://*|postgresql://*) ;;
      *) echo "Not saved: that does not start with postgres:// or postgresql://" >&2; exit 1 ;;
    esac
    case "$OWNER" in *"'"*) echo "Not saved: contains a single quote" >&2; exit 1 ;; esac
    SECRET_VALUE="$OWNER" put "$OWNER_FILE" NEON_OWNER_URL
    unset OWNER
    echo "Saved NEON_OWNER_URL to $OWNER_FILE (not shown)."

    read -rs -p "Groq API key (hidden; press Enter to skip): " KEY; echo
    if [ -n "$KEY" ]; then
      case "$KEY" in *"'"*|*" "*) echo "Not saved: contains a quote or space" >&2; exit 1 ;; esac
      SECRET_VALUE="$KEY" put "$GROQ_FILE" GROQ_API_KEY
      echo "Saved GROQ_API_KEY to $GROQ_FILE (not shown)."
    fi
    unset KEY SECRET_VALUE
    ;;
  set-render)
    read -rs -p "Render API key (hidden): " RK; echo
    case "$RK" in rnd_*) ;; *) echo "Not saved: Render API keys start with rnd_" >&2; exit 1 ;; esac
    SECRET_VALUE="$RK" put .env.render RENDER_API_KEY
    unset RK SECRET_VALUE
    echo "Saved RENDER_API_KEY to .env.render (not shown)."
    ;;
  check)
    st() { [ -n "$(getval "$1" "$2")" ] && echo SET || echo MISSING; }
    echo "NEON_OWNER_URL   ($OWNER_FILE): $(st $OWNER_FILE NEON_OWNER_URL)"
    echo "GROQ_API_KEY     ($GROQ_FILE): $(st $GROQ_FILE GROQ_API_KEY)"
    o=$(getval "$OWNER_FILE" NEON_OWNER_URL)
    if [ -n "$o" ]; then
      case "$o" in postgres://*|postgresql://*) echo "  owner url scheme:       ok" ;; *) echo "  owner url scheme:       WRONG" ;; esac
      case "$o" in *-pooler*) echo "  owner url is pooled:    YES (should be the direct connection)" ;; *) echo "  owner url is pooled:    no (good)" ;; esac
      case "$o" in *sslmode=require*) echo "  owner url sslmode:      require (good)" ;; *) echo "  owner url sslmode:      not set to require" ;; esac
    fi
    g=$(getval "$GROQ_FILE" GROQ_API_KEY)
    if [ -n "$g" ]; then
      case "$g" in gsk_*) echo "  groq key prefix:        gsk_ (good)" ;; *) echo "  groq key prefix:        unexpected (Groq keys start with gsk_)" ;; esac
    fi
    echo "RENDER_API_KEY    (.env.render): $(st .env.render RENDER_API_KEY)"
    unset o g
    for f in "$OWNER_FILE" "$GROQ_FILE"; do
      [ -f "$f" ] || continue
      if git check-ignore -q "$f"; then echo "  $f: git-ignored (good)"; else echo "  $f: NOT IGNORED - do not commit"; fi
      if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then echo "  $f: TRACKED - problem"; fi
      echo "  $f: mode $(stat -f %Lp "$f")"
    done
    ;;
  *) echo "usage: $0 set|set-render|check" >&2; exit 2 ;;
esac
