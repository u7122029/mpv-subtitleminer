#!/usr/bin/env bash
# Waits for the other jobs in this workflow run, giving up on macOS jobs that are still
# waiting for a runner. GitHub's macOS runners (Apple Silicon especially) can stay
# unavailable for a long time, and GitHub has no setting to time out a queued job.
#
# Environment:
#   GH_TOKEN            token with actions:read (actions:write with CANCEL=true)
#   SELF_JOB            this job's name, so it doesn't wait for itself
#   WATCH_JOBS          regex (grep -E) of job names to wait for (default: all)
#   MAC_QUEUE_TIMEOUT   seconds a macOS job may wait for a runner (default: 15)
#   CANCEL              "true": cancel the run if a macOS job was given up on, so it
#                       doesn't sit in the queue (this cancels the whole run, so only do
#                       it once everything else has finished)
#
# A job counts as macOS if its name contains "macos". Run on Linux (needs GNU date).
set -euo pipefail

SELF_JOB=${SELF_JOB:?SELF_JOB is required}
WATCH_JOBS=${WATCH_JOBS:-.}
TIMEOUT=${MAC_QUEUE_TIMEOUT:-15}
CANCEL=${CANCEL:-false}
API="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT/jobs"

while :; do
  jobs=$(gh api --paginate "$API" --jq '.jobs[] | [.name, .status, .created_at] | @tsv')
  now=$(date +%s)
  waiting=0
  abandoned=()

  while IFS=$'\t' read -r name status created; do
    [ -n "$name" ] && [ "$name" != "$SELF_JOB" ] || continue
    grep -Eq -- "$WATCH_JOBS" <<<"$name" || continue
    case $status in
      completed) ;;
      in_progress) waiting=1 ;;
      *) # queued / waiting / pending: no runner yet
        if grep -qi macos <<<"$name" && [ $((now - $(date -d "$created" +%s))) -ge "$TIMEOUT" ]; then
          abandoned+=("$name")
        else
          waiting=1
        fi ;;
    esac
  done <<<"$jobs"

  [ "$waiting" = 1 ] || break
  sleep 5
done

for name in "${abandoned[@]}"; do
  echo "::warning::No macOS runner picked up \"$name\" within ${TIMEOUT}s; carrying on without it."
done

if [ "$CANCEL" = true ] && [ "${#abandoned[@]}" -gt 0 ]; then
  echo "Cancelling the run so the macOS jobs don't stay queued."
  gh run cancel "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY"
fi
