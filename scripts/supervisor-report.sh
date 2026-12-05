#!/usr/bin/env bash
# Read-only supervisor sweep: everything that silently rots between sessions,
# in one report. Lines starting with "ACTION" need a human or a session;
# everything else is status. Never mutates anything — safe from anywhere.
#
#   scripts/supervisor-report.sh [--no-local]
#
# Covers: is main green, are the ios and nightly evals CI jobs running
# close to their timeout caps, is the shared local stack current, do production's
# auth redirects still reach the public app, does production's database have
# every table, column and function main's code expects, how close open
# sign-up is to its daily mail cap, is the primary checkout
# still on main and clean, what git-tidy would clean, which worktrees look
# abandoned, and where every open PR sits in the merge loop
# (scripts/merge-babysit.sh runs that loop).
#
# --no-local (or APEX_SUPERVISOR_NO_LOCAL=1) drops the sections that describe
# THIS MACHINE and nothing else: the shared local Supabase stack, the primary
# checkout, the git-tidy dry run, worktree age, and session claims. A CI runner
# is a fresh clone with no worktrees, no claims file and no stack, so those
# sections there would report either "skipped" or — worse — a confident
# all-clear about a machine the run cannot see. Everything about PRODUCTION
# and the REPOSITORY still runs. .github/workflows/supervisor.yml is the
# caller, and README "Operations" says which half is covered where.
#
# Exit status is always 0: this is a report. A caller that wants a gate greps
# for ACTION, which is what the workflow does.
set -uo pipefail

# Resolved before the cd below, because after it a relative $0 names the
# PRIMARY checkout's copy of this file — --help would print that one's text.
self="$(cd "$(dirname "$0")" && pwd -P)/$(basename "$0")"

# Anchor on the checkout this script lives in (so it runs from anywhere),
# then hop to the primary checkout, which owns .claude/worktrees/.
cd "$(cd "$(dirname "$0")/.." && pwd -P)" || exit 1
cd "$(git rev-parse --git-common-dir)/.." || exit 1

GH="${GH:-$(command -v "$HOME/bin/gh" || command -v gh || true)}"

local_sections=1
[ "${APEX_SUPERVISOR_NO_LOCAL:-}" = 1 ] && local_sections=0
for arg in "$@"; do
  case "$arg" in
    --no-local) local_sections=0 ;;
    -h|--help) sed -n '2,/^set -/{/^set -/d;p;}' "$self" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "usage: scripts/supervisor-report.sh [--no-local]" >&2; exit 64 ;;
  esac
done

# Epoch seconds for a UTC timestamp of the form 2026-09-10T11:18:01Z — what
# git-new.sh writes to claims.tsv and what gh returns — or nothing, with a
# non-zero exit, when neither date(1) can parse it. GNU date reads the Z as
# UTC; BSD date (macOS) has no -d, and its -f matches the Z as a literal and
# parses the rest in local time, so the zone is pinned or the result is off
# by the local offset.
epoch_utc() {
  [ -n "${1:-}" ] || return 1
  date -d "$1" +%s 2>/dev/null \
    || TZ=UTC date -j -f %Y-%m-%dT%H:%M:%SZ "$1" +%s 2>/dev/null
}

echo "── main"
if [ -n "$GH" ]; then
  # Newest first. A run that has not finished (queued, in_progress, waiting)
  # has no verdict yet, and gh reports its conclusion as "", not null, so a
  # sweep during a nightly read it as not green and stopped merging until the
  # nightly ended. Each unfinished run now prints as status, and the verdict
  # is the newest finished run that ran. Main's CI runs one run at a time
  # (ci.yml's concurrency), and a run waiting its turn is cancelled, before
  # any job starts, when a newer push takes its place; such a run is newer
  # than the one that ran and says nothing about main, so a cancelled run
  # with no jobs is passed over. Newest means created last, not finished
  # last: a re-run keeps its old creation time and can finish after a newer
  # run, and its verdict is about older code.
  runs=$("$GH" run list --workflow CI --branch main --limit 20 \
    --json databaseId,conclusion,status,createdAt,startedAt,updatedAt,displayTitle \
    --jq 'def verdict: "\(.databaseId) \(.conclusion // .status)  \(.updatedAt)  \(.displayTitle)";
      if .[0].status == "completed" then .[0] | verdict
      else (.[] | select(.status != "completed") | "   not finished: \(.status) since \(.startedAt)  \(.displayTitle)"),
           (.[] | select(.status == "completed") | verdict)
      end' 2>/dev/null || true)
  unfinished=$(printf '%s\n' "$runs" | grep '^   ' || true)
  [ -n "$unfinished" ] && printf '%s\n' "$unfinished"
  # Only behind an unfinished run can the newest finished run be one that was
  # cancelled while it waited; a job list that cannot be read keeps the run.
  latest=
  while IFS= read -r candidate; do
    [ -n "$candidate" ] || continue
    latest=$candidate
    [ -n "$unfinished" ] || break
    case "${candidate#* }" in
      "cancelled "*)
        jobs=$("$GH" run view "${candidate%% *}" --json jobs --jq '.jobs | length' </dev/null 2>/dev/null || true)
        [ "$jobs" = 0 ] && { latest=; continue; } ;;
    esac
    break
  done <<EOF
$(printf '%s\n' "$runs" | grep -v '^   ' || true)
EOF
  run_id=${latest%% *}
  latest=${latest#* }
  case "$latest" in
    success*) echo "   green: $latest" ;;
    "")
      if [ -n "$unfinished" ]; then echo "   no finished CI run among main's last 20"
      else echo "   no CI runs found (gh auth?)"; fi ;;
    *)
      # The nightly runs on main too, and its evals job usually goes red for
      # reasons outside main's code: the API key's credit runs out, the key is
      # revoked, rate limits outlast the retries, or the suite outruns the
      # job's cap and is cancelled. Read as a broken main, that stopped merging
      # (merge-shepherd: "stop merging entirely") until some push replaced the
      # run. So when evals is the only job that neither passed nor skipped, the
      # line says so. It does not clear main outright: evals is also the only
      # job that sends main's coach request to the real API, so a request
      # shape the API rejects shows up here and nowhere else. The line says
      # which first errors mean which. Any other job, or no job list, keeps
      # the not-green line.
      failed=$("$GH" run view "$run_id" --json jobs \
        --jq '[.jobs[] | select(.conclusion != "success" and .conclusion != "skipped" and .conclusion != "neutral") | "\(.name)=\(.conclusion)"] | join(" ")' 2>/dev/null || true)
      case "$failed" in
        evals=failure)
          echo "ACTION nightly coach evals red, no other job failed: $latest — read its first error (gh run view $run_id --log-failed): a credit balance, 401 or 429 is the ANTHROPIC_API_KEY repo secret (top up or rotate it); any other error is main's code, the coach's request shape (src/lib/coach/models.ts) or the eval runner" ;;
        evals=cancelled|evals=timed_out)
          echo "ACTION nightly coach evals red, no other job failed: $latest — the evals job was cut off at its timeout-minutes cap, or cancelled by hand; check the cap against the suite's runtime: gh run view $run_id" ;;
        *)
          echo "ACTION main's latest CI run is not green: $latest" ;;
      esac ;;
  esac
else
  echo "   gh not found — skipped"
fi

# The ios and evals jobs' timeout-minutes are each the slowest legitimate run
# plus 15, and both jobs grow on their own: ios 1–2 minutes a week as UI tests
# land, evals with every case. Once a run gets within 15 minutes of its cap,
# shorten the job rather than raise the cap (docs/ios/testing-and-ci.md,
# evals/README.md) — this is what notices. The evals cap had no watch and
# cancelled every real nightly for five weeks (2026-09-29 to 11-04) before
# anyone traced it. The script prints its own ACTION and status lines; 2 is
# "could not check", status only.
ci_headroom() {
  echo
  echo "── $1 CI headroom"
  if [ ! -f scripts/ci-headroom.mjs ]; then
    echo "   ci-headroom.mjs not in this checkout — skipped"
  elif [ -z "$GH" ]; then
    echo "   gh not found — skipped"
  else
    headroom_out=$(GH="$GH" node scripts/ci-headroom.mjs "$1" 2>&1); headroom_code=$?
    case $headroom_code in
      0|1|2) printf '%s\n' "$headroom_out" ;;
      *)
        printf '%s\n' "$headroom_out" | sed 's/^/   /'
        echo "ACTION scripts/ci-headroom.mjs $1 failed (exit $headroom_code) — the $1 job's headroom under its cap goes unwatched until it is fixed" ;;
    esac
  fi
}
ci_headroom ios
ci_headroom evals

if [ "$local_sections" = 1 ]; then
echo
echo "── shared local Supabase stack"
if scripts/preflight-local.sh >/dev/null 2>&1; then
  if scripts/db-types.sh --check >/dev/null 2>&1; then
    echo "   schema current: committed types match the local database"
  else
    echo "ACTION local stack lags main (db-types.sh --check fails) — a human should run: npm run db:reset-local && npm run db:types"
  fi
else
  echo "   stack not running — drift check skipped (npm run stack:fix to bring it up)"
fi
fi

echo
echo "── coach model catalog"
# src/lib/coach/models.ts is hand-maintained and rots silently: a retired id
# just falls back to the default, a new release simply never reaches the
# picker. Neither surfaces in CI or a test. Always exits 0 — no key or no
# network is a skipped check, not a failure.
if [ -f scripts/check-models.mjs ]; then
  node scripts/check-models.mjs 2>/dev/null || echo "   check-models.mjs failed to run — skipped"
else
  echo "   check-models.mjs not in this checkout — skipped"
fi

echo
echo "── production auth redirects"
# Dashboard-only settings, so no commit and no CI run can see them drift. They
# did: Site URL pointed at an SSO-walled Vercel alias and every invited user was
# asked to create a Vercel account. Exit 2 is "could not reach the project",
# which is an outage, not a drift — status line, never an ACTION.
# It runs origin/main's copy of the check, not the primary's: the primary is
# routinely behind main (see "primary checkout") and sometimes on another
# branch, and its copy then asserts whatever main used to. On 2026-10-01 a
# pre-D-049 copy expected the Vercel host and raised a false ACTION against a
# correctly configured project. The working copy is the fallback only when
# there is no origin/main ref; "main" is as of the last fetch.
auth_tmp=""
if git cat-file -e origin/main:scripts/auth-redirect-check.sh 2>/dev/null \
  && auth_tmp=$(mktemp "${TMPDIR:-/tmp}/apex-auth-redirect-check.XXXXXX") \
  && git show origin/main:scripts/auth-redirect-check.sh > "$auth_tmp"; then
  git diff --quiet HEAD origin/main -- scripts/auth-redirect-check.sh 2>/dev/null \
    || echo "   (this checkout's auth-redirect-check.sh differs from origin/main's — running main's)"
  auth_out=$(APEX_REPO_ROOT="$PWD" bash "$auth_tmp" 2>&1); auth_code=$?
elif [ -x scripts/auth-redirect-check.sh ]; then
  auth_out=$(scripts/auth-redirect-check.sh 2>&1); auth_code=$?
else
  echo "   auth-redirect-check.sh not on origin/main or in this checkout — skipped"
  auth_out="" auth_code=2
fi
[ -n "$auth_tmp" ] && rm -f "$auth_tmp"
case $auth_code in
  0) echo "   $(printf '%s\n' "$auth_out" | tail -1 | sed 's/^─* *//')" ;;
  2) [ -n "$auth_out" ] && echo "   Supabase unreachable — auth check skipped" ;;
  *)
    echo "$auth_out" | sed 's/^/   /'
    # The script exits 1 for either of two unrelated dashboard failures, and
    # they have different fixes, so the headline has to say which one fired.
    # It used to always say "redirects" — a sign-up failure then produced an
    # ACTION pointing at URL Configuration, which is not where the toggle is.
    # Split on the script's own section headings rather than on the wording of
    # any one ✗ line: the headings are the structure, the wording is not.
    auth_signup=$(printf '%s\n' "$auth_out" | awk '/^── .*sign-up/{s=1} s')
    auth_redirects=$(printf '%s\n' "$auth_out" | awk '/^── .*sign-up/{s=1} !s')
    auth_named=0
    if printf '%s\n' "$auth_redirects" | grep -q '✗'; then
      auth_named=1
      echo "ACTION Supabase auth redirects point off the public domain — invites and password resets land on Vercel's SSO wall; fix Authentication → URL Configuration (DEPLOY_MULTI_USER.md step 1)"
    fi
    # With sign-ups on (google-passkey-signin), check 4 probes POST
    # /auth/v1/otp and the Before User Created hook is the guard; a failed
    # probe is fixed in Auth Hooks, not in Sign In / Up. The check's own
    # "ACTION delete the probe user …" line is indented above with the rest
    # of its output, which supervisor.yml's '^ACTION' never sees, so the
    # address is carried into this line.
    if printf '%s\n' "$auth_signup" | grep -q '✗ POST /auth/v1/otp'; then
      auth_named=1
      auth_probe=$(printf '%s\n' "$auth_out" | sed -n 's/^ACTION delete the probe user \([^ ]*\) .*/\1/p' | head -1)
      echo "ACTION production sign-up is on and the sign-up probe did not get the Before User Created hook's refusal — the hook is missing or not provably on; check it is attached: Supabase → Authentication → Auth Hooks → Before User Created → public.hook_before_user_created (DEPLOY_MULTI_USER.md §7)${auth_probe:+; then delete the probe user $auth_probe in Authentication → Users}"
    fi
    if printf '%s\n' "$auth_signup" | grep '✗' | grep -vq '✗ POST /auth/v1/otp'; then
      auth_named=1
      echo "ACTION production Supabase sign-up is open, or a pinned auth setting drifted — /api/* has no allowlist behind that toggle and docs/ios/app-store.md rests App Review 5.1.1 on invite-only; fix Authentication → Sign In / Up (DEPLOY_MULTI_USER.md step 1.2)"
    fi
    [ "$auth_named" = 0 ] && echo "ACTION scripts/auth-redirect-check.sh failed (exit $auth_code) — read its output above; production's auth configuration is not provably correct"
    ;;
esac

echo
echo "── production database schema"
# Production migrations are pasted into the Supabase SQL Editor by hand, and a
# skipped one shows up only as 500s: on 2026-09-15 prod lacked phase38, phase41
# and phase32_quarantine while /api/version reported current code. The check
# reads PostgREST's schema (limit=0 probes and the OpenAPI document) and the
# migration ledger (phase56: which migrations production ran, as written) with
# the production service-role key from the environment, else
# ~/.config/apex-training/prod.env, else .env.local. Exit 1
# is drift; 2 is "could not check" (unreachable, key rejected) — status, never
# an ACTION, as with the redirect check above.
if [ ! -f scripts/prod-schema-check.mjs ]; then
  echo "   prod-schema-check.mjs not in this checkout — skipped"
elif { [ -z "${VITE_SUPABASE_URL:-}" ] || [ -z "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; } \
  && { ! grep -qE '^VITE_SUPABASE_URL=.' "$HOME/.config/apex-training/prod.env" 2>/dev/null \
    || ! grep -qE '^SUPABASE_SERVICE_ROLE_KEY=.' "$HOME/.config/apex-training/prod.env" 2>/dev/null; } \
  && { ! grep -qE '^VITE_SUPABASE_URL=.' .env.local 2>/dev/null \
    || ! grep -qE '^SUPABASE_SERVICE_ROLE_KEY=.' .env.local 2>/dev/null; }; then
  echo "   no VITE_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in the environment, ~/.config/apex-training/prod.env or .env.local — skipped"
else
  schema_out=$(node scripts/prod-schema-check.mjs 2>&1); schema_code=$?
  printf '%s\n' "$schema_out" | sed 's/^/   /'
  case $schema_code in
    0|2) ;;
    1) echo "ACTION production's database is behind main — apply what is named above (missing objects, unapplied or edited migrations) in the Supabase SQL Editor, in phase order; requests that touch a missing object 500 until then" ;;
    *) echo "ACTION scripts/prod-schema-check.mjs failed (exit $schema_code) — production schema drift goes unchecked until it is fixed" ;;
  esac
fi

echo
echo "── open sign-up"
# Today's /api/signup mails against the daily cap (docs/specs/open-signup.md
# M2). At the cap, sign-up refuses everyone until UTC midnight — a bot wave
# or a real rush; either way a human should look. Same credentials and the
# same 2-is-status rule as the schema check above.
if [ ! -f scripts/signup-cap-check.mjs ]; then
  echo "   signup-cap-check.mjs not in this checkout — skipped"
else
  cap_out=$(node scripts/signup-cap-check.mjs 2>&1); cap_code=$?
  printf '%s\n' "$cap_out" | sed 's/^/   /'
  case $cap_code in
    0|2) ;;
    1) echo "ACTION open sign-up hit its daily mail cap — sign-ups are refused until UTC midnight; check Vercel logs for [signup] and SIGNUP-DAILY-CAP (bot wave or real demand?) before raising MAILS_PER_DAY in api/_lib/handlers/signup.ts" ;;
    *) echo "ACTION scripts/signup-cap-check.mjs failed (exit $cap_code) — the sign-up cap goes unwatched until it is fixed" ;;
  esac
fi

echo
echo "── production backup"
# Nightly encrypted dump + restore drill (.github/workflows/backup.yml). Red,
# or green but older than two days (schedule disabled after 60 idle days,
# project paused, secret revoked), means the last good backup is ageing —
# README, "Backups".
if [ -n "$GH" ]; then
  backup=$("$GH" run list --workflow backup.yml --branch main --limit 1 \
    --json conclusion,status,updatedAt,databaseId \
    --jq '.[0] | "\(.conclusion // .status) \(.updatedAt) \(.databaseId)"' 2>/dev/null || true)
  case "$backup" in
    ""|null*) echo "   no backup runs found (gh auth? workflow not on main yet?)" ;;
    success*)
      set -- $backup; when=$2; run_id=$3
      # Green is not enough: a gated skip was green too. The bundle must exist.
      artifacts=$("$GH" api "repos/{owner}/{repo}/actions/runs/$run_id/artifacts" --jq '.total_count' 2>/dev/null || echo "?")
      if [ "$artifacts" = 0 ]; then
        echo "ACTION last backup run was green but uploaded nothing ($when) — the secret or the age key is missing (README, Backups)"
        artifacts=skip
      fi
      when_s=$(epoch_utc "$when")
      if [ "$artifacts" = skip ]; then
        :
      elif [ -n "$when_s" ] && [ "$when_s" -lt "$(( $(date +%s) - 2*86400 ))" ]; then
        echo "ACTION last green backup is older than two days ($when) — schedule disabled, project paused, or secret gone? (README, Backups)"
      else
        echo "   last backup dumped and restore-drilled: $when"
      fi ;;
    *) echo "ACTION nightly backup is not green: $backup — gh run list --workflow backup.yml" ;;
  esac
else
  echo "   gh not found — skipped"
fi

if [ "$local_sections" = 1 ]; then
echo
echo "── primary checkout"
# docs/workflow-essentials.md: ~/projects/apex-training "stays on main, clean, always". Nothing
# watched it, so twelve untracked eval runs — $25.70 of API spend, held nowhere
# else — sat in its git status for five weeks (#145). A standing ?? line is how
# a reader learns to skim past that status, and skimming it is what eventually
# deletes another session's only copy of something.
#
# Being behind origin/main is NOT an ACTION: every manual merge leaves the
# primary behind until someone pulls, and an ACTION that fires on a normal day
# trains exactly the skimming this section exists to prevent. This sweep never
# fetches, so the comparison is only as fresh as the last fetch.
primary=$PWD
primary_branch=$(git branch --show-current 2>/dev/null)
dirty=$(git status --porcelain 2>/dev/null)

if [ -z "$primary_branch" ]; then
  echo "ACTION $primary is on a detached HEAD at $(git rev-parse --short HEAD 2>/dev/null) — the primary checkout stays on main; work belongs in a worktree (docs/workflow-essentials.md)"
elif [ "$primary_branch" != main ]; then
  echo "ACTION $primary is on '$primary_branch', not main — the primary checkout stays on main; work belongs in a worktree (docs/workflow-essentials.md)"
fi

if [ -n "$dirty" ]; then
  n=$(printf '%s\n' "$dirty" | wc -l | tr -d ' ')
  noun=entries; [ "$n" = 1 ] && noun=entry
  echo "ACTION $primary has $n uncommitted $noun — it is meant to be clean:"
  printf '%s\n' "$dirty" | head -5 | sed 's/^/     /'
  [ "$n" -gt 5 ] && echo "     … and $((n - 5)) more — git -C $primary status"
  echo "     find whose work this is before anything cleans it; it may be a session's only copy (CONTRIBUTING.md, \"Never do this\")"
fi

behind=0
if git rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
  behind=$(git rev-list --count HEAD..origin/main 2>/dev/null || echo 0)
else
  echo "   no origin/main ref in this checkout — behind-check skipped"
fi
# Only meaningful advice while it is on main: off main, the ACTION above is the
# fix, and an ff-only merge would be aimed at the wrong branch.
if [ "$primary_branch" = main ] && [ "$behind" -gt 0 ]; then
  commits=commits; [ "$behind" = 1 ] && commits=commit
  echo "   behind origin/main by $behind $commits as of the last fetch (this sweep does not fetch) — git -C $primary merge --ff-only origin/main"
fi

if [ "$primary_branch" = main ] && [ -z "$dirty" ] && [ "$behind" = 0 ]; then
  echo "   on main, clean"
fi

echo
echo "── merged branches and worktrees to retire (git-tidy.sh dry run)"
scripts/git-tidy.sh 2>/dev/null | sed 's/^/   /' || echo "   git-tidy.sh failed"

echo
echo "── worktree age"
for wt in .claude/worktrees/*/; do
  [ -d "$wt" ] || continue
  branch=$(git -C "$wt" branch --show-current 2>/dev/null || echo "?")
  last=$(git -C "$wt" log -1 --format=%ct 2>/dev/null || echo 0)
  age_days=$(( ($(date +%s) - last) / 86400 ))
  dirty=$(git -C "$wt" status --porcelain 2>/dev/null | head -1)
  if [ "$age_days" -ge 7 ]; then
    if [ -n "$dirty" ]; then
      echo "ACTION $wt ($branch): last commit ${age_days}d ago WITH uncommitted changes — commit or finish it; never delete unseen"
    else
      echo "ACTION $wt ($branch): last commit ${age_days}d ago, clean — finish it or git-tidy after merging"
    fi
  else
    echo "   $wt ($branch): ${age_days}d${dirty:+, uncommitted changes}"
  fi
done

echo
echo "── session claims (git-new.sh records them; git-tidy.sh prunes them)"
claims=".claude/state/claims.tsv"
if [ -s "$claims" ]; then
  now=$(date +%s)
  while IFS=$'\t' read -r br ts wt intent; do
    [ -n "$br" ] || continue
    claimed=$(epoch_utc "$ts")
    age_days=""
    [ -n "$claimed" ] && age_days=$(( (now - claimed) / 86400 ))
    if [ ! -d "$wt" ]; then
      echo "ACTION claim for $br points at a missing worktree — stale; scripts/git-tidy.sh --yes prunes it"
    elif [ -z "$age_days" ]; then
      echo "ACTION claim for $br has a timestamp neither date(1) can parse ('$ts') — age unknown; fix or retire that line in $claims"
    elif [ "$age_days" -ge 7 ]; then
      echo "ACTION $br claimed ${age_days}d ago${intent:+ ($intent)} — finish it or retire it"
    else
      echo "   $br (${age_days}d${intent:+ — $intent})"
    fi
  done < "$claims"
else
  echo "   none recorded"
fi
fi   # end of the local-machine sections (--no-local)

# ISO week of a date (YYYY-MM-DD or RFC3339), GNU or BSD date.
iso_week() {
  [ -n "${1:-}" ] || return 1
  local d=${1:0:10}
  date -d "$d" +%G-W%V 2>/dev/null \
    || TZ=UTC date -j -f %Y-%m-%d "$d" +%G-W%V 2>/dev/null
}

echo
echo "── throughput (merged PRs and new lanes per ISO week, last 4 weeks)"
# The number that matters is Shane's attention per merged PR, which no script
# sees; these two are the proxies the session-gate work is measured by
# (CONTRIBUTING.md, "Stopping is gated"). Merged PRs come from GitHub; lanes
# are claims.tsv rows, so sessions on this machine only.
since=$(date -d '28 days ago' +%F 2>/dev/null || date -v-28d +%F 2>/dev/null || echo "")
if [ -n "$GH" ] && [ -n "$since" ]; then
  merged=$("$GH" pr list --state merged --limit 200 --search "merged:>=$since" \
    --json mergedAt --jq '.[].mergedAt' 2>/dev/null || true)
  if [ -n "$merged" ]; then
    echo "   merged PRs:"
    while read -r ts; do iso_week "$ts"; done <<< "$merged" | sort | uniq -c | awk '{printf "     %s  %s\n", $2, $1}'
  else
    echo "   merged PRs: none since $since (or gh unavailable)"
  fi
fi
# Lanes are this machine's claims, so they belong to the local sections.
if [ "$local_sections" = 1 ] && [ -s ".claude/state/claims.tsv" ] && [ -n "$since" ]; then
  since_epoch=$(epoch_utc "${since}T00:00:00Z" || echo 0)
  lanes=$(awk -F'\t' '{print $2}' .claude/state/claims.tsv | while read -r ts; do
    e=$(epoch_utc "$ts" || echo 0); [ "$e" -ge "$since_epoch" ] && iso_week "$ts"; done | sort | uniq -c)
  if [ -n "$lanes" ]; then
    echo "   new lanes (claims):"
    echo "$lanes" | awk '{printf "     %s  %s\n", $2, $1}'
  fi
fi

echo
echo "── open PRs"
if [ -n "$GH" ]; then
  prs=$("$GH" pr list --state open --limit 50 \
    --json number,title,baseRefName,mergeStateStatus \
    --jq '.[] | "   #\(.number)  \(.mergeStateStatus)\(if .baseRefName != "main" then "  BASE=\(.baseRefName)" else "" end)  \(.title)"' 2>/dev/null || true)
  if [ -z "$prs" ]; then
    echo "   none"
  else
    echo "$prs"
    echo "$prs" | grep -q "BASE=" && echo "ACTION a PR above is not based on main — the stacked-PR trap; retarget it"
    echo "$prs" | grep -qE "CLEAN|BEHIND" && echo "ACTION mergeable work is waiting — run scripts/merge-babysit.sh --yes"
    # Two open PRs can each merge cleanly into main and still conflict with
    # each other — the serial loop only finds that out after the first lands.
    if [ "$(printf '%s\n' "$prs" | wc -l)" -ge 2 ]; then
      echo
      echo "── combine check (pairwise merge-tree across open PR branches)"
      out=$(scripts/combine-check.sh 2>/dev/null) && combined=0 || combined=1
      printf '%s\n' "$out" | sed 's/^/   /'
      [ "$combined" -ne 0 ] && echo "ACTION two open PRs conflict with each other — move one hunk before the first lands (CONTRIBUTING.md)"
    fi
  fi
else
  echo "   gh not found — skipped"
fi
