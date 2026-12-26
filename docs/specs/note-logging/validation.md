# Note logging — validation

How each requirement is proven. Written before the code, with the requirements,
so the proof is decided before anyone is tempted to fit it to the result.

## Gate
`npm run agent:check` on every commit (the Stop hook enforces it).

## Requirement proofs

| Req | Proof | Kind | Status |
|---|---|---|---|
| R1 | `api/__tests__/account.test.ts`: export returns `workout_notes.raw_text` byte-for-byte, delete removes the row; `notes` service test: a parse leaves `raw_text` unchanged | integration | not proven |
| R2 | Service test: `PUT /api/notes` twice with one client id yields one event and the latest text. `ApexCoreTests`: note written offline is queued, survives a store reopen, and drains | integration · unit | not proven |
| R3 | Service tests: editing one line keeps the others' structure and confirmations and replaces that line's sets; deleting a line removes its log rows; renaming a header moves its lines to the new exercise unconfirmed; two identical lines keep separate confirmations | integration | not proven |
| R4 | Handler test with a fake client: one model call per parse, made with the key from `getAnthropicKey`; no key in any response body or log line. `grep` proof: no Anthropic host in `ios/` or `src/` | integration · check | not proven |
| R5 | `src/lib/notes` property test: every number in the output equals the note's substring at its claimed position; out-of-bounds, overlapping and non-numeric positions are rejected per line | unit | not proven |
| R6 | `src/lib/notes` cases: `40 3x12` → three sets of 12 at 40; `185x5, 5, 5` → three sets at 185; `65s x 8 8 6` → three sets at 65; `65x5 for 3`, `20 for 3` and `100/120/120 x 5 for 3` as `corpus/note-01.md` reads them; `50 x 5 x 3`, `100 x 5 x 2` and `2:30` as `corpus/note-02.md` reads them | unit | not proven |
| R7 | `src/lib/notes` cases: each matching step resolves its example and stops at the first unique entry (same words reordered; "Landline" for "Landmine"; "Single Overhead Press" for "Overhead Press Single Arm"); "Goblet held Bulgarian split squat" is flagged against a library holding "Bulgarian Split Squats", with "New exercise" offered first; "ring" and "press" alone are flagged whatever the library holds; "Offset ring", "Zercher Bulgarian" and "Wrist extensor" are flagged; two entries at step 1 flag the line even when a later step would be unique; step 2 accepts a wrong, a missing and an extra letter and refuses a four-letter typed word; the names of `corpus/note-01.md` and `corpus/note-02.md` resolve as their tables say; a model-proposed entry whose name and aliases do not match the typed text leaves the line flagged with the proposal as a suggestion ("press" proposed as overhead press is not written) | unit | not proven |
| R8 | `src/lib/notes` property test: the note's characters are partitioned among exercise names, numbers, notes and whitespace, with none unaccounted for | unit | not proven |
| R9 | `src/lib/notes` case: a note ending in a time writes `score_type` and `score_time_seconds`; rounds and reps likewise | unit | not proven |
| R10 | Handler test: one `coach_runs` row with `mode = 'note_parse'`, model and prompt version; the rate limit answers 429 past its cap | integration | not proven |
| R11 | `src/lib/notes` cases: one tripping and one non-tripping case per rule (unresolved exercise, orphan number, rejected position, model-marked ambiguity, a weight on a reps-only exercise,  a set that would be a record, an exercise with no history). Service test: after any parse, the PR computation returns the same records as before it | unit · integration | not proven |
| R12 | Service test: after a parse, unflagged sets are in `workout_set_logs` and the analytics read's totals include them | integration | not proven |
| R13 | Service test: after a parse with flags, no flagged set appears in `workout_set_logs`, `workout_cardio_logs` or the session scores; they appear after resolve | integration | not proven |
| R14 | Service test: model timeout and garbage output both leave the session with its note, `parse_status = 'failed'`, no log rows; a `pending` row older than five minutes is parsed again; a later parse succeeds | integration | not proven |
| R15 | iOS snapshot of a finished session with one flag: all exercises present, one marked, and a tolerantly matched name shown with its library name | screenshot | not proven |
| R16 | Service test: resolve to an existing entry and to a new one each write the sets and add the alias; a second note using that name parses with no flag. iOS UI test taps the resolve action | integration · e2e | not proven |
| R17 | iOS snapshot of the Coach tab with two open flags and with none; `grep` proof that the feature registers no notification and sets no badge | screenshot · check | not proven |
| R18 | iOS UI test: "Note" from the review shows the raw text | e2e | not proven |
| R19 | iOS UI test: launching to the Note tab shows today's planned note, or a blank one, with the text view focused | e2e | not proven |
| R20 | API test: last session and year best per planned exercise equal the values the tracker's existing read returns. `ApexCoreTests`: header lines are absent from the text handed to the write queue. Snapshot of a planned note | integration · unit · screenshot | not proven |
| R21 | Eval case and `src/lib/notes` case: an unplanned exercise typed with no marker becomes its own exercise | unit · eval | not proven |
| R22 | Snapshot with the keyboard up: Finish in the top bar. UI test: Finish presents no alert | screenshot · e2e | not proven |
| R23 | iOS UI test: a past note-logged entry and a future planned entry each open their note from Schedule | e2e | not proven |
| R24 | iOS snapshot of the tab bar and corner icon with a key; UI test reaches the profile from each tab | screenshot · e2e | not proven |
| R25 | iOS UI test as a keyless athlete: no Note tab, tracker logs a set as before; the existing smoke test unchanged | e2e | not proven |
| R26 | iOS UI test with the switch off against the mock server: one model request recorded at Finish | e2e | not proven |
| R27 | Parse eval suite run by the `eval-analyst` agent on the shipping model: unflagged sets exactly right ≥ 98% of all unflagged sets, swapped weight and reps = 0; the run's result file committed with the PR | eval | not proven |
| R28 | Service tests: two concurrent parse requests record one model call and one `coach_runs` row; a save landing mid-parse leaves the parse unstored; a save with an old version is refused. `ApexCoreTests`: a refused save stays in the device as a draft | integration · unit | not proven |
| R29 | Service test: Finish on a note stamps `finished_at` and duration and writes the completion the analytics read uses; an unfinished note is returned as the open session; a note emptied before Finish leaves no event | integration | not proven |
| R30 | Service tests: event delete removes the note; tracker cancel keeps `raw_text` and clears the parse; detach re-keys the note with its logs; open-flags read returns nothing for a deleted workout | integration | not proven |
| R31 | `src/lib/notes` cases: `corpus/note-01.md` yields four supersets of two and two single exercises, and `corpus/note-02.md` three of two, one of four and two singles; a note with no blank lines yields none. Service test: ungroup removes the grouping and leaves every set row unchanged. iOS snapshot of a grouped review | unit · integration · screenshot | not proven |
| R32 | iOS UI test: the line shows on first open, not on the second; dismissing it persists | e2e | not proven |
| R33 | Service tests: resolve with a meaning returns a re-read and writes no log row and no convention; the confirming call writes the sets and one convention with the line as its example; a plain correction with no meaning stores no convention. iOS UI test: answer, see the re-read, confirm | integration · e2e | not proven |
| R34 | `src/lib/notes` case: two set counts on one line multiply (`10x10 (3) for 3` → nine sets of 10 at 10) and every digit still comes from the note. Handler test: the model request carries the athlete's conventions and the parse records their ids. Eval cases: line 7 of `corpus/note-01.md` is flagged with no convention and read as nine unflagged sets with one; a bracketed comment elsewhere in the same note is not read as a count. iOS snapshot: the convention named on the line | unit · integration · eval · screenshot | not proven |
| R36 | `src/lib/notes` cases: `corpus/note-02.md` marks lines 9 to 12 and no other; a note with no set count anywhere marks none; `185x5, 5, 5`, a weight per set, two lines of one exercise, a duration and a score are not marked; a convention "no count means one set" marks none. Service tests: the typed set is in `workout_set_logs` before any answer; answering 3 leaves three identical sets; the open-flags read lists the mark | unit · integration | not proven |
| R35 | Service tests: edit and delete change the list and no set row; the 21st convention and a 201-character one are refused; a parse after a delete is not given it. `account.test.ts`: export returns the conventions, delete removes them. iOS UI test: edit and delete from the profile page | integration · e2e | not proven |
| R37 | `src/lib/notes` cases: an unknown numberless line over two exercise lines is a heading, is not flagged and yields no set; the same line is not a heading with a number on it, when it resolves to a library entry, with one line under it, with a numbers-only line under it, or when it is not first in its group; the group under a heading is one superset | unit | not proven |
| R38 | Service tests: saving stores the heading and the lines byte for byte; a name that is a library entry's name or alias, or another block's by R7 step 1, is refused; the 51st block, a 21st line, 1,001 characters and a 61-character name are refused; a parse with a headed group writes no block. iOS UI test: "Save as" shows on an unsaved headed group, not on a saved one, and one tap saves | integration · e2e | not proven |
| R39 | `ApexCoreTests`: the match needs three characters, the whole line and a name prefix, ignores case and spacing, returns at most three, most recently used first; fill adds a blank line only where one is missing. iOS UI tests with the network off: type three letters, tap the chip, the lines appear; undo restores the typed line; Return adds a line and fills nothing; the mock server's request log shows no call during typing or fill. Snapshot of the chip | unit · e2e · screenshot | not proven |
| R40 | `src/lib/notes` cases: a lone block name is flagged "Fill"; the same name with a line under it, or a name of no block, is not. Service tests: after Finish no log row and no character of the block is in the note; the fill save inserts the block's lines and the next parse writes their sets; the open-flags read returns the flag before and nothing after | unit · integration | not proven |
| R41 | Service tests: a finished note whose headed group differs from the block yields the offer and leaves the block unchanged; accepting replaces the block's lines; an identical group yields no offer; after an update an earlier note's text and set rows are unchanged | integration | not proven |
| R42 | Service tests: rename, edit and delete change the block and no `workout_notes` or set row. `account.test.ts`: export returns the blocks, delete removes them. iOS UI test: rename, edit and delete from the profile page | integration · e2e | not proven |

## Beyond the gate
- **The parse eval (R27)** spends model tokens and is not part of
  `agent:check`. The `eval-analyst` agent runs it before M3 ships and after any
  change to the parse prompt or model.
- **Production schema (M1).** Shane applies the migration; a session runs
  `node scripts/prod-schema-check.mjs` before and after.
- **Privacy text.** Shane's PR to `legal/` must be live before M4's build
  reaches TestFlight. No session can prove or land this.
- **Live-stack check.** After M3, the `app-verifier` agent parses one note
  against the local stack with a real key and reads the rows back.
- **Device run (M7).** Shane, three real sessions on TestFlight, with the
  counts `plan.md` names. The record rule in R11 and the thresholds in R27 are
  revisited against those counts.

## Done means
Every milestone box in `plan.md` checked, every proof above proven, every PR
merged, `scripts/git-tidy.sh --yes` run, the Next brief filled in, and the
replan opened (`docs/workflow-essentials.md`, "Replanning").
