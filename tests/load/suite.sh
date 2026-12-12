#!/usr/bin/env bash
# Runs the load profiles one after another on the organization's server, beside production but never against it:
# each profile starts its own Gateway on a loopback port with throwaway data (tests/load/run.ts).
#
#   tests/load/suite.sh <results-dir> [profile ...]
#
# Defaults mirror production (STEP_MAX_RUNNING=50, 30 s queue for 64, 30 min idle, systemd sandbox 1G/200%/256).
# Production health is watched on 127.0.0.1:8787/healthz; two slow or failed checks stop the profile running.
# `touch /tmp/step-load-test.stop` stops the current profile; `touch /tmp/step-load-suite.stop` also skips the rest.
set -u
out="${1:?results dir}"
shift
profiles=("$@")
if [ ${#profiles[@]} -eq 0 ]; then
  profiles=(baseline light normal office peak stress spike resilience long-stream soak)
fi
mkdir -p "$out"
common=(--sandbox systemd --max-running "${MAX_RUNNING:-50}" --queue-seconds 30 --max-queued 64 --idle-minutes 30
  --min-free-gb 8 --abort-error-rate 0.3 --watch-url "${WATCH_URL:-http://127.0.0.1:8787/healthz}")
for profile in "${profiles[@]}"; do
  if [ -e /tmp/step-load-suite.stop ]; then
    echo "suite stopped before $profile"
    break
  fi
  rm -f /tmp/step-load-test.stop
  echo "=== $profile $(date -u +%FT%TZ)"
  if [ "$profile" = resilience ]; then
    # 10 people for 10 minutes while the AI answers 429/503, cuts streams, stalls, and runtimes crash.
    nice -n 5 npm run load --silent -- "${common[@]}" --abort-error-rate 0.9 --phases 10:600 \
      --faults 429:0.05,5xx:0.05,cut:0.05,slow:0.05:30 --crash-every 60 --out "$out/$profile" 2>&1 |
      grep -v ExperimentalWarning | grep -v trace-warnings | tee "$out/$profile.log"
  else
    nice -n 5 npm run load --silent -- "${common[@]}" --profile "$profile" --out "$out/$profile" 2>&1 |
      grep -v ExperimentalWarning | grep -v trace-warnings | tee "$out/$profile.log"
  fi
  # Let the machine settle between profiles.
  sleep 60
done
echo "=== suite finished $(date -u +%FT%TZ)"
