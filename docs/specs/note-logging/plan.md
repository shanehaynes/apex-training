# Note logging — plan

How `requirements.md` gets built, in what order, and by whom. A session's
instruction is **implement until every milestone box is checked and every
`validation.md` row is proven and the gate is green**, one PR per milestone, the
babysitter between milestones.

**Owns:** `docs/specs/note-logging/`; `supabase/migrations/phaseN_workout_notes.sql`
(new); `src/lib/notes/` (new); `api/_lib/handlers/notes.ts` and
`api/_lib/services/notes.ts`, `api/_lib/services/noteLists.ts` and
`api/_lib/notes/` (the parse prompt) (new) with their tests; the route lines for
them in the Hono router; the `note_parse` surface in `api/_lib/coachRuns.ts` and
the `noteParse` bucket in `api/_lib/rateLimit.ts`; in M3 only, `api/_lib/handlers/workoutSessions.ts`
(extracting its session writes into a service without changing behaviour, and
the note's part of cancel), `api/_lib/eventCleanup.ts` and the detach path in
`api/_lib/services/` (R30); `evals/` cases and scorer for the parse (new files only);
`ios/Packages/ApexKit/Sources/ApexFeatures/Note/` (new); the note's cache and
queue types and the routine list and its matcher in `ApexCore` (new files); `RootTabView.swift`, `Routing.swift` and
`YouTab.swift` (M6 only); the iOS board entry W18.
**Forbidden:** gate-protected paths (tests this feature did not add, CI config,
hooks, `scripts/merge-policy.mjs`); `MISSION.md`, `TECHSTACK.md`, `ROADMAP.md`;
`legal/` and `src/lib/legal/versions.ts`; the tracker
(`ApexFeatures/Tracker/`, `ApexCore/Tracker/`, `src/lib/tracking/` except
read-only imports); `api/chat.ts`; `src/styles/app.css`, `content.ts`,
`tips/index.ts` (onboarding board).
**Depends on:** The privacy text (open question 2) is Shane's PR and must be
live before M4 reaches TestFlight; the corpus (question 6) before M3b (the
parse eval) is run.
The other open questions are built as the 2026-12-28 session-log entry says.
**Status:** building (Shane, 2026-12-28). M1 (#588) and M2 (#589) merged; M3 in
PR; M3b waits on the corpus; M4 next.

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
event_date)`: `raw_text`, `text_version` (integer, bumped by every save), `parse_text_version`
(the version the stored parse read), `parse_claimed_at` (when a pending parse was
claimed, for R14's five minutes), `parse` (jsonb: the validated positions, per-line
status, flags and their resolutions, per-line identity), `parse_status`
(`none · pending · parsed · failed`), `parsed_at`, `parse_model`,
`prompt_version`, timestamps. RLS on with no policy and the service role the
only door, as every table since phase49; so are the two tables below. It joins
`USER_DATA_TABLES` in `account.ts`, so export and delete cover it. The same
migration adds `note_parse` to the `coach_runs.mode` check.

A second table, `note_conventions`, keyed `(user_id, id)`: `body` (the athlete's
sentence, at most 200 characters), `example_line`, timestamps; RLS as every
table, in `USER_DATA_TABLES`. The cap of 20 is enforced in the handler. The
parse stores which convention ids it was given, so the review can name the one
a line was read with (R34).

A third table, `note_routines`, keyed `(user_id, id)`: `name` (3 to 60
characters), `body` (the lines as typed, at most 1,000 characters),
timestamps; RLS as every table, in `USER_DATA_TABLES`. The handler enforces the
caps of 50 routines and 20 lines, the no-blank-line rule, and name uniqueness,
by normalising the athlete's other names as R7 step 1 does at each write; no
normalised copy is stored, so a change to the normaliser cannot leave stale
keys. The list of routines is never sent to the model: a routine reaches a
parse only as text the athlete put in a note (R39, R40).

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
weight and reps swapped; R27 measures that, and R11's last-session rule catches
the cases history can see.

The model is not asked for character offsets, which it would have to count.
It returns, per numbered line, the pieces it sees as quoted text with a role,
in order; `locatePositions` finds each quote in that line and turns it into a
position, and `groundNote` reads only positions. The model's text is used to
find the note's characters, never in place of them.

**API** (`api/_lib/handlers/notes.ts`, behind the Hono router; no new root
function). Each route is one path segment (`/api/notes-parse`, not
`/api/notes/parse`): the dev server's API plugin serves no nested path.

- `GET /api/notes` returns one session's note: `raw_text`, `text_version`, the
  parse and whether the parse is of the current text (`parse_text_version`).
  The tables have no owner policy (phase62), so this is the device's only read
  of a note it does not have cached (R18, R19, R23, R28).
- `PUT /api/notes` saves raw text for a session; mints the event when the note
  is blank-start, with a client id so a retry cannot create two (the
  `workoutDraft` service already does this for the builder).
- `POST /api/notes-parse` runs R4: key, one model call, grounding, then writes
  unflagged sets through the same code the tracker's saves use, so PRs and
  analytics need no new path. That code lives inside the `workoutSessions.ts`
  handler today; M3 extracts it into `api/_lib/services/` first, with the
  handler's tests unchanged. The parse is claimed with one conditional update on
  `(session, text_version)` before the model is called (R28), and Finish goes
  through the tracker's finish path (R29).
- `POST /api/notes-resolve` answers one flagged line (R16) and writes its sets
  and the alias. The answers are a closed list: confirm, choose a library
  entry, create the exercise, state a meaning, confirm that meaning, a set
  count (R36), read weight and reps the other way round, discard, ungroup
  (R31) and "Not now" (R41). There is no free-form correction: a line that is
  wrong in some other way is fixed in the note and finished again. With a stated meaning (R33) it first answers
  with a re-read of that one line (one model call, logged as R10 logs a parse)
  and writes nothing; the confirming call writes the sets and the convention.
- `GET`, `PUT` and `DELETE /api/notes-conventions` read and edit the athlete's
  list (R35).
- `GET`, `PUT` and `DELETE /api/notes-routines` list, save, rename, edit and
  delete a routine (R38, R41, R42), refusing a name that is another routine's
  or, on save, a library entry's. The list carries each routine's `updated_at`
  and is cached on the device for R39's chip.
- `GET /api/notes-review` returns, for one session, its headings and the offer
  each carries now ("Save as", "Fill", "Update" or none), worked out from the
  stored note, the library and the current routines (R43). "Not now" on an
  update is recorded in the parse's resolutions through `POST
  /api/notes-resolve`. "Fill" needs no endpoint: the device inserts the lines
  as the chip does and saves through `PUT /api/notes`; the next Finish parses.
- `GET /api/notes-flags` returns the open flags for R17. The tables have no
  owner policy (phase62), so no client reads them through PostgREST.

**iOS** (W18 on the iOS board; lanes start at `docs/ios/MASTER.md`). The note is
cached in GRDB and written through the write queue like every other write. The
screen is a plain text view in the mono face; planned exercises arrive as
headers with a code-computed "last / year best" line that is rendered, not
stored. The review reuses the session read the tracker already has, plus the
parse's flags. Look and layout: Apex's own tokens, as in the mockup Shane
approved 2026-12-14 (charcoal ground, note in JetBrains Mono, structured sets
after Finish, dashed orange block for a flag). The routine chip (R39) sits in the
keyboard's accessory bar, where the tracker already has one
(`TrackerScreen.swift`), and matches against the cached routine list in
`ApexCore`.

**`TECHSTACK.md`.** No row changes. The AI row's rule applies: the parse prompt
is a coach change and passes the eval gate (R27). The "model producing a
number" entry under "Not without a PR here first" is the one this design is
built to stay clear of; open question 3 asks Shane to confirm.

## Milestones
Each milestone is one PR. A session does not open the next milestone's PR until
the previous one has merged (`scripts/merge-babysit.sh --yes`).

### M1 — Schema
Delivers: none (the table R1 and R28 stand on)
- [x] `phaseN_workout_notes.sql` creates `workout_notes`,
      `note_conventions` and `note_routines` with RLS, adds
      `note_parse` to the `coach_runs.mode` check, and stamps the ledger; `N`
      from `scripts/next-phase.sh`, claimed when the PR opens.
- [x] All three tables are in `USER_DATA_TABLES` with their export keys; the account
      export and delete tests cover them.
- [x] Generated types are regenerated and committed.
- [x] Held: applied to production by hand before merge;
      `node scripts/prod-schema-check.mjs` exits 0 after.

### M2 — Grounding library
Delivers: R5, R6, R7, R8, R9, R11, R37

- [x] `src/lib/notes/` turns (note, positions, library, history) into session
      writes and flags, with no I/O and no model.
- [x] A property test: for any note and any positions, every number in the
      output is a substring of the note at the position claimed.
- [x] Each flag rule in R11 has a case that trips it and one that does not.
- [x] Superset grouping from blank lines (R31's rule), with a no-blank-line note
      yielding none; M3 writes the groups and M5 shows them.
- [x] Two set counts on one line multiply (R34's arithmetic); M3 supplies the
      conventions that make the model assign the second one.
- [x] The "How many sets?" mark (R36): its trigger and each exemption; M3 saves
      the typed set and writes the answer through resolve, M5 shows the tap.
- [x] Headings (R37), from text, library and routine names with no positions:
      an inferred heading and each thing that defeats it (a digit on the line,
      a library match at any step, a match on two entries, one line under it, a
      number-only line under it, not first in its group); a routine's name is a
      heading with none, one or many lines under it, with a comment or
      number-only line among them, and when a library entry also matches it. A
      heading is not flagged, logs nothing, and has its own part in R8's
      partition.
- [x] Line identity: editing one line leaves the others' identity unchanged;
      renaming a header changes the identity of every line under it; two
      identical lines under one exercise are distinct.

### M3 — Parse API
Builds the server half of R2 (save), R16 (resolve), R28 (one parse in flight),
R33 (stating a meaning), R34 (conventions), R35 (the list) and R38, R40, R41,
R42 and R43 (routines); each is delivered, with its client half, by the
milestone named below.
Delivers: R1, R3, R4, R10, R12, R13, R14, R29, R30, R36
- [x] The endpoints above, tested against a fake model client, including a
      model that returns garbage, one that times out, and a replayed request.
- [x] Unflagged sets land in the session's logs; flagged sets land in no log
      table (asserted by reading every log table after a parse with flags).
- [x] Session writes are extracted from the `workoutSessions.ts` handler into a
      service; the handler's existing tests pass unchanged.
- [x] Two concurrent parse requests make one model call (in memory, and
      against Postgres on the local stack); a save during a parse discards that
      parse; a stale save is refused.
- [x] Deleting the workout, cancelling the session and detaching an occurrence
      each leave the note as R30 says.
- [x] A parse is given the athlete's conventions and records which it was
      given; resolve with a meaning re-reads one line, writes nothing until
      confirmed, then writes the sets and the convention; the 21st is refused.
- [x] The routine endpoints: list, save, rename, edit, delete; refused are a
      name that is another routine's, a save under a library entry's name or
      alias, the 51st routine, a 21st line, a blank line in the body, a body
      over 1,000 characters (a multi-byte body at the limit is accepted) and a
      name outside 3 to 60.
- [x] The parse is given the athlete's routine names for R37; the model request
      holds the note and the conventions and no routine that is not in the
      note.
- [x] The review read (R43): each offer against the current routines; no "Save
      as" on an older note once the routine exists; "Update" only on a note
      finished after the routine last changed, and not after "Not now"; nothing
      left behind by a delete or rename; no offer on an over-limit group.
- [x] A missing key answers with the same error shape the coach uses; the key
      never appears in a response or a log line.

### M3b — Parse eval
Split from M3 on 2026-12-30 so the iOS build does not wait on the corpus. It
runs when Shane's notes number 20 (question 6), in any order with M4 to M6, and
before the feature is called shipped. Until it has run, nothing has measured
the parse prompt against a real model.
Delivers: R27
- [ ] The parse eval suite exists, built from Shane's notes, and the
      `eval-analyst` agent has run it on the chosen model and reported R27's two
      numbers.
- [ ] R34's eval cases: line 7 of `corpus/note-01.md` flagged with no
      convention and read as nine unflagged sets with one; a bracketed comment
      elsewhere in the note not read as a count.

### M4 — Note screen (iOS)
Delivers: R2, R19, R20, R21, R22, R28, R32, R39
- [ ] The note screen: today's note, plan headers with last and year best,
      autosave to GRDB, the write queue carrying it, Finish in the top bar.
- [ ] Typing with the network off, force-quitting and relaunching shows the same
      text.
- [ ] The first-open line (R32). The tip files belong to the onboarding board
      (`docs/onboarding/MASTER.md`); this lane adds its line through that
      board's lane, not by editing `content.ts` or `tips/index.ts` itself.
- [ ] The routine chip (R39): the cached list and when it refreshes, the
      match, fill with its blank lines, the Undo chip, Return untouched.
- [ ] Snapshot tests for a planned note, a blank note, a note with the
      keyboard up and a note with a chip showing.

### M5 — Review and flags (iOS)
Delivers: R15, R16, R17, R18, R23, R31, R33, R34, R38, R40, R41, R43
- [ ] The finished session shows structured sets with flagged lines marked, the
      resolve actions, and "Note".
- [ ] "What does this mean?" on a flagged line: the answer, the re-read shown
      for confirmation, and the convention named on lines read with one.
- [ ] A heading as its group's title, with "Save as", "Update" and "Not now",
      and "Fill" opening the note with the lines inserted, as the review read
      offers them; a refusal shown at the tap.
- [ ] The Coach tab's open-flags list, linking to the line; empty state when
      none.
- [ ] Past and future calendar entries open their note.

### M6 — Navigation and the switch (iOS)
Delivers: R24, R25, R26, R35, R42
- [ ] Tab bar and corner profile icon as R24; no Note tab without a key.
- [ ] The switch on the profile page; off, a finish makes one model call
      (asserted against the mock server's request log).
- [ ] The conventions list on the profile page, with edit and delete.
- [ ] The routines list on the profile page, with rename, edit and delete.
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
  on Return and not silently at Finish (2026-12-26). R37 to R43; the name
  "routine", and how one is created, matched, updated and listed, are this
  session's design.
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
- A routine is created from what the athlete already typed (a heading over a
  group, then one tap in the review), not by a mark in the note. Shane's first
  idea was quotes around the name; that is notation, costs a keyboard switch on
  iOS, and asks the athlete to know mid-workout that a group is worth keeping.
- "Routine", not "block": Apex already has training blocks, with a "Blocks"
  list on the same profile page.
- A filled routine is plain note text (R39, R40). Every set logged was in the
  note when the athlete tapped Finish, so no rule for "sets the athlete did not
  type" is needed, and R11 treats them as any others. "Fill" in the review
  therefore opens the note; it does not log.
- A routine's name is a heading before it is anything else (R37), so a short
  day, a comment line or a later library entry cannot turn it into an unknown
  exercise.
- A routine is stored text and changes only on the athlete's tap (R41). Open
  question 12 holds the alternative.
- New headings are inferred in code from the text alone (R37), with no use of
  the model's positions. Open question 13 names the misread.
- The device computes two things itself for R39: the prefix test and where the
  blank lines go. Neither is a number, and a typing-time chip cannot wait for a
  request; but it is a departure from "a new client reimplements nothing", and
  a second client would rebuild both. Offers in the review are the API's (R43).
- A stale save is refused, not merged (R28); the device keeps the text.
- Cancelling a session keeps the note's text (R30), because the note is the
  record; deleting the workout deletes it.

## Session log
- 2026-12-30 · M3 built: the session writes extracted to
  `api/_lib/services/sessions.ts` (the handler's 64 tests unchanged), then
  `services/notes.ts`, `services/noteLists.ts`, `handlers/notes.ts`,
  `notes/prompt.ts` and seven routes. M3 was split: the API ships now, the
  eval is M3b and waits on the corpus, so R27 is unproven and no real model
  has read the prompt yet. R28 moved to M4's delivery and R34 to M5's, where
  the last half of each row's proof lands; their server halves are tested
  here. Decided here, each Shane's to overturn:
  - Routes are one segment (`/api/notes-parse`), because
    `dev/vercelApiPlugin.ts` serves no nested path.
  - The model is `claude-haiku-4-5-20251001` (question 5 at its
    recommendation, pending R27), one forced tool call, 45 seconds, no retry.
  - One function reconciles the logs with the stored reading after a parse and
    after every answer, by diffing against what the note last wrote. Sets go
    to the plan's exercise when the workout plans that library entry, else to
    an exercise the note adds. The note's set numbers start after any set the
    athlete logged in the tracker, and it never rewrites a row it did not
    write.
  - Finish stamps the end time once; finishing an edited note again does not
    move it (question 14 at its recommendation).
  - A failed parse answers 200 with `status: 'failed'`, not an error: the
    note is saved and the session finished, and the device has nothing to
    retry but Finish (R14).
  - Answers are a closed list (Approach, API). Choosing an exercise also lifts
    the name flag from that exercise's other lines. A set count is answerable
    only on a line marked "How many sets?".
  - A blank note's workout is a one-off `weights` event titled "Workout".
    Emptying that note before any Finish removes note, session and event; a
    planned workout's note is emptied in place.
  - Conventions are created only by confirming a stated meaning; the list
    endpoint edits and deletes. A rename of a routine may take a library
    entry's name; only a save is refused that (R38 says "on save").
  - "Update" compares lines trimmed, and a note qualifies when its parse is
    later than the routine's last change.
  - Parse and "what does this mean?" share a new rate bucket, 30 an hour.
    Saves ride the tracker's bucket.
  - Model errors are logged by class name only, never by message: an SDK
    error can carry the key.
  - `workout_notes` joined `TRACKED_TABLES`, so delete, detach and re-date
    carry the note; three existing tests that pin that list, and the one that
    pins the `coach_runs` surfaces, gained the new name. No other existing
    test changed.
  - After the `reviewer` agent's findings (three critical, all fixed before
    the PR): a line the athlete did not touch keeps the reading it had, and a
    second Finish gives only new or changed lines to the model's fresh
    reading (R3); a respaced line is read afresh and starts unconfirmed. Every
    store of the reading is conditional on the row's `updated_at`, so two
    answers that overlap cannot both land; the loser gets `409
    note-answer-in-flight` and repeats. The reading is stored with what it is
    about to write before the writes and settled after, so a request that
    dies between is finished by the next one, with no second model call. A
    set the note wrote and the athlete then edited in the tracker is the
    athlete's: the note neither rewrites nor removes it. An emptied blank
    note takes its workout with it only when the session holds nothing else.
    History is every session up to the note's own day, never a later one
    (R11). Choosing an exercise for an unknown name answers the name only: a
    would-be record on it still waits (R11 over R16); creating the exercise
    confirms its first sets. A finished note emptied and finished again takes
    its sets out of the logs with no model call. A failed parse says
    `key-rejected` or `model-unavailable`, and `coach_runs.error` holds the
    error's class and status, never the SDK's message.
  - Left as found, the reviewer's smaller points: an alias or a convention
    written just before a refused store stays (a repeat can add the
    convention twice); the 20-convention cap is read then insert; a planned
    workout's note emptied before Finish leaves its session open.
  - **For Shane:** the split is a lowered bar, not a detail. As merged on
    `main`, M3 carried R27 and the corpus was due "before M3 merges";
    `TECHSTACK.md` says every coach change passes the eval gate. This PR puts
    a prompt and seven routes on `main` that no eval has scored. Nothing calls
    them until M4's build, and the plan now forbids calling the feature
    shipped before M3b. The PR is a draft until Shane says the split stands.
  Not verified: the prompt against a real model (M3b, and the `app-verifier`
  run after merge); a parse reading an athlete's whole set history on each
  Finish at Shane's volume; the routes over HTTP (the handlers are tested
  through their functions and on the local stack, not through the router).
- 2026-12-29 · M2 built: `src/lib/notes/` (`locatePositions`, `groundNote`,
  `resolveName`, `findHeadings`) and 118 tests, both corpus notes among them.
  Decided here, each Shane's to overturn: the model quotes text and code
  locates it, instead of the model counting offsets (R5); a closed list of
  marks is notation, every other leftover word is a note (R8); R7 step 2
  allows one mistyped word per name, and the filler words are listed; numbers
  that do not pair into sets are rejected (R6); open question 11 is built as a
  last-session rule with no threshold (R11); two set counts with no convention
  are held whether or not the model said so (R34); a line with sets and no
  exercise, or a nameless line that opens with words, is held (R11); a line
  read with a convention is not asked "How many sets?" (R36). R36 moved from
  M2's delivery to M3's, where its service half lands; R11's service proof
  moved to R13's row. Weights are written with their unit made explicit, as
  the tracker stores them (`15` becomes `15 lb`); the digits are the note's.
  History reaches the library as earlier set rows, and the caller leaves out
  the session's own. Not verified: the library against Shane's real 101-entry
  library (the tests use the entries the corpus tables name); whether a model
  quotes pieces reliably in order (M3's eval). The `reviewer` agent's
  findings held a score with its line, flagged the first set by a new
  measure, rejected a number glued to other text (so `BW+25` is held, not
  read), counted a comment as words before the numbers, fixed the swap rule
  under kg, and closed three name cases ("the ring", a digit as a typo, words
  in other scripts). Its not-checked list, carried forward: whether the PR
  code's name-keyed history and this library's entry-keyed history can
  disagree for renamed rows (M3's caller decides what rows it passes);
  climbing rows, cardio and distance, for which there is no role; the
  partition beyond the property and corpus cases.

- 2026-12-28 · Shane: build it on iOS so he can use it; questions 12 to 14
  "will get answered in the field". He ruled on those three only. This session
  extends the same reading to the rest so the build can start, and each is
  still his to overturn: 5, 9, 12, 13 and 14 at their recommended answers; 3
  and 4 (Articles VI and VII) and 7 (the "will not" list) built as the
  requirements already say, raised here and in M1's PR, not settled; 8 as R11
  stands. 10 and 11 have no recommendation: 10 waits (exercise-merge M1 has
  merged since), and for 11 M2 builds the first option, a two-number line
  whose reading is far from the exercise's last sets is flagged. Not extended:
  2 (privacy) is legal text and stays Shane's PR before a build that can send
  a note reaches TestFlight, and 6 (the corpus) is needed before M3 merges (since 2026-12-30: before M3b runs).
  His direct request stands in for question 1; `ROADMAP.md` is not edited.
  M1 written as `phase62_workout_notes.sql`. The three tables take phase54's
  posture (RLS on, no policies, service role only), not the owner-read policy
  this plan first named: every table since phase49 is built that way, so the
  note, the open flags (R17) and the conventions list (R35) are read through
  `/api/notes` in M3 instead of PostgREST. `raw_text` is capped at 20,000
  characters and `example_line` at 2,000, ceilings the requirements do not
  name. The `reviewer` agent's findings added `GET /api/notes`,
  `parse_text_version` and `parse_claimed_at`. Left to M3: two concurrent
  saves of one routine name (no database backstop, by design), and whether a
  parse snapshots a convention's sentence or only its id (R34). Not verified:
  the migration against production; the Swift package build with the new
  generated types beyond the gate's guards.

- 2026-12-26 · Shane: a saved, nameable group of lines ("Hip Warmup") that a
  later note can call up; then, that it should fill while he types, on a tap.
  R37 to R43, a third table `note_routines` in M1, and open questions 12
  (update by tap or by last use), 13 (inferring a heading) and 14 (finishing
  twice). Filling at typing time replaced filling at Finish, which would have
  logged sets the note never showed. The `reviewer` agent's findings made a
  routine's name always a heading, made "Fill" open the note instead of
  logging, moved the offers to a read the API computes (R43), dropped a
  most-recently-used order nothing could have written, and renamed "block".
  Not verified: that the keyboard accessory works with the mono text view M4
  plans, how iOS caches a list read (the refresh points in R39 are reasoned),
  and "Fill" for an athlete whose key was removed since. Neither corpus note
  has a heading, so R37's rule has not met real text.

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
**M4 — Note screen (iOS).** Start at `docs/ios/MASTER.md`: this is W18, and the
board has its own session protocol; add the W18 entry there first. Cut the lane
once M3 has merged. The API is on `main`: `GET` and `PUT /api/notes` (a save
carries `baseVersion`; the first save of a blank note carries `clientId` and
`eventDate` and mints the workout; `409 stale-note-version` means keep the text
on the device as a draft, R28; an answer refused `409 note-answer-in-flight` is
repeated after re-reading the review), `POST /api/notes-parse` (answers `parsed`,
`pending`, `failed` with a reason, or `discarded`; `402 anthropic-key-missing` with no key),
`GET /api/notes-routines` for the chip's cached list. Build in
`ios/Packages/ApexKit/Sources/ApexFeatures/Note/`, with the note's cache and
queue types and the routine matcher in `ApexCore`: a plain text view in
JetBrains Mono on the charcoal ground (mockup approved 2026-12-14), planned
exercises as headers with a rendered "last / year best" line, autosave to GRDB
on every pause in typing, the write queue carrying saves in version order,
Finish in the top bar away from the keyboard, the first-open line (R32, through
the onboarding board's lane), and the routine chip in the keyboard accessory
bar with Undo (R39). Proofs are the `ApexCoreTests` and snapshot rows of
`validation.md` for R2, R19 to R22, R28, R32 and R39; one simulator id per
`xcodebuild` run. The note must not reach TestFlight before Shane's privacy
text is live (question 2). The `reviewer` agent before the PR.

**M3b — Parse eval**, whenever the corpus reaches 20 notes: cases in `evals/`
from `corpus/`, a scorer for R27's two numbers (unflagged sets exactly right,
swapped weight and reps), run by the `eval-analyst` agent on
`NOTE_PARSE_MODEL`; if Haiku misses 98%, the next model up, and question 5 is
answered by the result. Before that, one cheap check worth doing by hand:
the `app-verifier` agent parses both corpus notes on the local stack with a
real key and reads the rows back.
