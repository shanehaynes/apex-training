# Note logging — plan

How `requirements.md` gets built, in what order, and by whom. A session's
instruction is **implement until every milestone box is checked and every
`validation.md` row is proven and the gate is green**, one PR per milestone, the
babysitter between milestones.

**Owns:** `docs/specs/note-logging/`; `supabase/migrations/phaseN_workout_notes.sql`
(new); `src/lib/notes/` (new); `api/_lib/handlers/notes.ts` and
`api/_lib/services/notes.ts` (new) with their tests; the route lines for them in
the Hono router; in M3 only, `api/_lib/handlers/workoutSessions.ts`
(extracting its session writes into a service without changing behaviour, and
the note's part of cancel), `api/_lib/eventCleanup.ts` and the detach path in
`api/_lib/services/` (R30); `evals/` cases and scorer for the parse (new files only);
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
event_date)`: `raw_text`, `text_version` (integer, bumped by every save), `parse` (jsonb: the validated positions, per-line
status, flags and their resolutions, per-line identity), `parse_status`
(`none · pending · parsed · failed`), `parsed_at`, `parse_model`,
`prompt_version`, timestamps. RLS as every table. It joins
`USER_DATA_TABLES` in `account.ts`, so export and delete cover it. The same
migration adds `note_parse` to the `coach_runs.mode` check.

A second table, `note_conventions`, keyed `(user_id, id)`: `body` (the athlete's
sentence, at most 200 characters), `example_line`, timestamps; RLS as every
table, in `USER_DATA_TABLES`. The cap of 20 is enforced in the handler. The
parse stores which convention ids it was given, so the review can name the one
a line was read with (R34).

A third table, `note_blocks`, keyed `(user_id, id)`: `name` (at most 60
characters), `name_key` (the name as R7 step 1 normalises it, unique per
athlete), `body` (the lines as typed, at most 1,000 characters), `used_at`,
timestamps; RLS as every table, in `USER_DATA_TABLES`. The caps of 50 blocks and
20 lines are enforced in the handler. A block is never sent to the model: it
reaches a note only as text the athlete put there (R39, R40).

**The grounding library** (`src/lib/notes/`, pure TypeScript, no model): takes a
note and the model's positions and returns session writes plus flags. It owns
R5–R9, R11 and R37: bounds and overlap checks, reading digits from the note's
characters, expanding `3x12`, resolving names against the library, routing
leftover text to exercise or session notes, the flag rules, and the line
identity (exercise, text, position among identical lines) that lets R3 keep
unchanged lines. It is where the truth of the numbers is
tested. The model can be wrong; this cannot write a digit the athlete did not
type, cannot attribute a line to an exercise code did not match, and cannot let
a record through unconfirmed. What it cannot rule out is a non-record set with
weight and reps swapped; R27 measures that.

**API** (`api/_lib/handlers/notes.ts`, behind the Hono router; no new root
function):

- `PUT /api/notes` saves raw text for a session; mints the event when the note
  is blank-start, with a client id so a retry cannot create two (the
  `workoutDraft` service already does this for the builder).
- `POST /api/notes/parse` runs R4: key, one model call, grounding, then writes
  unflagged sets through the same code the tracker's saves use, so PRs and
  analytics need no new path. That code lives inside the `workoutSessions.ts`
  handler today; M3 extracts it into `api/_lib/services/` first, with the
  handler's tests unchanged. The parse is claimed with one conditional update on
  `(session, text_version)` before the model is called (R28), and Finish goes
  through the tracker's finish path (R29).
- `POST /api/notes/resolve` confirms or corrects one flagged line (R16) and
  writes its sets and the alias. With a stated meaning (R33) it first answers
  with a re-read of that one line (one model call, logged as R10 logs a parse)
  and writes nothing; the confirming call writes the sets and the convention.
- `PUT` and `DELETE /api/notes/conventions` edit the athlete's list (R35); the
  list is read through RLS.
- `PUT` and `DELETE /api/notes/blocks` save, rename, edit and delete a block
  (R38, R41, R42), refusing a name that is a library entry's or another block's;
  the list is read through RLS and cached on the device for R39's chip. "Fill"
  (R40) is `PUT /api/notes` with the lines inserted, then a parse: it needs no
  endpoint of its own.
- `GET` of open flags for R17 is a PostgREST read of `workout_notes` through
  RLS, as other client reads are.

**iOS** (W18 on the iOS board; lanes start at `docs/ios/MASTER.md`). The note is
cached in GRDB and written through the write queue like every other write. The
screen is a plain text view in the mono face; planned exercises arrive as
headers with a code-computed "last / year best" line that is rendered, not
stored. The review reuses the session read the tracker already has, plus the
parse's flags. Look and layout: Apex's own tokens, as in the mockup Shane
approved 2026-12-14 (charcoal ground, note in JetBrains Mono, structured sets
after Finish, dashed orange block for a flag). The block chip (R39) sits in the
keyboard's accessory bar and matches against the cached block list in
`ApexCore`; that match is a string prefix test, not a number, so it is the one
piece of this feature the client computes itself.

**`TECHSTACK.md`.** No row changes. The AI row's rule applies: the parse prompt
is a coach change and passes the eval gate (R27). The "model producing a
number" entry under "Not without a PR here first" is the one this design is
built to stay clear of; open question 3 asks Shane to confirm.

## Milestones
Each milestone is one PR. A session does not open the next milestone's PR until
the previous one has merged (`scripts/merge-babysit.sh --yes`).

### M1 — Schema
Delivers: none (the table R1 and R28 stand on)
- [ ] `phaseN_workout_notes.sql` creates `workout_notes`,
      `note_conventions` and `note_blocks` with RLS, adds
      `note_parse` to the `coach_runs.mode` check, and stamps the ledger; `N`
      from `scripts/next-phase.sh`, claimed when the PR opens.
- [ ] All three tables are in `USER_DATA_TABLES` with their export keys; the account
      export and delete tests cover them.
- [ ] Generated types are regenerated and committed.
- [ ] Held: applied to production by hand before merge;
      `node scripts/prod-schema-check.mjs` exits 0 after.

### M2 — Grounding library
Delivers: R5, R6, R7, R8, R9, R11, R36, R37

- [ ] `src/lib/notes/` turns (note, positions, library, history) into session
      writes and flags, with no I/O and no model.
- [ ] A property test: for any note and any positions, every number in the
      output is a substring of the note at the position claimed.
- [ ] Each flag rule in R11 has a case that trips it and one that does not.
- [ ] Superset grouping from blank lines (R31's rule), with a no-blank-line note
      yielding none; M3 writes the groups and M5 shows them.
- [ ] Two set counts on one line multiply (R34's arithmetic); M3 supplies the
      conventions that make the model assign the second one.
- [ ] The "How many sets?" mark (R36): its trigger and each exemption; M3 saves
      the typed set and writes the answer through resolve, M5 shows the tap.
- [ ] Headings (R37): the rule's trigger and each thing that defeats it (a
      number on the line, a library match, one line under it, a line under it
      with no name of its own, not first in its group); a heading is not
      flagged and logs nothing. A lone block name yields the "Fill" flag
      (R40's rule); M3 supplies the block names and M5 the tap.
- [ ] Line identity: editing one line leaves the others' identity unchanged;
      renaming a header changes the identity of every line under it; two
      identical lines under one exercise are distinct.

### M3 — Parse API and its eval
Builds the server half of R2 (save), R16 (resolve), R33 (stating a meaning),
R35 (the list) and R38, R40, R41 and R42 (blocks); each is delivered, with its client half, by the iOS milestone
named below.
Delivers: R1, R3, R4, R10, R12, R13, R14, R27, R28, R29, R30, R34
- [ ] The three endpoints above, tested against a fake model client, including a
      model that returns garbage, one that times out, and a replayed request.
- [ ] Unflagged sets land in the session's logs; flagged sets land in no log
      table (asserted by reading every log table after a parse with flags).
- [ ] Session writes are extracted from the `workoutSessions.ts` handler into a
      service; the handler's existing tests pass unchanged.
- [ ] Two concurrent parse requests make one model call; a save during a parse
      discards that parse; a stale save is refused.
- [ ] Deleting the workout, cancelling the session and detaching an occurrence
      each leave the note as R30 says.
- [ ] A parse is given the athlete's conventions and records which it was
      given; resolve with a meaning re-reads one line, writes nothing until
      confirmed, then writes the sets and the convention; the 21st is refused.
- [ ] The block endpoints: save, rename, edit, delete; a name that is a library
      entry's or another block's is refused, as are the 51st block, a 21st line
      and a 61-character name. No model request ever carries a block.
- [ ] A missing key answers with the same error shape the coach uses; the key
      never appears in a response or a log line.
- [ ] The parse eval suite exists, built from Shane's notes, and the
      `eval-analyst` agent has run it on the chosen model and reported R27's two
      numbers.

### M4 — Note screen (iOS)
Delivers: R2, R19, R20, R21, R22, R32, R39
- [ ] The note screen: today's note, plan headers with last and year best,
      autosave to GRDB, the write queue carrying it, Finish in the top bar.
- [ ] Typing with the network off, force-quitting and relaunching shows the same
      text.
- [ ] The first-open line (R32). The tip files belong to the onboarding board
      (`docs/onboarding/MASTER.md`); this lane adds its line through that
      board's lane, not by editing `content.ts` or `tips/index.ts` itself.
- [ ] The block chip (R39): the cached block list, the prefix match, fill with
      its blank lines, one undo, Return untouched; all with the network off.
- [ ] Snapshot tests for a planned note, a blank note, a note with the
      keyboard up and a note with a chip showing.

### M5 — Review and flags (iOS)
Delivers: R15, R16, R17, R18, R23, R31, R33, R38, R40, R41
- [ ] The finished session shows structured sets with flagged lines marked, the
      resolve actions, and "Note".
- [ ] "What does this mean?" on a flagged line: the answer, the re-read shown
      for confirmation, and the convention named on lines read with one.
- [ ] A heading as its group's title, with "Save as", "Update" and "Fill" where
      R38, R41 and R40 offer them.
- [ ] The Coach tab's open-flags list, linking to the line; empty state when
      none.
- [ ] Past and future calendar entries open their note.

### M6 — Navigation and the switch (iOS)
Delivers: R24, R25, R26, R35, R42
- [ ] Tab bar and corner profile icon as R24; no Note tab without a key.
- [ ] The switch on the profile page; off, a finish makes one model call
      (asserted against the mock server's request log).
- [ ] The conventions list on the profile page, with edit and delete.
- [ ] The blocks list on the profile page, with rename, edit and delete.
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
- Blank-line groups are supersets, made the standard and explained at the
  outset (2026-12-15). R31 infers them; R32 is the explanation.
- A variant is a different exercise (2026-12-24): a typed name that adds words
  to a library name never resolves to it (R7).
- Typed names match with wiggle room: spacing and capitals, and reordered or
  partly dropped words, so "Overhead Press Single Arm" and "Single Overhead
  Press" are one exercise (2026-12-15). R7's three steps are this session's
  reading of that.
- Apex learns an athlete's shorthand (2026-12-16): R33 to R35. How it is
  captured, used and edited is this session's design.
- A group of lines can be saved under a name and filled into a later note by
  typing the name (2026-12-25). It fills while typing, on a tap of a chip, not
  on Return and not silently at Finish (2026-12-26). R37 to R42; how a block is
  created, matched, updated and listed is this session's design.
- iOS navigation: Note, Schedule, Coach, Analytics; profile in the corner.
- Every calendar entry is a note: past is the log, future is the plan.
- Coach comments may cost a separate call; an off switch on the profile page.
- Finish is top-right, with no confirmation; reopening the note undoes it.
- The look is Apex's own tokens, not a softer style.

This session's, where the requirements left room; each is Shane's to overturn:

- The model returns positions and code reads the digits (R5). A misread digit
  is impossible; a number given the wrong role is not, and is bounded by R7,
  R11 and R27.
- Code, not the model, decides which exercise a line belongs to (R7), and every
  would-be record waits for the athlete (R11). Both came from the review of this
  spec, after a case where "press 135x5" could land as an overhead-press PR.
- Flagged sets are written to no log table (R13), instead of a "needs review"
  column on set logs. No analytics path has to know to exclude them.
- Flags come from rules in code (R11), not from a confidence score the model
  reports.
- R11's record rule replaces an earlier 20%-over-best guess; M7's counts say
  whether it flags too much.
- No reuse of the W17 grammar: wrong language for the server, and one parser is
  the decision.
- iOS only; no web note screen in this feature.
- No new proactive coach surface: the existing summary and reflection cover
  comments, and R17 covers questions.

- R27's thresholds (98% of unflagged sets exactly right, no swapped pair).
- A convention is the athlete's own sentence, stored only after they confirm
  the reading it produced on a real line (R33). Apex infers none: a rule Apex
  wrote for the athlete and then applied to every later note would change their
  log without them (Article VII).
- A convention changes roles, not digits (R34): the model is told the sentence
  and still returns positions; multiplying set counts is code.
- A line read with a convention is not flagged (R34), or the feature would
  remove no taps. Open question 9 names the risk.
- A block is created from what the athlete already typed (a heading over a
  group, then one tap in the review), not by a mark in the note. Shane's first
  idea was quotes around the name; that is notation, costs a keyboard switch on
  iOS, and asks the athlete to know mid-workout that a group is worth keeping.
- A filled block is plain note text (R39). The numbers logged are the ones in
  the note when the athlete taps Finish, so no rule for "sets the athlete did
  not type" is needed, and R11 treats them as any others.
- A block is stored text and changes only on the athlete's tap (R41). Open
  question 12 holds the alternative.
- Headings are inferred in code (R37). Open question 13 names the misread.
- A stale save is refused, not merged (R28); the device keeps the text.
- Cancelling a session keeps the note's text (R30), because the note is the
  record; deleting the workout deletes it.

## Session log
- 2026-12-26 · Shane: a saved, nameable group of lines ("Hip Warmup") that a
  later note can call up; then, that it should fill while he types, on a tap.
  R37 to R42, a third table `note_blocks` in M1, and open questions 12 (update
  by tap or by last use) and 13 (inferring a heading). Filling at typing time
  replaced filling at Finish, which would have logged sets the note never
  showed. Not verified: that an iOS text view's accessory bar can carry the
  chip with the mono text view M4 plans, and that one undo can cover a
  programmatic insert. Neither corpus note has a heading, so R37's rule has not
  met real text.

- 2026-12-24 · Shane: a missing set count should be flagged. R36. Where it
  could bite, and how R36 is shaped against each: a note nobody reviews would
  lose the set if the mark held it, so the typed set is saved and the mark only
  asks; ramping sets and per-set lists would be marked on every line, so an
  exercise written as several sets is exempt; a hang or a run has no set count
  to forget; an athlete who never writes counts is not asked; one who always
  means a single set can say so once (R34). What remains is one tap on a true
  single among counted lines.

- 2026-12-24 · Shane labelled `corpus/note-02.md`: the calf raise is nine sets
  of 15 reps; the last four lines are 5 reps at the weight typed, with the set
  count forgotten; the hang is two sets, 2:30 at full weight then 5:30 at 70%.
  He ruled that a variant is its own exercise, so R7 step 3 lost its "entry's
  words inside the typed name" direction and open question 11 (variants) is
  closed. His forgotten set counts raised what Apex does about information a free-form
  note never asks for; see the entry above.

- 2026-12-21 · Shane supplied `corpus/note-02.md`. It writes `20 x 3` as reps × sets and
  `15 x 5` as weight × reps, where `3x12` is sets × reps. A rule ordering bare
  numbers by position was written and withdrawn the same day on the reviewer's
  evidence (it contradicted R6's own examples and needed a "logs weight" fact
  the library does not hold); R6 now states that code assumes no order, and
  open question 11 holds the decision. R7 step 3 now takes "typed words inside an
  entry" only when the entry is at most one word longer, after it matched
  "Wrist extensor" to a six-word stretch; with it goes
  "Offset ring" → "Offset Ring Pull Ups" in note 01, now a flag. Open question
  11 (variants) added. The set-count word changed between the two notes (`for
  3`, then `x 3`), which is the case for a model parser over a grammar.
- 2026-12-16 · Shane: include learning shorthand. Open question 9 became R33
  (capture on a flagged line, confirmed before it is stored), R34 (given to
  every parse; roles only; named in the review) and R35 (list, edit, delete,
  export). A second table, `note_conventions`, joins M1. The new question 9 is
  whether a convention may apply without a flag.
- 2026-12-15 · Shane: blank-line pairs are supersets, and `(3)` on line 7 is
  three back-to-back sets, three times (nine sets). Added R31, R32 and open
  question 9 (learning shorthand). A wrong superset changes no number, which is
  why R31 infers without asking.
- 2026-12-15 · Shane supplied the first real note (`corpus/note-01.md`). Its ten
  names were checked against his 101-entry library: 3 match on the same words, 5
  with R7's tolerant steps, 5 are flagged as new or variant. R6 gained `for 3`
  and per-set weights, R7 its matching steps, R11 the logged-fields rule, R15 the
  matched-name display.
- 2026-12-15 · Spec written from the design conversation; code checked at
  `5047a99b` for the data shapes, key path, model-run log and voice parser.
  Reviewed by the `reviewer` agent; its findings changed R3, R7, R11, R14, R27
  and added R28 to R30. Not verified: how the iOS tracker opens a session from
  the calendar (R23's entry point), what triggers the post-workout summary on
  iOS and whether a setting already governs it (R26), the iOS write queue's
  handling of a refused save (R28), whether a parse fits the API function's
  60-second limit, and the web's navigation.

## Learned

## Next brief
**M1 — Schema, once open questions 1 and 2 are answered.** Cut
`db/note-logging-m1` with `scripts/git-new.sh`. Write
`supabase/migrations/phaseN_workout_notes.sql` (`N` from
`scripts/next-phase.sh`): table `workout_notes` keyed `(user_id, event_id,
event_date)` with `raw_text text not null`, `text_version integer not null default 1`, `parse jsonb`, `parse_status text
not null default 'none'` checked against `none, pending, parsed, failed`,
`parsed_at`, `parse_model`, `prompt_version`, `created_at`, `updated_at`; and
table `note_conventions` keyed `(user_id, id)` with `body text not null` checked
at 200 characters, `example_line text`, `created_at`, `updated_at`; and table
`note_blocks` keyed `(user_id, id)` with `name text not null` checked at 60
characters, `name_key text not null` unique per `user_id`, `body text not null`
checked at 1,000 characters, `used_at`, `created_at`, `updated_at`; RLS
select and write for the owner, matching `workout_exercise_notes` (phase54) as
the model to copy; add `note_parse` to `coach_runs_mode_check` the way phase57
set it; last statement stamps `migration_ledger`
(`prod-schema-check.mjs --stamp <file>` prints it). Add all three tables to
`USER_DATA_TABLES` and `EXPORT_ORDER` in `api/_lib/handlers/account.ts` and
extend `api/__tests__/account.test.ts`. Run `npm run db:reset-local && npm run
db:types` and commit the types. The PR is held: Shane applies the migration to
production, `prod-schema-check.mjs` exits 0, then `shipit`. Check M1's boxes;
M1 delivers no requirement on its own, so `validation.md` does not change.
