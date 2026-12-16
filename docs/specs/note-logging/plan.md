# Note logging — plan

How `requirements.md` gets built, in what order, and by whom. A session's
instruction is **implement until every milestone box is checked and every
`validation.md` row is proven and the gate is green**, one PR per milestone, the
babysitter between milestones.

**Owns:** `docs/specs/note-logging/`; `supabase/migrations/phaseN_workout_notes.sql`
(new); `src/lib/notes/` (new); `api/_lib/handlers/notes.ts` and
`api/_lib/services/notes.ts` (new) with their tests; the route lines for them in
the Hono router; `evals/` cases and scorer for the parse (new files only);
`ios/Packages/ApexKit/Sources/ApexFeatures/Note/` (new); the note's cache and
queue types in `ApexCore` (new files); `RootTabView.swift`, `Routing.swift` and
`YouTab.swift` (M6 only); the iOS board entry W18.
**Forbidden:** gate-protected paths (tests this feature did not add, CI config,
hooks, `scripts/merge-policy.mjs`); `MISSION.md`, `TECHSTACK.md`, `ROADMAP.md`;
`legal/` and `src/lib/legal/versions.ts`; the tracker
(`ApexFeatures/Tracker/`, `ApexCore/Tracker/`, `src/lib/tracking/` except
read-only imports); `api/chat.ts`; `src/styles/app.css`, `content.ts`,
`tips/index.ts` (onboarding board).
**Depends on:** Open questions 1–6 in `requirements.md`, each before the
milestone it names. The privacy text (question 2) is Shane's PR and must be live
before M4 reaches TestFlight.
**Status:** not started. Spec only (this PR).

## Approach

**What the code already has.** Checked against `main` at `5047a99b`:

- A session is keyed by `(event_id, event_date)` and already carries a `note`
  and whole-session scores (`score_type`, `score_time_seconds`, `score_rounds`,
  `score_reps`). Set logs store weight, reps and duration as text, with a
  nullable `definition_id`. Per-exercise notes have their own table. So a typed
  chipper, an unknown exercise and a comment on a set all have a place today; no
  log table changes shape.
- The coach key lives server-side in `user_api_keys`, read only through
  `getAnthropicKey` (`api/_lib/anthropicKey.ts`). iOS never holds it. Five
  handlers call the model with it today; this adds a sixth.
- `coach_runs.mode` is a checked list of surfaces (phase57). A new surface needs
  a migration to that check.
- The post-workout summary (`coachSummary.ts`) and the nightly reflection
  (`reflectionCron.ts`, opt-in) already exist. The exercise library already has
  `aliases`.
- The W17 voice parser is Swift, in `ApexCore/Tracker/Voice/`. It cannot run in
  the API.

**Data.** One new table, `workout_notes`, keyed `(user_id, event_id,
event_date)`: `raw_text`, `parse` (jsonb: the validated positions, per-line
status, flags and their resolutions, per-line text hash), `parse_status`
(`none · pending · parsed · failed`), `parsed_at`, `parse_model`,
`prompt_version`, timestamps. RLS as every table. It joins
`USER_DATA_TABLES` in `account.ts`, so export and delete cover it. The same
migration adds `note_parse` to the `coach_runs.mode` check.

**The grounding library** (`src/lib/notes/`, pure TypeScript, no model): takes a
note and the model's positions and returns session writes plus flags. It owns
R5–R9 and R11: bounds and overlap checks, reading digits from the note's
characters, expanding `3x12`, resolving names against the library, routing
leftover text to exercise or session notes, the flag rules, and the per-line
hash that lets R3 keep unchanged lines. It is where the truth of the numbers is
tested; the model can be wrong and this cannot write a digit the athlete did not
type.

**API** (`api/_lib/handlers/notes.ts`, behind the Hono router; no new root
function):

- `PUT /api/notes` saves raw text for a session; mints the event when the note
  is blank-start, with a client id so a retry cannot create two (the
  `workoutDraft` service already does this for the builder).
- `POST /api/notes/parse` runs R4: key, one model call, grounding, then writes
  unflagged sets through the existing session service, so PRs and analytics
  need no new path. Idempotent per `(session, text hash)`.
- `POST /api/notes/resolve` confirms or corrects one flagged line (R16) and
  writes its sets and the alias.
- `GET` of open flags for R17 is a PostgREST read of `workout_notes` through
  RLS, as other client reads are.

**iOS** (W18 on the iOS board; lanes start at `docs/ios/MASTER.md`). The note is
cached in GRDB and written through the write queue like every other write. The
screen is a plain text view in the mono face; planned exercises arrive as
headers with a code-computed "last / year best" line that is rendered, not
stored. The review reuses the session read the tracker already has, plus the
parse's flags. Look and layout: Apex's own tokens, as in the mockup Shane
approved 2026-12-14 (charcoal ground, note in JetBrains Mono, structured sets
after Finish, dashed orange block for a flag).

**`TECHSTACK.md`.** No row changes. The AI row's rule applies: the parse prompt
is a coach change and passes the eval gate (R27). The "model producing a
number" entry under "Not without a PR here first" is the one this design is
built to stay clear of; open question 3 asks Shane to confirm.

## Milestones
Each milestone is one PR. A session does not open the next milestone's PR until
the previous one has merged (`scripts/merge-babysit.sh --yes`).

### M1 — Schema
Delivers: R1
- [ ] `phaseN_workout_notes.sql` creates `workout_notes` with RLS, adds
      `note_parse` to the `coach_runs.mode` check, and stamps the ledger; `N`
      from `scripts/next-phase.sh`, claimed when the PR opens.
- [ ] `workout_notes` is in `USER_DATA_TABLES` with its export key; the account
      export and delete tests cover it.
- [ ] Generated types are regenerated and committed.
- [ ] Held: applied to production by hand before merge;
      `node scripts/prod-schema-check.mjs` exits 0 after.

### M2 — Grounding library
Delivers: R5, R6, R7, R8, R9, R11
- [ ] `src/lib/notes/` turns (note, positions, library, history) into session
      writes and flags, with no I/O and no model.
- [ ] A property test: for any note and any positions, every number in the
      output is a substring of the note at the position claimed.
- [ ] Each flag rule in R11 has a case that trips it and one that does not.
- [ ] The line hash is stable across edits to other lines.

### M3 — Parse API and its eval
Builds the server half of R2 (save) and R16 (resolve); each is delivered, with
its client half, by the iOS milestone named below.
Delivers: R3, R4, R10, R12, R13, R14, R27
- [ ] The three endpoints above, tested against a fake model client, including a
      model that returns garbage, one that times out, and a replayed request.
- [ ] Unflagged sets land in the session's logs; flagged sets land in no log
      table (asserted by reading every log table after a parse with flags).
- [ ] A missing key answers with the same error shape the coach uses; the key
      never appears in a response or a log line.
- [ ] The parse eval suite exists, built from Shane's notes, and the
      `eval-analyst` agent has run it on the chosen model and reported R27's two
      numbers.

### M4 — Note screen (iOS)
Delivers: R2, R19, R20, R21, R22
- [ ] The note screen: today's note, plan headers with last and year best,
      autosave to GRDB, the write queue carrying it, Finish in the top bar.
- [ ] Typing with the network off, force-quitting and relaunching shows the same
      text.
- [ ] Snapshot tests for a planned note, a blank note and a note with the
      keyboard up.

### M5 — Review and flags (iOS)
Delivers: R15, R16, R17, R18, R23
- [ ] The finished session shows structured sets with flagged lines marked, the
      resolve actions, and "Note".
- [ ] The Coach tab's open-flags list, linking to the line; empty state when
      none.
- [ ] Past and future calendar entries open their note.

### M6 — Navigation and the switch (iOS)
Delivers: R24, R25, R26
- [ ] Tab bar and corner profile icon as R24; no Note tab without a key.
- [ ] The switch on the profile page; off, a finish makes one model call
      (asserted against the mock server's request log).
- [ ] The existing UI smoke test passes for a keyless athlete, unchanged.

### M7 — Device run
Delivers: none (a device proof of M4 to M6)
- [ ] Shane logs three real gym sessions by note on a TestFlight build and
      records, per session, lines typed, lines flagged, and lines wrong.

## Decisions
Shane's, from the design conversation 2026-12-10 to 2026-12-15:

- The note is a second way to log; the tracker stays.
- The model is the parser, one pass at Finish; code validates.
- Parsing runs on the athlete's own key for now (2026-12-14).
- A note saves as a real session at once and is kept forever.
- Structure is saved automatically; the review shows the whole workout with
  uncertain parts marked.
- Planned workouts open as prefilled notes with last session and best of the
  year.
- No invented notation.
- iOS navigation: Note, Schedule, Coach, Analytics; profile in the corner.
- Every calendar entry is a note: past is the log, future is the plan.
- Coach comments may cost a separate call; an off switch on the profile page.
- Finish is top-right, with no confirmation; reopening the note undoes it.
- The look is Apex's own tokens, not a softer style.

This session's, where the requirements left room; each is Shane's to overturn:

- The model returns positions and code reads the digits (R5). Chosen so a
  misread is impossible, not unlikely.
- Flagged sets are written to no log table (R13), instead of a "needs review"
  column on set logs. No analytics path has to know to exclude them.
- Flags come from rules in code (R11), not from a confidence score the model
  reports.
- The 20% rule in R11 is a guess at where a typo becomes more likely than a PR;
  M7's numbers should set it.
- No reuse of the W17 grammar: wrong language for the server, and one parser is
  the decision.
- iOS only; no web note screen in this feature.
- No new proactive coach surface: the existing summary and reflection cover
  comments, and R17 covers questions.
- R27's thresholds (zero invented numbers, 98% of unflagged sets right).

## Session log
- 2026-12-15 · Spec written from the design conversation; code checked at
  `5047a99b` for the data shapes, key path, model-run log and voice parser.
  Not verified: how the iOS tracker opens a session from the calendar (R23's
  entry point), whether an existing setting already governs the post-workout
  summary (R26), and the web's navigation.

## Learned

## Next brief
**M1 — Schema, once open questions 1 and 2 are answered.** Cut
`db/note-logging-m1` with `scripts/git-new.sh`. Write
`supabase/migrations/phaseN_workout_notes.sql` (`N` from
`scripts/next-phase.sh`): table `workout_notes` keyed `(user_id, event_id,
event_date)` with `raw_text text not null`, `parse jsonb`, `parse_status text
not null default 'none'` checked against `none, pending, parsed, failed`,
`parsed_at`, `parse_model`, `prompt_version`, `created_at`, `updated_at`; RLS
select and write for the owner, matching `workout_exercise_notes` (phase54) as
the model to copy; add `note_parse` to `coach_runs_mode_check` the way phase57
set it; last statement stamps `migration_ledger`
(`prod-schema-check.mjs --stamp <file>` prints it). Add `workout_notes` to
`USER_DATA_TABLES` and `EXPORT_ORDER` in `api/_lib/handlers/account.ts` and
extend `api/__tests__/account.test.ts`. Run `npm run db:reset-local && npm run
db:types` and commit the types. The PR is held: Shane applies the migration to
production, `prod-schema-check.mjs` exits 0, then `shipit`. Check M1's boxes and
mark R1 proven in `validation.md` in the same PR.
