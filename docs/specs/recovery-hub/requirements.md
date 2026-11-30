# Recovery and load hub — requirements

What exists when this feature ships, and why it is worth building.

## Goal
One date axis showing what the athlete did (session load), how the body
answered (a morning HRV and resting-HR reading against their own baseline)
and how they felt (sleep, soreness, readiness), with the coach reasoning over
the same trends. Article VI: every number is computed in `src/lib/` from raw
data the server holds, and a reading the code cannot trust says so. Article
III: load is session RPE × minutes (Foster), which counts lifting and
climbing that heart rate undercounts. Article IV: any standard Bluetooth chest
strap, the COROS watch and Apple Health feed one record per workout. Article
V: the hub describes and never prescribes. Article I: the hub is opt-in and
off the logging path. Article VII: imported HR attaches under the sync grant
already made; the coach sees hub data only under a grant of its own.

## Who and when
- Shane, 6:40 AM: wets the H10, sits on the edge of the bed, opens Recovery &
  load, taps Connect strap, sits still about 3 minutes. The reading saves with
  a clean signal, or says why it is flagged.
- No strap: he types rMSSD and resting HR from another app, "entered by hand".
- Any time: 5 seconds to tap sleep hours, sleep quality, soreness, readiness,
  or any one of them.
- A tempo run on the COROS with the H10 paired: it arrives through COROS sync
  with chest-strap HR, its load counted once.
- Weights B in the tracker, H10 on, phone on the bench: the phone records HR
  and RR; he rates the session 7 on the summary.
- The same lift on the phone and in COROS strength mode: one workout, the
  phone's RR recording primary, the watch's kept as provenance.
- A week off: daily load is 0 and the EWMA decays; nothing nags.
- 9 days of readings: "Building baseline (9 of 14 days)", no range drawn.
- "My HRV tanked, should I skip intervals?": the coach cites the 7-day trend
  against the range, says one reading is noise, and leaves the call to him.

## Requirements

### Phase 1 — schema, subjective log, manual HRV, session RPE, overlay
The hub policy is `HUB_PRIVACY_VERSION` (`src/lib/recovery/hubTables.ts`), the
first privacy version that describes the hub: privacy-v3 under Open question
2 (a) or (b), privacy-v4 under (c). Every privacy gate below compares against
it, never against a literal version.
- **R1** Tables `hrv_readings`, `subjective_log` and `subjective_mutations_log`
  exist with the columns, types and CHECKs in `plan.md` (Data model). RLS is
  on, no policy exists, `anon` and `authenticated` hold no privilege,
  `service_role` holds select/insert/update/delete.
- **R2** Every hub endpoint scopes by the verified uid: a request by user B
  never reads, changes or deletes a row of user A, and a `user_id` in a body
  is ignored.
- **R3** Account export carries every row of every hub table, `rr_ms`
  included; account delete removes them.
- **R4** `POST /api/subjective-log` upserts one day by local date. Fields:
  `sleepHours` 0–24 in steps of 0.25, `sleepQuality`, `soreness`, `readiness`
  integers 1–5, `notes` ≤ 500 characters. An absent field is untouched; `null`
  clears it; an out-of-range or unknown field is a 400 naming it; a date
  outside today−90 to today+1 in the request's timezone is a 400. The two
  writes that derive a local date, `POST /api/subjective-log` and `POST
  /api/hrv-readings`, require `timezone`: one `Intl.DateTimeFormat` rejects, or
  over 64 characters, is a 400 naming it. No hub write touches
  `profiles.timezone`; D-057 keeps owning it (an alias spelling must not
  restamp the profile).
- **R5** `POST /api/hrv-readings` with `source:'manual'` stores `rmssdMs`
  (5–250, labelled "rMSSD in milliseconds, not an app's HRV score"), optional
  `restingHr` (25–120) and `sdnnMs` (5–300), `posture`, and `measuredAt` under
  R4's timezone rule. The server computes `ln_rmssd` and `local_date`. A
  replay with the same `clientReadingId` returns the stored row, writes nothing.
- **R6** `POST /api/subjective-log` and `POST /api/hrv-readings` return 403
  unless `profiles.recovery_hub_enabled` is true; the DELETEs do not, so an
  athlete who turned the hub off can still delete a row. `PATCH /api/profile
  { recoveryHubEnabled:true }` returns 403 until the athlete's accepted privacy
  version is the hub policy or later. (Phase 3's upload and Phase 4's
  `log_subjective` carry the same gate: R30, R49.)
- **R7** The athlete can delete one HRV reading and one subjective day, on the
  web and on iOS.
- **R8** `workout_sessions.session_rpe` is an integer 1–10 or null; the server
  stamps `session_rpe_at` and `session_rpe_source` (`web`|`ios`). It is written
  as `sessionRpe` by the tracker's `save` on a finished session, web and iOS;
  `null` clears it; on an open session it is a 400; with the hub off it is
  ignored. Finish is unchanged: no `sessionRpe` key, no added step.
- **R9** The session-effort row appears on a finished session only when
  `recovery_hub_enabled` is true (Open question 4): web beside Session notes,
  iOS in `SummaryOverlay`. It asks "How hard was the whole session?" over the
  modified CR-10 anchors (Foster 2001): 1 Very, very easy, 2 Easy, 3 Moderate,
  4 Somewhat hard, 5 Hard, 7 Very hard, 10 Maximal.
- **R10** Daily load for a date is the sum, over finished sessions whose
  `event_date` is that date (the occurrence date every Apex surface uses; no
  timezone), of `session_rpe × total_duration_seconds / 60` (AU). A finished
  session without a rating or a duration counts as unrated. One whose `finished_at − started_at` is under 60 s (quick-complete,
  a retro-log) contributes when `total_duration_seconds` ≥ 60 and is marked
  estimated, else it is unrated. A runaway (`isRunaway(total_duration_seconds,
  planned minutes)`) counts its planned minutes, marked estimated. A date with
  no finished session has load 0. An unrated session contributes 0 to its
  date's `L_t` and is never imputed (Article VI); R11's coverage rule decides
  whether the averages it lowers are shown at all.
- **R11** History starts at the first rated session, at most 120 days back.
  For N = 7 (acute) and 28 (chronic), λ = 2/(N+1): EWMA_N = mean(L_1..L_N);
  for t > N, EWMA_t = λ·L_t + (1−λ)·EWMA_{t−1}; no value before day N. Both are
  AU/day, labelled EWMA. Acute shows only when ≥ 80% of the last 7 days'
  finished sessions are rated, chronic only when ≥ 80% of the last 28 days'
  (no session is full coverage); otherwise each is withheld with "n of m
  sessions rated". The ratio needs both, and is withheld ("Too little load in
  the last four weeks to compare") when chronic is 0 or under 10% of the
  history's mean daily load. Until R44 ships the hub withholds it ("Shown once
  the coach and weekly review use this load"). Its label: "Compares recent
  load, weighted toward the last week, with load weighted over the last four
  weeks. It does not predict injury, fitness or readiness."
- **R12** A reading is a day-value candidate when it is `good`, in the
  baseline family (R14), and measured before the first timed session
  (`finished_at − started_at` ≥ 60 s) that started on its local date; others
  are listed and plotted ("after training", another family) and enter no mean.
  The day value is a date's first candidate. The 7-day mean of ln rMSSD over
  the 7 days ending on a date needs ≥ 4 day values, else null; the 7-day CV
  (sample SD / mean × 100 of the same values) needs ≥ 5.
- **R13** The baseline is the mean and sample SD of the day values in the 60
  days ending the day before. Under 14 day values the state is `building` and
  no range is shown ("Building baseline (n of 14 days)"); 14–27 is
  `provisional`; 28 or more is `established`. The usual range is mean ± 0.5
  SD. Resting HR uses the same day values, 7-day window (≥ 4) and baseline
  (≥ 14), mean only, no band.
- **R14** The baseline family is (posture, method), method `h10_ble` or
  `manual`: the family with the most good readings in the 60 days ending the
  day before the response's `asOf`, chosen once per response and applied to
  every plotted day in it. Ties break by posture seated, supine, standing,
  then method `h10_ble`, `manual`. Readings outside it are listed and plotted
  as such and enter no mean, CV or baseline.
- **R15** `GET /api/recovery-summary` returns, per day in the range, load,
  rated and unrated counts, the HRV day value, the 7-day mean and band, and
  the subjective entry, plus the current HRV, load (AU/day) and data-quality
  state, all computed by `src/lib/recovery/`. Paths with no request zone
  (coach, MCP, crons) use `profiles.timezone`, else the newest reading's,
  else UTC, and say so in `caveats`. Neither client computes a plotted number.
- **R16** Web: a "Recovery & load" button in the Analytics header opens the
  hub, closing Analytics. Stacked panels share one date axis: daily load bars
  (unrated days marked), the 7-day ln rMSSD line with its band, labelled
  "usual range of your 7-day average", day values as neutral dots styled the
  same inside or outside it, and readiness, sleep and soreness markers. At
  375 px the page has no horizontal scroll. A calendar load sends no
  `/api/recovery-summary` request.
- **R17** Web: from the hub, readiness alone saves in ≤ 3 clicks and all four
  subjective fields in ≤ 6; manual HRV entry (rMSSD, resting HR, posture) is
  one click from the hub and saves a reading marked "entered by hand".
- **R18** iOS: You → Training → "Recovery & load" pushes the same view (Swift
  Charts, stacked panels). Readiness alone saves in ≤ 3 taps from the hub, all
  four fields in ≤ 6 (sleep hours by a 0.25 h stepper); manual HRV entry is
  one tap from it.
- **R19** Hub copy, on both clients, matches none of
  `/\b(should|must|needs? to|you need|recommend\w*|consider|back off|deload|take it easy|rest today|recover(y)? (day|score)|readiness score|risky?|warning|danger|overtrain\w*|overreach\w*|too (high|low|much))\b/i`.
  Quality shows as "Signal: clean | flagged | rejected". No score, streak,
  reminder or notification exists, and no colour verdict: a day value below,
  inside or above the band uses one colour token. A single reading shows its
  value and signal only.
- **R20** With `recovery_hub_enabled` false, logging a workout and seeing a
  personal record touches no hub surface, and the tracker shows no effort row
  (Article I's test). The hub's first screen offers "Turn on"; turning it off
  hides the effort row and keeps every stored row.
- **R21** The hub policy document (scope per Open question 2) names every table in
  `HUB_TABLES` (`src/lib/recovery/hubTables.ts`), the raw RR it stores, the
  strap as a source with nothing sent to its vendor, what reaches Anthropic
  and what MCP clients can read and write; a `documents.test.ts` pin fails
  when a `HUB_TABLES` entry is missing from it.
- **R22** No hub surface reaches athletes before the hub policy is in force,
  enforced at runtime, not by merge order: `GET /api/profile` returns
  `recoveryHubAvailable: true` only when the server's `PRIVACY_VERSION` is
  `HUB_PRIVACY_VERSION` or later, and while it is false neither client renders the hub
  entry, its "Turn on", or the effort row.

### Phase 2 — H10 morning reading
- **R23** iOS reads any strap advertising Heart Rate Service 0x180D through
  Heart Rate Measurement 0x2A37: 8- and 16-bit HR, both contact bits, the
  energy-expended field skipped, and every RR value in the packet converted
  `ms = round(raw × 1000 / 1024)`. The Bluetooth manager is created on the
  first Connect tap, never at launch.
- **R24** The upload carries every beat from connection. The countdown starts
  once 10 RR values have arrived and contact reads detected, or the strap's
  flags say contact sensing is unsupported (then 10 RR values suffice),
  runs on summed RR, and ends when summed RR after the first 60 s reaches
  120 s plus every detected gap (about 3 minutes; cap 240 s). It shows beats
  received, contact, gaps and a live artifact count (Open question 6), never
  an HRV number. The idle timer is off while reading and restored after.
  Manual entry is one tap away throughout. A strap that sends no RR ends the
  flow with "This strap sends heart rate only; HRV needs beat-to-beat data."
- **R25** `POST /api/hrv-readings` with `source:'h10_ble'` takes the packets
  (arrival time, RR ticks; ≤ 1800 s); the server stores `rr_ms`, `rr_gap_idx`
  and `rr_packets` (so gaps can be recomputed), computes every number with
  `hrv-v1`, and returns the reading with `quality` and `qualityReasons`. A
  replay is idempotent; a reading up to 30 days old is accepted.
- **R26** `hrv-v1` (plan.md, HRV algorithm): gaps found from the latency
  floor, beats before 60 s discarded, missed and extra beats classified before
  the 300–2000 ms range filter, artifacts detected and interpolated (detector
  per Open question 1), rMSSD over successive pairs of original beats with no
  gap between, resting HR = 60000 / mean of the corrected intervals, SDNN =
  their sample SD.
- **R27** A reading is `rejected` when under 120 s is analysed, more than 5%
  of analysed beats are corrected, fewer than 60 valid pairs remain, or a
  computed value falls outside its column bound (`out-of-bounds`); a rejected
  reading stores null rMSSD, ln rMSSD, SDNN and resting HR and keeps `rr_ms`.
  `flagged` when more than 3% are corrected or a gap of ≥ 3 s falls in the
  analysed window; else `good`. `quality_reasons` names each cause. Only good
  readings become day values.
- **R28** One vector file of RR series (plan.md M7 lists them, each with its
  expected values written in) and 0x2A37 byte packets is read by the vitest
  suite and by ApexCore's.
- **R29** Shane's device run: a 3-minute seated reading on his iPhone with his
  H10 saves as good; NeuroKit2 `hrv_time` on its analysed window (beats after
  60 s, split at `rr_gap_idx`, corrected indices removed) gives rMSSD within 2%
  of Apex's.

### Phase 3 — workout physiology, phone and watch, one record
- **R30** Table `workout_physiology` holds one row per source recording,
  unique on `(user_id, ingest_source, source_record_id)`, with the R1 posture,
  R2 scoping (no caller can upload to, resolve or attach into another user's
  event) and R3 export and delete. A group is `(event_id, event_date)`, so
  deleting, relabelling or re-dating a workout purges or moves its rows and
  its primary with it. `upload` and `resolve` carry R6's gate (403 with the
  hub off); the primary moves only through one database function, so a
  failure never leaves a group with zero or two primaries.
- **R31** A COROS FIT file's device records set `hr_source` and `fidelity`:
  Polar with the H10 product (id or name, per M0) → `h10_via_watch`, chest;
  Polar H7/H9 → `unknown`, chest; Polar Verity Sense/OH1 → `unknown`, optical;
  another or missing external product → `unknown`, unknown; onboard wrist HR
  only → `wrist_optical`, optical; no device record → `unknown`, unknown. RR
  in the file, if any, is stored and sets fidelity `rr`.
- **R32** An `apple_health` recording takes `hr_source` and fidelity `unknown`;
  a sample whose HealthKit source is Apex is not ingested.
- **R33** A tracker session run with the strap connected uploads one
  `apex_ios_ble` recording clipped to the session's span, attached to that
  session: `h10_via_phone` when the device name contains "H10", else
  `unknown`; fidelity `rr` when it holds RR values, else `chest`. Cancel
  discards it; quick-complete records nothing; the buffer survives the app
  being killed; recording continues with the phone locked.
- **R34** Two provider or phone recordings are the same recording when
  overlap / shorter span ≥ 0.6 and their spans differ by ≤ max(15% of the
  longer, 10 min), spans taken start to end, never moving time. COROS spans
  use the activity's end time. A recording against a tracker session keeps
  today's rule unchanged (`sameWorkout` in `sync.ts`: overlap ≥ 0.5 of the
  shorter), so a 45-minute lift inside a 60-minute watch recording still
  matches, hub on or off.
- **R35** Within a group the primary is the highest of: has RR, chest strap,
  wrist optical, unknown; then raw samples per minute of the group span; then
  `apex_ios_ble`, `coros_mcp`, `apple_health`; then `source_record_id`.
  Exactly one row per group is primary; reconciliation deletes no row (only
  the athlete does: R37's delete, or deleting the workout, R30); the result is
  the same for any arrival order;
  a better recording landing later moves only `is_primary`.
- **R36** A watch or Apple recording that matches a finished tracker session
  under R34's tracker rule attaches to it and creates no second workout, unless its
  sport (COROS mode, Apple activity type) differs from the session's, which
  sends it to `needs_review`. One overlapping an open session is stored
  unattached and re-evaluated when that session finishes; `finish` and
  `edit-times` re-run reconciliation for the athlete's recordings within
  ±12 h. An unmatched one creates a workout as today, marked `needs_review`.
- **R37** The hub lists `needs_review` recordings with three actions, each
  offering a session-effort rating: keep as its own workout; attach to a
  workout on the same date (the recording moves, and the workout R36 created
  is deleted through the event-delete path); delete (the created workout and
  the recording go, the import ledger row stays so sync never re-creates it).
  The hub entry shows the count; nothing else does.
- **R38** Time in zone and Edwards TRIMP are computed on read from the primary
  recording. Each sample counts Δt to the next sample when Δt ≤ 3 × the
  median Δt, else 0 (a dropout adds no zone time). TRIMP = Σ minutes × weight over [50,60), [60,70), [70,80), [80,90),
  [90,∞) % of `profiles.max_hr`, weights 1–5, 0 below 50%; no `max_hr`, no
  TRIMP. TRIMP shows only on a running, biking or swimming workout
  (`workout_events.sport`), labelled "TRIMP (Edwards, % of max HR)", in the
  workout's HR panel on web (`SyncMetrics.tsx`) and iOS, and is never added to
  or averaged with sRPE.
- **R39** Attaching imported HR runs under the COROS or Apple sync grant and
  never changes an athlete-entered `workout_cardio_logs` value.
- **R40** The double recording (phone and COROS on one 60-minute session), in
  either arrival order, yields one workout and one `workout_sessions` row, the
  phone recording primary, the COROS row kept, and the day's load counted once.
- **R41** Every HR reader (Analytics zones in `analyticsData.ts`, web
  `SyncMetrics.tsx`, iOS `ScheduleModel`, `api/_lib/coach/physiology.ts`)
  reads the primary `workout_physiology` row, so a phone-recorded session
  shows HR everywhere. An attached COROS recording still writes its
  `activity_streams` row (GPS) when that key is free (Open question 3).

### Phase 4 — coach and MCP
- **R42** With the hub on, `profiles.recovery_coach_share` true and
  the hub policy accepted, the coach's `<physiology>` block carries trend lines
  only: 7-day ln rMSSD against the range and baseline state, 7-day CV, morning
  resting HR against baseline, sRPE acute and chronic EWMA in AU/day with the
  ratio marked descriptive and the rated count, 7-day subjective means, and
  data-quality caveats. No RR, no single reading as a signal, no notes. With
  share off, `COACH_READ_TOOLS` omits both recovery tools and the block keeps
  today's load and SDNN lines.
- **R43** The hub on web and iOS carries "Share trends with the coach and
  connected assistants" (default off), naming what is sent and to whom: trend
  lines to the coach (Anthropic) and to MCP clients the athlete connected, no
  raw beats, no notes. Turning it off removes hub lines from the next coach
  turn and the hub tools from the next MCP `tools/list` (Article VII: no
  token minted before this feature gains hub data without this grant).
- **R44** Under R42's conditions, hub HRV lines replace the Apple Health SDNN
  line only when R12 gives a hub 7-day mean for today; sRPE load
  replaces the existing load line only when R11 shows both acute and chronic,
  else the existing line stays beside "Session effort: n of m sessions
  rated". Each line names its source; no block carries two ratios.
- **R45** `src/lib/coach/doctrine/recovery.ts` states no ratio threshold
  ("one and a half", "warning line", a number beside the ratio), no ratio
  paired with injury, nothing "regardless of how … feels", and no rule that
  the coach or the plan changes load on its own. On `main` at b94cf78f that
  is lines 12, 20, 26, 34, 38, 60, 62, 63, 64, 65, 72, 75 and 76; each is
  rewritten as what the coach notices and proposes, leaving the call to the
  athlete (Articles V, VII). Left as they are: line 73 (it describes a
  signal and decides nothing) and the pain, injury and illness lines 46, 66,
  77, 78, which are the safety rules.
- **R46** Eval cases `recovery-single-low-reading`,
  `recovery-baseline-building`, `recovery-trend-with-subjective` and
  `recovery-no-invented-score` pass on the majority of their looks;
  `PROMPT_VERSION` is bumped; `eval:gate` passes.
- **R47** The weekly review's stats, validator and web section accept the
  sRPE load source and label the ratio as R11 does. With the hub on, the
  review's computed numbers section shows sRPE load whether or not share is
  on (it is the athlete's own view); only the model-written parts follow R50.
- **R48** MCP read tools `get_recovery_summary` (`as_of?`) and
  `get_hrv_readings` (≤ 90 days) return computed, trend-level values and never
  `rr_ms`, scoped by the token's user, and are listed and callable only while
  the hub and `recovery_coach_share` are on (R43).
- **R49** MCP write tool `log_subjective` is listed and callable only with
  `mcp:write` and R48's grant, returns 403 with the hub off (R6), requires
  `date` (the `today` convention), merges without
  clearing unsent fields, and writes a `subjective_mutations_log` row
  (`triggered_by 'ai'`) that Profile → Coach activity lists and the
  200-per-day cap counts.
- **R50** The reflection and weekly-review crons include hub data only for an
  athlete who accepted the hub policy and has `recovery_coach_share` on.

## Out of scope
- 24/7 data: sleep staging, steps, all-day HR, overnight HRV.
- A readiness or recovery score, colour verdicts, "rest today", reminders,
  notifications, streaks (Article V); mood, meditation, a wellness app.
- Strava (its API agreement bars AI use); `.fit` upload; the Polar SDK, ECG,
  accelerometer, offline recording or a Polar account; Web Bluetooth; an
  Apple Watch companion; Android; a fifth iOS tab (D-012); Live Activity HR.
- Banister TRIMP (needs a sex coefficient Apex does not store), any
  HR-derived load for lifting or climbing; Apple Health SDNN as a hub source.
- Stored derived numbers (EWMA, baseline, CV, TRIMP, zones).

## Open questions
1. **Artifact detector (blocks M7).** Approved: Malik-style 20% against the
   5-beat centred median. The research finds 20% flags healthy respiratory
   swings in a fit athlete (Karlsson 2012; Itaborahy 2024), lowering rMSSD,
   and recommends Lipponen & Tarvainen 2019 with a 30% backstop against an
   11-beat median; R28's high-RSA vector fails under 20%. Keep 20% (dropping
   that vector), or switch?
2. **privacy-v3 scope (blocks M4).** Approved: one re-acceptance; privacy-v2
   claims it is checkable against shipped code. (a) v3 describes W16 and all
   four phases, each "if you use…", the checkable claim qualified; or (b) v3
   covers W16 and Phase 1, and Phases 2–4 take a v4 (a second prompt); or
   (c) v3 stays W16's alone and ships on W16's own schedule, and the hub takes
   v4. M4 taking over W16's bump puts this question and the hub's legal text
   in front of W16 M2i (ROADMAP Now 2); (c) is the only answer that does not.
3. **One HR source (blocks M14b).** Confirm `workout_physiology` as every HR
   reader's source (R41), backfilled once, `activity_streams` kept for GPS and
   display scalars. Should sync then stop writing `hr` into `activity_streams`?
4. **Effort row visibility (before M5).** Default: only with the hub on (R9).
   Always on fills the load for athletes who never open the hub, at the cost
   of one more row in every tracker.
5. **Real RR fixtures.** May Shane's own morning RR be committed as a vector?
   Default: no; synthetic only, R29's cross-check runs outside the repo.
6. **Live artifact count (before M9a).** Approved: beats and an artifact
   count. The spec writer proposed an out-of-range count, so Swift ports no
   detector (D-008) for a number the server supersedes. Default: approved,
   the Swift count checked against R28's vectors.
7. **Coverage before fidelity (before M11).** Approved: fidelity, then
   density. A phone RR recording that lost the strap at minute 10 of 60 still
   beats a full COROS chest recording, so zones and TRIMP describe a sixth of
   the session. Rank coverage ≥ 0.8 first?
