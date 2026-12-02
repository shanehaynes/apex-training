# Recovery and load hub — plan

How `requirements.md` gets built. Four phases, each shippable alone;
twenty-three milestones, one PR each, the babysitter between them. A
requirement that spans milestones sits on the `Delivers:` line of the one
that completes it; earlier milestones name it in parentheses.

**Owns:** the three migrations (`phaseN_recovery_hub.sql`,
`phaseN_workout_physiology.sql`, `phaseN_workout_physiology_backfill.sql`, N
from `scripts/next-phase.sh` when each PR opens) and the regenerated types; new
code in `src/lib/recovery/` (incl. `hubTables.ts`), `src/lib/physiology/{reconcile,trimp}.ts`,
`src/lib/sync/sameRecording.ts`, `api/_lib/services/{recovery,subjectiveLog,hrvReadings,workoutPhysiology}.ts`,
`api/_lib/handlers/{subjectiveLog,hrvReadings,recoverySummary,workoutPhysiology}.ts`,
`api/_lib/providers/ble/`, `api/_lib/mcp/tools/recovery.ts`, `src/components/recovery/`,
`src/components/tracker/SessionEffort.tsx`, `src/styles/{recovery,session-effort}.css`,
`evals/cases/recovery.ts` (registered in `evals/cases/index.ts`), iOS `ApexCore/{Recovery,Bluetooth}/`, `ApexKit/Sources/ApexBluetooth/`,
`ApexFeatures/Recovery/`; edits to `api/_lib/app.ts` (four routes),
`api/_lib/handlers/{account,profile,workoutSessions,mutationsLog}.ts`, `api/_lib/eventCleanup.ts`,
`api/_lib/providers/{sync.ts,coros/fit.ts,coros/client.ts}`, `api/_lib/analyticsData.ts`,
`api/_lib/coach/{physiology,readTools}.ts`, `api/_lib/review/weekly.ts`,
`api/_lib/reflection/inputs.ts`,
`api/_lib/mcp/{writeTools,connectorRegistry,protocol}.ts`, `api/_lib/rateLimit.ts` (cap count),
`src/lib/physiology/{compute,describe,types}.ts`, `src/lib/review/weekly.ts`,
`src/components/review/WeeklyReviewSections.tsx`, `src/components/modal/SyncMetrics.tsx`,
`src/lib/coach/doctrine/recovery.ts`, `src/lib/coach/prompt.ts` (`PROMPT_VERSION`),
`evals/src/{types,harness,fixtures}.ts`, `evals/gate/`,
`src/components/tracker/TrackerView.tsx`, `src/hooks/useWorkoutSession.ts`,
`src/lib/tracking/sessionRepo.ts`, `src/context/{calendar.ts,CalendarContext.tsx}`,
`src/components/layout/AppShell.tsx`, `src/components/analytics/AnalyticsView.tsx`;
iOS `ApexCore/API/Endpoint.swift`, `ApexCore/Cache/WriteQueue*.swift`, `ApexKit/Package.swift`,
`ApexKit/Sources/ApexAuth/SupabaseActivityStreams.swift`,
`ApexFeatures/{Profile/{YouTab,YouServices},Schedule/ScheduleModel}.swift`,
`ApexFeatures/Tracker/{SummaryOverlay,TrackerDependencies,TrackerModel}.swift`,
`ApexPersistence/Database.swift`, `ios/Apex/{AppModel,Mock/MockEnvironment}.swift`, `ios/CLAUDE.md`;
`docs/ios/{decisions,STATUS,backend-changes,app-store}.md`, `CONNECTORS.md`; their new tests;
this folder.
**Gate-protected paths this spec asks for:** `ios/Fixtures/*.json` (regenerated
by `ios-read.integration.test.ts` under `APEX_FIXTURES_WRITE=1`, M3, M8, M12);
`api/__tests__/ios-fixture-shape.test.ts` (`session_rpe`, `session_rpe_at`,
`session_rpe_source: null` in its typed `workout_sessions` literals, and
`ios/Fixtures/bootstrap*.json` regenerated, both in M1: the new columns fail
`tsc -b` there until they land, per that test's own comment); `scripts/ci-guards.sh` (`CoreBluetooth` in the ApexCore ban, M9b,
HELD); `e2e/lib/intercept.mjs` (`MOCK_ACCEPTANCE.privacyVersion`, M4);
`src/lib/legal/__tests__/documents.test.ts` (`SUPERSEDED`, hub-table pin, M4);
the `classifyApple` cases in `api/__tests__/` that pin the cross-provider
±120 s/±10% stream thresholds (M14a: a named contract change, each listed in
the PR body; the 0.5-overlap tracker cases stay unchanged); new cases in
`api/__tests__/{reflection,weekly-review-build}.test.ts` (M18a); the
"ratio withheld" case in `RecoveryView.states.test.tsx`, inverted in M18b; the name lists in `api/__tests__/{mcp,mcpWriteTools,readTools}.test.ts`
and `evals/__tests__/{sight,reads}.test.ts` (M17, M18b); load and HRV
expectations in `src/lib/physiology/__tests__/`, `api/__tests__/{coach-physiology,coach-context,weekly-review-stats}.test.ts`,
`src/components/review/__tests__/NumbersSection.test.tsx`,
`e2e/mock/weekly-review-keyless.spec.ts` (M18a, M18b); `evals/baseline/` if the
gate needs a refresh (M18b, HELD); cases appended to
`ios/ApexTests/TrackerModelTests.swift` and `ios/ApexUITests/SmokeUITests.swift`
(M6b, M9b, M13). Every other existing case stays unchanged.
**Forbidden:** every other gate-protected path, `src/styles/app.css`,
`src/lib/onboarding/tips/index.ts`, `content.ts`, `src/App.tsx`,
`TopNav.tsx`, `MobileBottomNav.tsx`, the constitution (`MISSION.md`,
`TECHSTACK.md`, `ROADMAP.md`: row changes go to the replan), any migration
already on `main`, the `activity_streams` schema, `applyEditTimes`'s contract,
the tracker's Finish gate sequence (no new step), D-012's four tabs,
`MARKETING_VERSION`.
**Roadmap standing:** not in ROADMAP.md Now, Next or Later. Shane's direct
request (2026-11-30) outranks the order (ROADMAP "Scope"); the next replan adds
the entry. It competes with Now 1–3 for sessions, and M4 sits in front of W16
M2i (Now 2) unless Open question 2 is answered (c).
**Depends on:** W16's privacy bump (M4 is that bump, one document; W16 M2i
waits on M4 only, never on M1–M3; M4 keeps W16's own precondition: it merges
after MT is adopted, W16-apple-health.md "Privacy bump"); W16 M2i for the `apple_health` arrival
route in M14a; the #417/#419 iOS tracker parity lane (check
`.claude/state/claims.tsv` before M6b touches Tracker files); the 1.1.0
resubmission (`docs/ios/app-store.md` §7): M6b, M9b and M13 merge only after
1.1.0 is approved, or after Shane records that the next build carries them.
If Open question 2 is (b), M9b, M10 and M17 are HELD on a privacy-v4 PR, which
also adds `workout_physiology` to `HUB_TABLES`.
**Status:** not started (spec in review)

## Approach

### Data model — `phaseN_recovery_hub.sql` (M1, HELD)
The daily_metrics posture (phase59): RLS on, no policies, `revoke all … from
anon, authenticated`, `grant select, insert, update, delete … to service_role`;
`create table if not exists <name> (` with no `public.` prefix and the
one-line `user_id uuid not null references auth.users (id) on delete cascade`
the account tests parse; `notify pgrst, 'reload schema';` then the ledger
stamp last. A sketch, not DDL: the Next brief says how to write it.
```
hrv_readings
  id                uuid primary key default gen_random_uuid()
  user_id           uuid not null → auth.users, on delete cascade
  client_reading_id uuid not null            -- unique index (user_id, client_reading_id)
  measured_at       timestamptz not null     -- first beat (BLE) or the athlete's time (manual)
  timezone          text not null check (char_length(timezone) <= 64)   -- IANA, every write
  local_date        date not null            -- localDate(timezone, measured_at), server-derived
  source            text not null check (source in ('h10_ble','manual'))
  posture           text not null check (posture in ('supine','seated','standing'))
  device_name       text                     -- as advertised; never assumed "Polar"
  duration_sec      numeric check (duration_sec > 0 and duration_sec <= 1800)
  analyzed_sec      numeric check (analyzed_sec >= 0 and analyzed_sec <= 1800)
  rmssd_ms          numeric check (rmssd_ms > 0 and rmssd_ms <= 300)       -- null when rejected
  ln_rmssd          numeric
  sdnn_ms           numeric check (sdnn_ms > 0 and sdnn_ms <= 400)         -- null when rejected
  resting_hr        numeric check (resting_hr >= 20 and resting_hr <= 200) -- null when rejected
  artifact_pct      numeric check (artifact_pct >= 0 and artifact_pct <= 100)
  quality           text not null check (quality in ('good','flagged','rejected'))
  quality_reasons   text[] not null default '{}'  -- too-short|artifacts|few-pairs|gap|out-of-bounds|manual
  algorithm_version text not null            -- 'hrv-v1' | 'manual-v1'
  rr_ms             int[]                    -- raw, null for manual
  rr_gap_idx        int[]                    -- i: a gap precedes rr_ms[i]
  rr_packets        jsonb                    -- [[tMs, firstBeatIdx]…]; gaps recomputable
  raw_ref           jsonb not null           -- {kind:'inline'} | {kind:'manual'}
  ingested_at       timestamptz not null default now()
  check (quality <> 'rejected' or (rmssd_ms is null and sdnn_ms is null and resting_hr is null))
  index (user_id, local_date)
subjective_log
  user_id uuid not null → auth.users, on delete cascade
  date          date not null                -- the client's local date
  sleep_hours   numeric check (sleep_hours >= 0 and sleep_hours <= 24)
  sleep_quality smallint check (sleep_quality between 1 and 5)   -- 1 poor … 5 very good
  soreness      smallint check (soreness between 1 and 5)        -- 1 none … 5 severe
  readiness     smallint check (readiness between 1 and 5)       -- 1 low … 5 high
  notes         text check (char_length(notes) <= 500)
  source        text not null check (source in ('web','ios','mcp'))
  created_at    timestamptz not null default now()
  updated_at    timestamptz not null default now()
  primary key (user_id, date)
subjective_mutations_log                     -- the meal_mutations_log shape (phase23)
  id uuid primary key default gen_random_uuid(); user_id (as above)
  date date not null; operation text not null check (operation in ('upsert','delete'))
  diff jsonb; triggered_by text not null default 'ai'; logged_at timestamptz not null default now()
  index (user_id, logged_at desc)
workout_sessions + session_rpe smallint check (session_rpe between 1 and 10), session_rpe_at timestamptz,
                   session_rpe_source text check (session_rpe_source in ('web','ios'))
profiles         + recovery_hub_enabled boolean not null default false,
                   recovery_coach_share boolean not null default false   -- read from Phase 4
```
`account.ts`: the three tables in `USER_DATA_TABLES`; `EXPORT_ORDER.subjective_log
= ['date']`, `hrv_readings` paged at 100 rows. Column CHECKs are backstops;
handlers bound tighter (R4, R5). `HUB_TABLES` (M4) lists the hub's tables for
the legal pin: `hrv_readings`, `subjective_log`, `subjective_mutations_log`,
`workout_physiology` (under Open question 2 (a); (b) adds the last in v4).

### Data model — `phaseN_workout_physiology.sql` (M10, HELD)
```
workout_physiology
  id uuid primary key default gen_random_uuid(); user_id (as above)
  ingest_source    text not null check (ingest_source in ('apex_ios_ble','coros_mcp','apple_health'))
  source_record_id text not null             -- unique index (user_id, ingest_source, source_record_id)
  hr_source        text not null check (hr_source in ('h10_via_phone','h10_via_watch','wrist_optical','unknown'))
  fidelity         text not null check (fidelity in ('rr','chest','optical','unknown'))
  started_at timestamptz not null; ended_at timestamptz not null check (ended_at > started_at)
  avg_hr numeric; max_hr numeric             -- facts of the recording, from the full series
  hr_series        jsonb check (hr_series is null or jsonb_array_length(hr_series) <= 2000)
  raw_sample_count int not null              -- before downsampling; ranks density
  rr_ms int[]; rr_gap_idx int[]; rr_packets jsonb
  event_id text; event_date date             -- the group; null while pending or unmatched
  is_primary       boolean not null default false
  session_id       uuid references workout_sessions (id) on delete set null
  needs_review     boolean not null default false
  raw_ref          jsonb not null            -- {kind:'inline'} | {kind:'coros',activityId} | {kind:'apple',uuid}
  ingested_at      timestamptz not null default now()
  unique index (user_id, event_id, event_date) where is_primary
```
The group is `(event_id, event_date)`, the columns `eventCleanup.ts` already
rewrites, so the table joins `TRACKED_TABLES` (purge, relabel, re-date) with
no second key to go stale. It joins `USER_DATA_TABLES`, exported in pages of
50 rows: the page size bounds each PostgREST response only, since
`buildExport` holds every table before it streams, so the M10 PR records the
measured export size for a year of readings and 300 hour-long RR workouts.

### Backfill — `phaseN_workout_physiology_backfill.sql` (M14b, HELD)
Applied after M14a has merged, so every import since writes its own row. One
`insert … select … from activity_streams … on conflict do nothing`:
`ingest_source` from `provider` (`coros`→`coros_mcp`, `apple`→`apple_health`),
`source_record_id = activity_id`, `event_id` and `event_date` from the
`activity_streams` row (the group), `session_id` null, `hr_source` and
`fidelity 'unknown'`,
`started_at = (summary->>'startUtc')::timestamptz`, `ended_at =
coalesce((summary->>'endUtc')::timestamptz, started_at + make_interval(secs =>
(summary->>'durationSec')::numeric))`, `hr_series = streams->'hr'`,
`raw_sample_count = jsonb_array_length(streams->'hr')`, avg/max HR from the
summary, `is_primary true`, `raw_ref {kind, activityId}`; `where streams ? 'hr'
and summary ? 'startUtc' and (summary->>'durationSec')::numeric > 0` and the
computed `ended_at > started_at` (an `endUtc` before `startUtc` would break the
table CHECK, which `on conflict do nothing` does not catch; `sync.ts`
`activityInterval` already guards the same data), so such rows are skipped,
not fatal.

### API (handlers in `api/_lib/handlers/`, routed in `api/_lib/app.ts`; JWT; terms gate on)
```
POST   /api/subjective-log { date, timezone, sleepHours?, sleepQuality?, soreness?, readiness?, notes? }
       → { ok, day } | 400 field-named                                   // bucket writes; one upsert
DELETE /api/subjective-log?date → { ok }
POST   /api/hrv-readings { clientReadingId, measuredAt, timezone, posture, source:'manual',
                           rmssdMs, restingHr?, sdnnMs? } → { ok, reading }   // bucket writes
POST   /api/hrv-readings { clientReadingId, measuredAt, timezone, posture, source:'h10_ble',
                           deviceName?, packets:[{ tMs, rrTicks:int[] }] (≤ 1800 s) }
       → { ok, reading:{ …, quality, qualityReasons } }                  // Phase 2
GET    /api/hrv-readings?start&end (≤ 400 days) → { readings }            // never rr_ms
DELETE /api/hrv-readings?id → { ok }
GET    /api/recovery-summary?start&end&timezone (≤ 120 days)
       → { asOf, days:[{ date, load:{ au, rated, unrated, estimated }, hrv:{ lnRmssd, rmssdMs,
             restingHr, quality, source, posture, candidate }|null, trend:{ mean7dLn, cv7dPct },
             band:{ low, high }|null, subjective:{ sleepHours, sleepQuality, soreness, readiness }|null }],
           hrv:{ state:'building'|'provisional'|'established', baselineDays, family:{ posture, method },
                 mean7dLn, baselineMeanLn, baselineSdLn, normalLowLn, normalHighLn, cv7dPct, readings7d,
                 restingHr7d, restingHrBaseline },
           load:{ method:'srpe', unit:'AU/day', acuteEwma, chronicEwma, ratio, withheld:{ acute?, chronic?,
                  ratio? }, historyDays, rated7d, unrated7d, rated28d, unrated28d },
           caveats:[string], algorithms:{ hrv:'hrv-v1', baseline:'baseline-v1', load:'load-v1' } }
POST   /api/workout-sessions { action:'save', …, sessionRpe?: 1..10|null }   // finished session only
PATCH  /api/profile { recoveryHubEnabled?, recoveryCoachShare? }
GET    /api/profile → { …, recoveryHubEnabled, recoveryCoachShare, recoveryHubAvailable }   // R22
POST   /api/workout-physiology { action:'upload', clientRecordingId, chunk, eventId, eventDate,
                                 startedAt, endedAt, deviceName?, packets:[{ tMs, hr, rrTicks }] }  // Phase 3
       { action:'resolve', id, resolution:'keep'|'attach'|'delete', eventId?, eventDate?, sessionRpe? }
GET    /api/workout-physiology?eventId&eventDate → { recordings:[{ ingestSource, hrSource, isPrimary,
         avgHr, maxHr, zoneSeconds, trimp, hrSeries }] }   |   ?review=1 → { needsReview:[…] }
```
Rules: queue-written endpoints answer 4xx through `writeFailure` /
`sendWriteFailure` (`api/_lib/pgError.ts`), never a 500 for a bad value; a
bad `timezone` is a 400 (R4). Hub writes are 403 with the hub off (R6);
`sessionRpe` with the hub off is ignored, not refused, so a queued save never
fails on it. DELETEs are not gated. No hub write touches `profiles.timezone`
(D-057 owns it). `GET /api/profile` gains `recoveryHubAvailable` (R22). A queued BLE reading's `measuredAt` is data, not a write stamp:
accepted back 30 days, never stripped. A workout upload carries ≤ 12 h of
packets per chunk; longer recordings send ordered chunks keyed
`(clientRecordingId, chunk)`, merged server-side; an oversize body is a 400
naming the limit. Every `eventId` in an upload or resolve must be the
caller's (R30). `services/recovery.ts` is the one builder, called by the
summary handler, the coach and the MCP tool; without a request zone it uses
`profiles.timezone`, else the newest reading's, else UTC, named in `caveats`.
Web and iOS read through these handlers: a deviation from TECHSTACK's "read
through RLS", precedented by `daily_metrics` (named for the replan).

### HRV algorithm, `hrv-v1` (M7; `src/lib/recovery/hrv.ts`, pure)
1. Ticks → ms once at ingest: `round(t × 1000 / 1024)`; stored as `rr_ms`
   beside `rr_packets`; every number is computed from the stored arrays, so an
   export re-analyses to the same values and gaps can be recomputed.
2. Gaps: latency_k = (tMs_k − tMs_0) − Σ RR through packet k; its floor is the
   running minimum of latency over packets k..k+3. A gap of size Δ precedes
   packet k's first beat when the floor rises by Δ > 0.6 × the median RR of
   the surrounding 10 beats (`rr_gap_idx`); a rise that falls back is jitter.
   No chain crosses a gap; nothing is interpolated across one.
3. Discard beats whose cumulative time is under 60 s.
4. Missed beat (RR within 20% of 2 × local median) → split in two; extra beat
   (RR_i + RR_{i+1} within 20% of local median) → merged. Then 300–2000 ms:
   outside is an artifact.
5. Artifact detector, per Open question 1: approved = |RR_i − median(RR_{i−2..i+2})|
   > 0.20 × that median; alternative = Lipponen & Tarvainen 2019 (Th = 5.2 ×
   quartile deviation over 91 beats, floored at 20 ms; c1 0.13, c2 0.17) with a
   backstop of 0.30 × the 11-beat median. Artifacts → linear interpolation
   between the nearest original neighbours.
6. Analysed beats = beats after steps 3–5; analysed_sec = their sum. Corrected
   = each half of a split, the result of a merge, each range-filter or
   detector replacement. artifact_pct = corrected ÷ analysed beats × 100.
7. rMSSD = √mean(ΔRR²) over pairs where both beats are original and no gap
   lies between; ln_rmssd = ln(rMSSD). resting_hr = 60000 / mean(corrected
   RR); sdnn = sample SD of corrected RR.
8. Quality (R27): rejected if analysed < 120 s, artifact_pct > 5, pairs < 60,
   or a value outside its column bound; a rejected reading stores the four
   metrics as null. Flagged if artifact_pct > 3 or a gap ≥ 3 s inside the
   analysed window.
Manual readings: `algorithm_version 'manual-v1'`, `quality 'good'`,
`quality_reasons ['manual']`, ln computed, no RR; their own family (R14).
The phone's countdown (R24) mirrors steps 2–3 from packet facts, and its live
artifact count runs step 5 against the same vectors; the server's numbers win.

### Baseline, `baseline-v1`, and load, `load-v1` (M2; `src/lib/recovery/`, pure)
Baseline: R12–R14 exactly. Every function takes `(inputs, asOf)` so the weekly
review and the reflection compute as of their own day. Load: R10–R11. A
session's day is its `event_date`; no timezone is involved. History starts at
the first rated session inside the 120-day window; earlier sessions are
neither rated nor unrated. Days after history start with no finished session
are 0. Planned minutes for R10's runaway rule come from the occurrence's plan.

### Reconciler (M11; `src/lib/physiology/reconcile.ts`, pure)
Input: recordings `{ ingestSource, sourceRecordId, startedAt, endedAt,
fidelity, rawSampleCount, sport?, eventKey? }`, finished and open sessions
with their sport, `now`. Output per recording: `{ eventKey|null, isPrimary,
needsReview, reason }` and a `createWorkout` list. Two predicates,
both R34: `sameRecording` (`src/lib/sync/sameRecording.ts`) between recordings,
and today's `sameWorkout` (exported from `sync.ts`, unchanged) between a
recording and a tracker session; the cross-provider stream check in
`classifyApple` moves to `sameRecording` (M14a). Sort by R35's total order (density =
raw samples ÷ group-span minutes); each recording attaches to the finished
session with the largest overlap fraction (ties: earliest start, then id),
or goes to review when the sports differ (R36); an unmatched one joins the
first unmatched anchor it is `same` with, else becomes one (anchored, never
transitive, so one long recording cannot chain two sessions); a phone
recording's `eventKey` pins it; one overlapping an open session ≤ 12 h old
yields `pending`, stored with a null group and no import ledger row, so the
next sync retries it. The `finish` and `edit-times` handlers re-run
`reconcile` over the athlete's recordings within ±12 h. Idempotent and
order-independent by construction.

### COROS and Apple paths (M14a)
COROS sync gains the classify step Apple has: a recording that `sameWorkout`
matches to a finished session becomes a `workout_physiology` row attached to it plus a
`mode:'skipped'` ledger row (`event_id '-'`), which `applyEditTimes` already
ignores, so edit-times stay unlocked; its `activity_streams` row (GPS) is
still written onto the matched occurrence when that key is free. Every
created import writes its physiology row too, so nothing falls between M14a
and the backfill. The span ends at `endTimestamp`, carried as
`summaryExtras.endUtc`. `extractFitStreams` (`api/_lib/providers/coros/fit.ts`)
also returns `{ device, sessionSummary, rawSampleCount }`; avg/max HR come
from the full 1 Hz series before `downsample`. The FIT download is skipped when
the group already has an `rr` primary. Apple `duplicate` and `ingest` rows
attach the same way, at R32's fidelity. R37's attach and delete call
`purgeTrackedEventData` on the workout R36 created; delete keeps the
`provider_activity_imports` row. `is_primary` moves only through
`set_physiology_primary(p_user_id, p_event_id, p_event_date, p_id)`, a SQL
function in M10's migration (service role only, the `bump_rate_limit`
precedent) that takes `pg_advisory_xact_lock` on the group's key, then clears
and sets in one transaction, so concurrent calls serialize instead of
erroring, so a failure or a
concurrent sync (COROS cron, Apple background delivery) never leaves a group
with zero or two primaries; the partial unique index backs it.

### Coach (M18b)
`fetchPhysiologyInputs` gains a hub fetch with its own window (120 days of
sessions, 67 of readings); the five-week window stays for zones and tonnage.
`describePhysiology` emits, under R42/R44's conditions:
```
HRV (morning ln rMSSD, chest strap, seated): 7d mean 4.21 vs baseline 4.30, usual range of the 7d mean 4.25–4.35 (established, 41 days); 7d CV 6.2%; 5 of 7 days measured
Resting HR (morning reading): 7d mean 48 vs baseline 47
Load (session RPE × minutes, AU/day): acute EWMA (7-day) 58.6 vs chronic EWMA (28-day) 54.3, ratio 1.08 (descriptive; 11 of 12 sessions rated)
Self-reported, 7d (6 days logged): sleep 7.1 h, sleep quality 3.8/5, soreness 2.3/5 (1 = none), readiness 3.9/5
Caveats: 1 reading flagged this week
```
With share off the coach path filters both recovery tools out of
`COACH_READ_TOOLS` per request (the filter sits in the coach, since
`/api/query` serves every `MCP_TOOLS` entry). Doctrine (R45) and
`PROMPT_VERSION` move in the same PR; `eval-analyst` runs.

### MCP (M17)
`get_recovery_summary` and `get_hrv_readings` in `MCP_TOOLS`, filtered out of
`COACH_READ_TOOLS` until M18b (the `list_sessions` precedent); `/api/query`
then serves them to iOS and the web with no new endpoint. `log_subjective` in
`MCP_WRITE_TOOLS`: `access:'write'`, `idempotentHint:true`,
`destructiveHint:false` (merge-only), `date` required, `source:'mcp'`; each
write inserts a `subjective_mutations_log` row, which `mutationsLog.ts`
lists and `aiMutationCapReached` in `rateLimit.ts` counts (tolerating a
missing table, like the meal log).

### Legal and release (M4, HELD)
privacy-v3 is W16's pending bump, one document, one re-acceptance; its hub
content is `requirements.md` R21 plus: §2.1 rows for `subjective_log`,
`session_rpe`, manual readings; §2.2 the computed values, with "the signal
label describes recording quality and Apex computes no readiness score"; §2.4
"What your devices send" with the strap; §4.1 the trend summary to Anthropic
under `recovery_coach_share`; §4.3 MCP read and write; §5–6 delete and export
(raw RR included); the §6 LEGAL REVIEW note extended to Washington MHMDA and
CPRA. Terms stay terms-v2 (§1.1 and §9 already cover statistics). iOS release
surface: `NSPrivacyCollectedDataTypeHealth` (M6b), `NSBluetoothAlwaysUsageDescription`
(M9b), `UIBackgroundModes bluetooth-central` (M13), App Privacy "Health: Yes"
and the review notes in `docs/ios/app-store.md`.

### TECHSTACK rows touched (proposed in the replan, not edited here)
Principles, "One backend, thin clients": hub tables read through the API, not
RLS (the `daily_metrics` precedent). Integrations §2: the strap is a direct
integration because Apple Health loses RR (full-resolution streams); its
adapter is `api/_lib/providers/ble/`. Integrations §3: M14a closes "COROS
imports are not yet checked" for overlapping recordings. iOS: CoreBluetooth
and Swift Charts, Apple frameworks, no new dependency. No `package.json`
change; NeuroKit2 is an offline oracle only. Principles, "Code computes":
R24's live artifact count is a Swift port of step 5 for a display-only number
the server supersedes (Open question 6, D-008); named for Shane, not assumed.

## Milestones
Each milestone is one PR. A session does not open the next milestone's PR
until the previous one has merged. Merge order: M0 any time before M11; M1 →
M2 → M3; M4 any time after this spec merges; M5 and M6a after M3. **M5 and
M6b merge only after M4 is merged and the hub policy is in force**; R22's runtime
gate (`recoveryHubAvailable`) is the enforcement, since M5 is not HELD and the
babysitter would merge it green, and M1–M3 refuse hub writes until then (R6). Each iOS phase ends with a TestFlight
build (Shane, `ios/fastlane`), named in its review line.

### Phase 1 — schema, subjective log, manual HRV, session RPE, overlay

### M0 — Decode one real H10 + COROS FIT file
Delivers: none (informs R31) · Machine: Mac, with Shane's file outside the repo · not HELD
- [ ] Shane records one COROS activity with the H10 paired and exports its FIT
- [ ] A scratchpad script (no repo file) prints `deviceInfoMesgs`,
      `hrvMesgs`, `beatIntervalsMesgs`, `timeInZoneMesgs` via `@garmin/fitsdk`
- [ ] The PR records in Decisions: the manufacturer and product id seen, ANT+
      or BLE, whether RR is present; R31 amended if the file contradicts it

### M1 — Migration `phaseN_recovery_hub`
Delivers: R1, R3 · Machine: Linux · HELD (migration)
- [ ] The SQL per Approach, stamped; `prod-schema-check.mjs` before and after
- [ ] `database.types.ts` and `DatabaseTypes.swift` regenerated; new rows in `types.ts`
- [ ] `USER_DATA_TABLES`, `EXPORT_ORDER`; account and rls-coverage tests pass
- [ ] `session_rpe*` in `ios-fixture-shape.test.ts`'s literals; `bootstrap*.json` regenerated
- [ ] `agent:check` green

### M2 — Load and baseline math
Delivers: R10, R11, R12, R13, R14 · Machine: Linux · not HELD
- [ ] `src/lib/recovery/{load,baseline,summary}.ts` with vitest suites
- [ ] Vectors `ios/Packages/ApexCore/Tests/ApexCoreTests/Fixtures/recovery-summary.json`
- [ ] `agent:check` green

### M3 — Phase 1 API
Delivers: R2, R4, R5, R6, R15 (part of R7, R8) · Machine: Linux · not HELD
- [ ] `/api/subjective-log`, `/api/hrv-readings` (manual), `/api/recovery-summary`,
      `sessionRpe` on save, profile flags and `recoveryHubAvailable`, the R6
      gates; router dispatch tests
- [ ] Two-user scoping tests per endpoint; integration test on the stack
- [ ] iOS fixtures `recovery-summary-building.json`, `recovery-summary-established.json`
      emitted; `docs/ios/backend-changes.md`
- [ ] `agent:check` green

### M4 — privacy-v3 (W16 Health + the hub)
Delivers: R21 · Machine: Linux · HELD (`legal/`, `versions.ts`)
- [ ] `legal/privacy-v3.md` per Open question 2; `versions.ts`; `SUPERSEDED`;
      `HUB_TABLES` and its pin; `MOCK_ACCEPTANCE`; `docs/ios/app-store.md` §1 and §3
- [ ] Shane's `shipit`; production serves privacy-v3
- [ ] Under Open question 2 (c): M4 writes privacy-v4 after W16's v3 has shipped, and
      `HUB_PRIVACY_VERSION` is `privacy-v4`; under (a) or (b) it is `privacy-v3`

### M5 — Web hub and session effort
Delivers: R16, R17 (part of R7, R8, R9, R19, R20, R22) · Machine: Linux · not HELD
- [ ] `RecoveryView` overlay from the Analytics header; subjective log; manual
      HRV; delete; Turn on / off; `SessionEffort` on the finished session; all of it hidden
      while `recoveryHubAvailable` is false (R22)
- [ ] Mock e2e specs and static-markup state tests (validation.md)
- [ ] `agent:check` green; screenshots at 1280 and 375 px in the PR

### M6a — iOS recovery models and lane
Delivers: none (part of R18) · Machine: Linux · not HELD
- [ ] ApexCore models and endpoints; `.recovery` lane (merge by date, no
      give-up, never blocks `.outbox`); `FixtureContractTests` decode; `swift test`

### M6b — iOS hub and session effort
Delivers: R7, R8, R9, R18, R19, R20, R22 · Machine: Mac · HELD (`PrivacyInfo.xcprivacy`)
- [ ] You → Recovery & load; Swift Charts panels; log; manual entry; effort
      row in `SummaryOverlay` as its own op after finish; D-063
- [ ] Snapshots, smoke cases; `agent:check` and the iOS suite green
- [ ] TestFlight build uploaded; `app-store.md` review notes updated

**Phase 1 review: stop for Shane.** He uses the hub for a week (manual
readings, logs, ratings) on the Phase 1 TestFlight build before Phase 2 opens.

### Phase 2 — H10 morning reading

### M7 — `hrv-v1`
Delivers: R26, R27 (part of R28) · Machine: Linux · not HELD · blocked on Open question 1
- [ ] `src/lib/recovery/hrv.ts`; `Fixtures/hrv-vectors.json`, each vector with
      its expected values: a hand-worked 12-beat vector; clean; premature with
      compensatory pause (…1000,700,1300,1000…); mild 850/1150 and 750/1250;
      missed (~2200 ms); extra; BLE gap; a dropped 1-beat packet; a 1.8 s late
      packet that catches up; noisy first 60 s; out of range; 6% artifacts;
      each correction kind; 150 s; high variability with 6 artifacts
      (excluded vs interpolated rMSSD differ > 5%); 400/1600 alternating;
      ±25–30% high RSA (validation.md R26–R28 name the assertions)
- [ ] NeuroKit2 `hrv_time` outputs committed as numbers with
      `"oracle": "neurokit2==<version used>"`, generated in a scratchpad venv
- [ ] `agent:check` green

### M8 — BLE reading upload
Delivers: R25 · Machine: Linux · not HELD (no migration: phase N holds the columns)
- [ ] `source:'h10_ble'` on `/api/hrv-readings`; `api/_lib/providers/ble/`; idempotency; 30-day window
- [ ] Fixture for the upload response; `agent:check` green

### M9a — 0x2A37 parser and reading state machine
Delivers: none (part of R23, R24, R28) · Machine: Linux · not HELD
- [ ] ApexCore parser, countdown and live artifact count over `hrv-vectors.json`; `swift test`

### M9b — iOS strap and reading flow
Delivers: R23, R24, R28, R29 · Machine: Mac · HELD (Info.plist, `project.yml`, `ci-guards.sh`)
- [ ] `ApexBluetooth` product (non-MainActor; `HeartRateMonitoring`, CoreBluetooth
      adapter, `FakeHeartRateMonitor`); the flow; idle timer
- [ ] `-apexMockH10 clean|artifacts|dropout|nocontact|none|denied|off`; smoke
- [ ] `NSBluetoothAlwaysUsageDescription`; D-064; TestFlight build uploaded
- [ ] Shane's device run (R29)

**Phase 2 review: stop for Shane.** Two weeks of strap readings; Shane
confirms the signal labels match what he saw.

### Phase 3 — workout physiology, phone and watch

### M10 — Migration `workout_physiology`
Delivers: none (part of R30) · Machine: Linux · HELD (migration)
- [ ] The SQL per Approach, with `set_physiology_primary`; types regenerated; account, cleanup lists
- [ ] Export paging of 50 rows; measured export size in the PR; `agent:check` green

### M11 — Reconciler, FIT device detection, TRIMP
Delivers: R31, R32, R35 (part of R34, R38) · Machine: Linux · not HELD
- [ ] `reconcile.ts`, `sameRecording.ts`, `trimp.ts`; `fit.ts` widened (SDK `Encoder` tests)
- [ ] The reconcile cases in validation.md R35, R36, R40, R32 and the permutation property
- [ ] `agent:check` green

### M12 — Phone recording API
Delivers: R30 (part of R33, R37) · Machine: Linux · not HELD
- [ ] `/api/workout-physiology` upload (chunks), read, review list, resolve
      with its side effects; two-user tests
- [ ] Fixtures emitted; `agent:check` green

### M13 — iOS phone recording
Delivers: R33 · Machine: Mac · HELD (Info.plist `bluetooth-central`)
- [ ] Per-user recorder in `TrackerServices`; GRDB RR buffer; upload op in the
      session lane after finish; cancel purges; quick-complete records nothing
- [ ] TrackerModel tests with a recorder spy; D-065; TestFlight build uploaded
- [ ] Shane's device run: a 60-minute session with the phone locked

### M14a — Watch and Apple paths, one record
Delivers: R34, R36, R39, R40 · Machine: Linux · not HELD · after W16 M2i
- [ ] COROS classify and attach (GPS row kept); `endUtc`; the cross-provider
      check on `sameRecording`, the tracker check still `sameWorkout`; every
      import writes its physiology row
- [ ] `finish` and `edit-times` re-run reconcile; `agent:check` green

### M14b — One HR source
Delivers: R41 · Machine: Mac · HELD (migration) · after Open question 3
- [ ] Backfill migration per Approach; `prod-schema-check.mjs` before and after
- [ ] `analyticsData.ts`, `SyncMetrics.tsx`, `ScheduleModel`, coach physiology
      read primary rows; `agent:check` and the iOS suite green

### M15 — Web review list
Delivers: none (part of R37, R38) · Machine: Linux · not HELD · after M14b
- [ ] Needs-review list in `RecoveryView` with keep, attach, delete, effort; count on the entry
- [ ] TRIMP and zones from the primary row in `SyncMetrics.tsx`, labelled per R38
- [ ] Mock e2e; `agent:check` green

### M16 — iOS review list
Delivers: R37, R38 · Machine: Mac · not HELD
- [ ] The same list under Recovery & load; TRIMP in the workout's HR panel; snapshots; the iOS suite green

**Phase 3 review: stop for Shane.** Two weeks of phone, watch and double
recordings; he confirms no workout doubled and none went missing.

### Phase 4 — coach and MCP

### M17 — MCP tools
Delivers: R48, R49 · Machine: Linux · not HELD
- [ ] `tools/recovery.ts`; `log_subjective`; listed only under the R43 grant; mutations log, activity list and cap; two-user tests
- [ ] `CONNECTORS.md`, `SERVER_INSTRUCTIONS`; `agent:check` green

### M18a — Weekly review, crons, coach share
Delivers: R43, R47, R50 · Machine: Mac · not HELD
- [ ] `isLoad` accepts `'srpe'`; review section label; consent and hub-policy gate in crons
- [ ] "Share trends with the coach" on web and iOS; `agent:check` and the iOS suite green

### M18b — Coach context and doctrine
Delivers: R42, R44, R45, R46 · Machine: Linux · HELD if `evals/baseline/` refreshes
- [ ] Block lines, precedence, the share filter on `COACH_READ_TOOLS`; the hub's ratio
      unwithheld, the M5 'withheld' state case inverted to 'shown'
- [ ] `recovery.ts` doctrine; four eval cases and the harness `recovery` fixture;
      `PROMPT_VERSION`; `eval-analyst` report in the PR; `eval:gate` attestation
- [ ] D-056 amended in `docs/ios/decisions.md` (HR-derived load now exists)

**Phase 4 review: stop for Shane**, then the replan.

## Decisions
Step 0, approved by Shane 2026-11-30:
- sRPE (CR-10 × minutes, Foster) is the primary load for every sport; Edwards TRIMP an endurance overlay, never averaged with it; Banister rejected.
- The strap is read by direct BLE (0x180D / 0x2A37) in the SwiftUI app; no Polar SDK; Apple Health HRV rejected.
- The server computes every HRV number from raw RR in `src/lib/`; the phone shows live signal quality (beats, artifact count); shared JSON vectors for any Swift port.
- The watch path is the existing COROS integration; COROS records no RR from external straps, so `h10_via_watch` is HR only; Strava ruled out; `.fit` upload skipped; Apple Health is a second arrival route.
- Tables as in Approach; no derived trend stored (EWMA, baseline, CV, zones, TRIMP), while a reading's own metrics are stored with its `algorithm_version`; daily_metrics posture.
- Dedup: overlap ≥ 0.6, ±15% or ±10 min, fidelity then density, losers kept, order-independent; unmatched imports flagged for review; attaching HR runs under the sync grant.
- HRV: 60 s discard, ≥ 120 s analysed, 300–2000 ms, Malik-style 20% (Open question 1), pair rule, > 5% rejected, first good reading per date, 7-day mean ≥ 4, baseline ≥ 14 days, ± 0.5 SD, 7-day CV; EWMA λ = 2/(N+1), rest days 0, ratio after 28 days, descriptive.
- Copy is descriptive only; the hub is opt-in and out of the logging path.
- The hub's load and HRV replace the coach's lines; the change passes the eval gate.
- MCP: two read tools, `log_subjective` write-scoped.
- Legal folds into privacy-v3 (Open question 2 may move it to v4); Info.plist and PrivacyInfo HELD; Phase 1 reaches athletes only after the hub policy (`HUB_PRIVACY_VERSION`).

Spec writer and consolidation, 2026-11-30 (Shane may overturn any):
- Unrated sessions contribute 0 to `L_t` and are counted as unrated, never imputed; history starts at the first rated session; acute and chronic each withheld under 80% coverage of their window, the ratio also when chronic is near 0; until M18b the hub withholds the ratio, so the web never shows two.
- EWMA_N is the mean of days 1..N, recursion after (a day-1 seed leaves ~13% start-up weight at day 28); values are AU/day, never weekly sums.
- A session's load day is its `event_date` (quick-complete and retro-logs stamp `started_at = now`; every other surface keys on the occurrence); runaways count planned minutes.
- Baseline states building / provisional (14) / established (28) over 60 days ending yesterday; 14 days, the ≥ 5-value CV floor and the ≥ 4-value mean floor are choices made here, stricter than Plews 2014's 3-day minimum, not literature values.
- One baseline family (posture × method), never pooled (AIS 2023); readings after the day's first timed session are not day values.
- Missed and extra beats classified before the range filter (a missed beat reads ~2200 ms); gaps from the latency floor break the chain, never interpolated; `rr_packets` keep arrival times for a later algorithm.
- Flagged above 3% corrected or on a ≥ 3 s gap; rejected under 60 pairs or out of bounds, stored with null metrics rather than lost.
- `session_rpe` 1–10 (a logged session is never CR-10's 0), rated on the finished session with Foster's anchors, not a Finish step (Articles I, II); `session_rpe_at` and `session_rpe_source` stored.
- `local_date` comes from a timezone sent on each local-date write; `profiles.timezone` stays D-057's.
- `recovery_hub_enabled` and `recovery_coach_share` ride phase N; the coach grant answers App Store 5.1.2(i); hub writes refused until privacy-v3 and the hub are on.
- `notes` never reach the coach or an MCP read; `raw_ref` is n/a for `subjective_log` (the row is the payload) and `subjective_mutations_log` is its history; no Storage bucket (a surface rls-coverage does not see).
- Zones and TRIMP computed on read from `hr_series` (`max_hr` is editable), gaps over 3 × median Δt uncounted; TRIMP on % of max even with `threshold_hr`, only on running, biking, swimming; displayed zones keep `zoneBounds`.
- Two overlap predicates (reviewer, 2026-11-30): `sameRecording` between recordings, today's `sameWorkout` (0.5) against tracker sessions, so the tighter rule never turns a lift inside a longer watch recording into a second workout; only the cross-provider ±120 s/±10% tests change by name; a match across sports goes to review; the group key is `(event_id, event_date)` so cleanup moves it; an attach writes a `skipped` ledger row (no CHECK change, edit-times unlocked); deleting a workout purges its rows.
- `needs_review` gets a new hub list; today's confirm sheet only queues fills.
- The phone path records any standard strap; `h10_via_phone` only when the name says H10.
- iOS entry is a pushed screen under You (D-012); web entry the Analytics header (TopNav is full at 375 px); a `.recovery` queue lane, or W16 M2i's `.health` if it lands first.
- NeuroKit2 is an offline oracle: its numbers and version committed in the vectors; in no manifest, no CI step.
- Today's COROS gap (a COROS recording beside a finished tracker session becomes a second workout; `sync.ts` classifies Apple only) is a bug now: `fix/coros-tracker-overlap` (skip as duplicate, Apple parity) lands without waiting; M14a turns the skip into an attach.

- Reviewer pass, 2026-11-30 (decided here; Shane may overturn): an unrated session contributes 0 to `L_t`, never imputed; the baseline family is chosen once per response as of `asOf`, ties seated > supine > standing, then `h10_ble` > `manual`; R22 is a runtime gate (`recoveryHubAvailable`), not merge discipline; hub writes leave `profiles.timezone` to D-057; DELETEs are not hub-gated; MCP hub tools sit behind `recovery_coach_share`, renamed in copy to cover connected assistants (Article VII: an existing token gains no new data category without a grant); the primary flips through one SQL function; doctrine lines 12, 20, 26, 34, 38, 60, 62–65, 72, 75, 76 are rewritten, safety lines kept.

## Session log
- 2026-11-30 · Spec written on `feat/recovery-hub-spec` from Step 0 and six
  research reports (data and API, ingest and dedup, iOS, coach/MCP/legal,
  web, science). No code. Not verified: anything about Shane's FIT file (M0).
- 2026-11-30 · Three critics (architecture, domain, head of dev) reviewed;
  findings consolidated into these documents. No code.
- 2026-11-30 · `reviewer` agent on the diff: 10 major and 10 minor findings, all
  applied (PR body lists each). No code.

## Learned

## Next brief
**M1 — migration `phaseN_recovery_hub`.** Linux, HELD for `shipit`.
- *Cut:* `scripts/git-new.sh db/recovery-hub-schema "recovery hub migration: hrv_readings, subjective_log, subjective_mutations_log, session_rpe, profile flags; account lists; types"`.
- *Read first:* this folder; `supabase/migrations/phase59_apple_health.sql`
  (header, grants, posture), `phase43_completion_log_unique.sql` (the
  idempotency index) and `phase23_meal_coach.sql` (the mutations-log shape);
  `api/__tests__/account.test.ts` (the `user_id` regex: one line, no
  `public.`, body ending `\n);`); `api/_lib/handlers/account.ts`
  (`USER_DATA_TABLES`, `EXPORT_ORDER`).
- *Write:* DDL equivalent to the Approach sketch, keeping every column, type
  and CHECK: `id uuid primary key default gen_random_uuid()` on both id
  tables; `create unique index if not exists hrv_readings_user_client_uidx on
  hrv_readings (user_id, client_reading_id)`; `create index if not exists
  hrv_readings_user_date_idx on hrv_readings (user_id, local_date)`; the
  rejected-nulls table CHECK; re-runnable (`if not exists`, named checks
  dropped then added, `comment on column` for each 1–5 direction); `notify
  pgrst`, then `node scripts/prod-schema-check.mjs --stamp` last. Claim N with
  `scripts/next-phase.sh` when opening the PR.
- *Then:* `npm run db:reset-local && npm run db:types` (stack lock; auto mode
  is refused the reset: ask), commit both generated files; add the three
  `session_rpe*: null` fields to the `Tables<'workout_sessions'>` literals in
  `api/__tests__/ios-fixture-shape.test.ts` and regenerate `ios/Fixtures/bootstrap*.json`
  (`APEX_FIXTURES_WRITE=1`), or `tsc -b` stays red; `HrvReadingRow`,
  `SubjectiveLogRow` and optional `session_rpe` in `src/lib/db/types.ts`;
  the three tables in `USER_DATA_TABLES`; `EXPORT_ORDER.subjective_log = ['date']`.
- *Prove:* R1 and R3 rows in validation.md; `agent:check`; reviewer agent;
  PR body names the production paste order (DDL first, then merge).
- *Not in M1:* any handler, any UI, `session_rpe` writes (M3).
