#!/bin/zsh
# Runs every suite for the given browsers (default: chrome webkit). Each suite's FULL output goes to
# logs/<browser>-<suite>.log, so a failure never has to be reconstructed from a one-line summary.
# Prints a summary table; for any suite that did not finish with all checks passing it prints the log tail.
cd "$(dirname "$0")"; mkdir -p logs
browsers=("$@"); [ ${#browsers[@]} -eq 0 ] && browsers=(chrome webkit)
suites=(e2e e2e2 e2e3 e2e4 e2e5-kb-m3i e2e6-citations e2e7-responsive e2e8-panel-toggle e2e9-references e2e10-evidence e2e11-pdf e2e12-polish e2e13-search-m3i e2e14-m3i-search e2e15-m3i-responsive e2e16-m3i-regression e2e17-ai-stream e2e18-ai-chat-context e2e19-ai-grounding e2e20-ai-synthesis e2e21-ai-writing e2e22-ai-semantic e2e23-account)
bad=0
for b in $browsers; do
  for s in $suites; do
    log="logs/$b-$s.log"
    start=$(date +%s)
    BROWSER=$b timeout 900 node --experimental-strip-types --disable-warning=ExperimentalWarning $s.mjs > "$log" 2>&1; code=$?
    secs=$(( $(date +%s) - start ))
    line=$(grep -E "checks passed|\]: [0-9]+/[0-9]+ passed$" "$log" | tail -1)
    fails=$(grep -c "^FAIL" "$log")
    load=$(uptime | sed "s/.*load averages*: //" | cut -d" " -f1)
    printf "%-7s %-22s exit=%s %3ss load=%s fails=%s %s\n" "$b" "$s" "$code" "$secs" "$load" "$fails" "$line"
    if [ "$code" != "0" ] || [ "$fails" != "0" ] || [ -z "$line" ]; then bad=1; echo "  ---- tail of $log ----"; tail -40 "$log" | cut -c1-300; fi
  done
done
exit $bad
