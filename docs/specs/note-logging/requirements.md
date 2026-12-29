# Note logging — requirements

What exists when this feature ships, and why it is worth building.

## Goal
An athlete logs a strength workout by typing a free-form note, the way they
would in a notes app, and Apex turns it into the same structured session the
tracker writes: sets, exercise notes, scores, PRs and analytics. Nothing is
structured while they train. It serves `MISSION.md` Article II (the fewest
decisions between intent and done) and Article III (the note takes whatever
shape the workout had), and is bound by Articles VI and VII: every number comes
from the athlete's own text, read by code, and an uncertain reading counts
toward nothing until the athlete confirms it.

The reason is Shane's own use (2026-12-10): he logs gym sessions in Apple Notes
because picking exercises and filling set rows mid-workout costs more than the
structure returns when time is short.

## Who and when
- An athlete with a coach key, in the gym, between sets: opens Apex, types a
  line, puts the phone down.
- The same athlete leaving the gym: taps Finish and walks out. They may never
  open the review.
- The same athlete later: opens the session and resolves what Apex marked.
- An athlete who typed a workout Apex has no template for (a chipper, a timed
  circuit): it is saved as its own workout, not forced into set rows.

## Requirements
Each is observable and testable. `validation.md` proves every one; `plan.md`
says which milestone delivers it. "The note" is the raw text the athlete typed;
"the parse" is the structure derived from it.

### The note is the record
- **R1** A note's raw text is stored server-side against its session, is never
  modified by a parse, and is returned unchanged by the account export. Deleting
  the account deletes it.
- **R2** A note is saved as text on every pause in typing and survives a force
  quit. On iOS it saves with no network and syncs through the write queue.
- **R3** After Finish the note stays editable. Editing it and finishing again
  re-parses it. A line is the same line when its exercise, its text and its
  position among identical lines under that exercise are all unchanged; such a
  line keeps its structure and any confirmation the athlete gave it. A changed
  line's sets are replaced, a deleted line's sets are removed from the logs, and
  changing an exercise's name moves its lines to the new exercise as unconfirmed.

### Parsing
- **R4** Finish sends the note to the model on the athlete's own Anthropic key,
  in one call, through one server handler. No client calls Anthropic and no
  client holds the key.
- **R5** The model returns positions in the note (which characters are an
  exercise name, a weight, a rep count, a duration, a set count, a comment),
  never a number. Code reads every weight, rep count, duration, distance and
  score out of the note's own characters. A parse that points outside the note,
  at overlapping ranges, or at text that is not a number where one is required
  is rejected for that line. The model gives each piece as the text it quotes
  from a line, in the order the pieces appear; code finds each quote in that
  line, left to right, a number whole (`5` is not the 5 in `65`), and a quote
  that is not there in that order is a rejected position. A unit written
  beside a number (`3 min`, `100kg`) is read with it, and a number that is
  part of something longer is rejected: the 25 of `BW+25`, the 70 of `70%`,
  the 5 of `5k` or `2.5`, a rep count with a unit of time or weight beside
  it. A bodyweight load (`BW+25`) is therefore held, not read, in this
  feature. A duration with no unit is seconds. A rep count has at most four
  digits and a set count two.
- **R6** Code expands shorthand the positions describe: `65x5 for 3` and
  `50 x 5 x 3` become three sets of 5 at that weight; `185x5, 5, 5` becomes
  three sets at 185; `100/120/120 x 5` becomes one set at each weight; a rep
  count with no weight (`20 for 3`, `x4`) becomes sets with no weight; `2:30`
  and `3 min` are durations. Code assumes no order for numbers that carry no
  unit: `20 x 3` is reps then sets in `corpus/note-02.md`, `15 x 5` weight then
  reps, and `3x12` sets then reps elsewhere. The model assigns each number its
  role and is told to mark the line ambiguous (R11) when neither the line nor a
  convention of the athlete's (R34) settles it. Numbers that do not pair into
  sets are rejected as R5 rejects a position: two weights beside three rep
  counts, a set count that disagrees with the sets listed (`185x5, 5, 5 for
  2`), a count with nothing to count, more than 100 sets on one line.
- **R7** Which exercise a line belongs to is decided in code, by matching the
  typed name (or the plan header the line sits under) against the athlete's
  library names and aliases, in this order, stopping at the first step that yields
  any entry. One entry resolves the line; more than one at that step flags it,
  and later steps are not tried:
  1. the same words: case, spacing, punctuation, plurals and word order ignored,
     known abbreviations expanded (`SL`, `DB`, `BB`, `w`), filler words
     (`with`, `and`, `the`, `of`) dropped; words are letters and digits in any
     script;
  2. the same words allowing one letter wrong, missing or extra in one typed
     word of five or more ("Landline", "Singe"), or in a name typed as one
     word against the entry's words run together ("Pulups"); a name with two
     such words does not match, and a digit is never a mistyped letter;
  3. when the typed name has at least two words, and two different ones once
     filler is dropped ("the ring" is one): every typed word contained
     in an entry's name that is at most one word longer ("Single Overhead
     Press" typed, "Overhead Press Single Arm" in the library). A short typed
     name inside a much longer entry name is not a match: in
     `corpus/note-02.md` that resolved "Wrist extensor" to a stretch. Words here
     are counted as written, split on spaces and hyphens, so "Offset Ring Pull
     Ups" is four.
  A typed name that adds words to an entry's name never resolves to it. "Goblet
  held Bulgarian split squat" and "Zercher Bulgarian split squat" are their own
  exercises, each with its own history and records, not the library's
  "Bulgarian Split Squats" (Shane, 2026-12-24). Such a line is flagged, with
  "New exercise" offered first and the plain entry as a suggestion (R16).
  A name that reaches no entry, or more than one at the same step, is flagged.
  The model may propose an entry for such a name; the proposal is only ever a
  suggestion on the flagged line (R16), never a resolution. Once the athlete
  resolves a name it is an alias and matches at step 1 from then on.
- **R8** Text that is not a set, score or exercise name is kept: as the
  exercise's note when it sits on that exercise's lines, otherwise as the
  session note. No character of the note is discarded without being shown in the
  review. The marks between numbers are read as notation, from a closed list:
  `x`, `for`, `at`, `of`, `by`, `set(s)`, `rep(s)`, `times`, punctuation, and
  the `s` of `65s`. Any other leftover word is kept as a note.
- **R9** A typed workout with a whole-session result (a time, rounds, reps) is
  saved with that score on the session, using the scoring fields the tracker
  already writes. A time needs a colon or a unit; a bare number is not read as
  one. A second score in one note is rejected. A score on a flagged line is
  held with the line (R13). Whether a score is a record is not decided here:
  the tracker compares scores within a template, and a note has none.
- **R10** Every parse writes one `coach_runs` row naming the surface, model and
  prompt version, and is rate limited per athlete.

### Confidence
- **R11** A line is flagged, by rules in code, when any of these holds: its
  exercise does not resolve to one library entry (R7); a number on it was
  assigned to nothing; its positions were rejected (R5); the model marked it
  ambiguous; a number was given a role the exercise does not log (a weight on an
  exercise logged by reps alone); one of its sets would be a new record for
  that exercise by any measure the PR code computes, which includes every set of
  an exercise with no history and the first set by a measure the exercise has
  never been logged in (a first weighted set after reps alone); it reads
  unlike the exercise's last session; the model read it twice; or it has sets
  and no exercise (no name on it or above it in its blank-line group, or
  words before its numbers, a comment included, that were not read as a
  name; words after the numbers are a note). A record
  therefore never comes from a note without the athlete's confirmation. A line
  reads unlike the last session when every set of that session logged a
  weight, a rep count or a duration and the line has none of it, or when its
  weight and reps, read the other way round in the athlete's unit, sit closer
  to those sets of that session that logged both (open question 11). A set
  with a weight and a duration and no reps has no measure in the PR code and
  is held by neither rule. "Logs" is what any earlier set of the exercise carried, or its
  library entry declares.
- **R12** Unflagged sets are written to the session's logs at Finish with no
  further action from the athlete, and count toward analytics at once.
- **R13** Flagged sets are written to no log table. They exist only in the
  stored parse until the athlete confirms or corrects them, so no PR, analytics
  tile or coach read can see them.
- **R14** If the parse fails or times out, the session exists with its note and
  no log rows, its parse is marked failed, and a later Finish parses it. A parse
  left pending for more than five minutes is treated as failed. Nothing the
  athlete typed is lost.

### Review
- **R15** The finished session shows the whole workout as structured sets, with
  every flagged line marked and unflagged lines unmarked. It is not a list of
  flagged lines only. Where a name matched by anything but the same words (R7
  steps 2 and 3), the library name is shown beside what was typed.
- **R16** A flagged line for an unknown exercise offers the closest library
  entries and "New exercise". Choosing either resolves the line, writes its sets
  to the logs, and saves the typed name as an alias, so the same name resolves
  without a flag in every later note.
- **R17** The Coach tab lists every unresolved flag across sessions, each
  linking to its line. The list is empty when none remain. It carries no badge
  count and sends no notification.
- **R18** The review shows "Note" to return to the raw text.

### The note screen (iOS)
- **R19** The Note tab opens on today's note with the keyboard up: the planned
  workout's note when today has one (the earliest unfinished one when it has
  several), a blank note when it does not. "Today" is the date in the athlete's
  saved time zone.
- **R20** A planned workout's note opens with one header per planned exercise
  and, under each, that exercise's last session and best of the past year. Both
  are computed by the API, as every number a client shows is, and neither is
  part of the note's saved text.
- **R21** A line that names an exercise the plan did not becomes its own
  exercise. No notation is required of the athlete.
- **R22** Finish is in the top bar, not above the keyboard, and asks for no
  confirmation.
- **R23** Every past calendar entry logged this way opens its note and review;
  every future planned entry opens as its prefilled note.

### Navigation and settings (iOS)
- **R24** With a coach key saved, the tab bar is Note, Schedule, Coach,
  Analytics. The profile is an icon in the same corner of all four, replaced by
  Finish while the note's keyboard is up.
- **R25** Without a coach key there is no Note tab and no way to reach the note
  screen. The existing tracker is unchanged and reachable for every athlete,
  with or without a key.
- **R26** The profile page has a switch, on by default, for coach comments after
  a session. Off, finishing a note makes exactly one model call (the parse).

### Proof of the parser
- **R27** A parse eval suite built from real notes runs in the eval harness. A
  prompt or model change to the parse ships only when, across the suite: at
  least 98% of unflagged sets match the hand-labelled truth exactly (exercise,
  weight, reps or duration), and no unflagged set carries a weight and rep count
  swapped.

### Consistency with the rest of the session
- **R28** A session has one parse in flight at a time. Two Finish requests for
  the same text make one model call. Every save carries the version of the text
  it edited; a save based on an older version is refused and the device keeps
  its text as an unsent draft. A parse is stored only if the text it read is
  still the current version.
- **R29** Finish completes the session exactly as the tracker's Finish does: it
  stamps the finish time and duration and marks the workout complete. A note not
  yet finished is the athlete's open session, and the existing prompt for a
  session that runs far past plan applies to it. A blank note mints its workout
  on the first save that has text; a note emptied before any Finish is removed
  with the workout it minted.
- **R30** Every path that deletes, cancels or re-keys a session treats the note
  as part of it: deleting the workout deletes its note; cancelling the session
  in the tracker keeps the note's text and clears its parse; detaching one
  occurrence of a recurring workout moves the note with its logs.

### Supersets
- **R31** Two or more exercises typed on consecutive lines, set off from the rest
  of the note by blank lines, are saved as one superset, decided in code from
  the blank lines alone. A note with no blank lines has no supersets. The review
  shows each superset as a group and offers "Ungroup"; ungrouping changes no set.
- **R32** The first time the note screen opens it shows one dismissible line
  saying that exercises typed together with no blank line between them are
  saved as a superset. It is not shown again.

### The athlete's shorthand
A convention is one sentence, in the athlete's own words, saying what a piece of
their shorthand means ("a number in brackets is sets done back to back each
round").
- **R33** A line flagged for a number assigned to nothing, or marked ambiguous
  by the model, offers "What does this mean?". The athlete's answer re-reads
  that one line and shows the result; nothing is saved until they confirm it.
  Confirming writes the line's sets and stores the answer as a convention, with
  that line as its example. Apex never writes a convention itself and never
  infers one from a correction.
- **R34** Every later parse is given the athlete's conventions. The model still
  returns positions only (R5); a convention changes which role a number gets,
  never a digit, and code does the arithmetic: two set counts on one line
  multiply, so `10x10 (3) for 3` under the convention above is nine sets of 10
  at 10. A line read with a convention is unflagged unless another rule in R11
  holds, and the review names the convention on that line. Two set counts on a
  line read with no convention the athlete holds are held as ambiguous,
  whether or not the model marked it.
- **R35** The profile page lists the athlete's conventions, each with its
  example line, and each can be edited or deleted. Deleting one changes no saved
  set; it stops applying from the next parse. An athlete holds at most 20, of at
  most 200 characters each. They are in the account export and removed with the
  account.

### What the athlete left out
A note asks for nothing, so nothing prompts for what is missing; Apex can only
ask afterwards.
- **R36** An exercise with exactly one set of reps in the note, and no set
  count, is marked "How many sets?" when any other exercise in the same note
  states a set count (Shane, 2026-12-24). The one set typed is saved as R12
  saves any unflagged set, since at least that much happened; the mark is a
  question, not a hold, and R13 does not apply to it. One tap answers it and
  writes the further sets. It is not asked of a duration or a score, of an
  exercise written as several sets (`185x5, 5, 5`, a weight per set, more than
  one line), or in a note that states no set count anywhere. The open-flags
  list (R17) carries it. A convention (R34) such as "no count means one set"
  ends it for that athlete: a line read with a convention is not asked. A
  count the note states on a line that was rejected still counts as stated.

### Saved routines
A routine is a named group of lines the athlete saved from one of their own
notes: a warm-up, a finisher, anything they repeat. ("Block" already means a
training block in Apex.) A heading is one of two things, decided on the note's
stored text alone:

- a line that is, by R7 step 1, the name of one of the athlete's routines and
  opens a blank-line group, whatever is or is not under it. This comes before
  any library match;
- otherwise, a line with letters and no digit that opens a blank-line group,
  reaches no library entry at any step of R7 (one that reaches several is
  flagged as R7 says, and is not a heading), and has at least two lines under
  it in that group, each beginning with a letter.

- **R37** Code decides which lines are headings, from the rule above. It reads
  the note's text, the library and the athlete's routines, and nothing the
  model returned. A heading is not an exercise: it is never flagged as an
  unknown one (R11), it logs nothing, and its characters are accounted for as a
  heading (R8). The lines under it form a superset when R31 makes them one.
- **R38** The review shows a heading as its group's title. Where the heading is
  not a routine's name, and is not a library entry's name or alias by R7 step
  1, the title offers "Save as <heading>". One tap stores the heading as the
  name and the lines under it, as typed, as the routine. Apex saves no routine
  on its own. Names are compared as R7 step 1 compares them, so an athlete
  cannot hold two routines with one name. An athlete holds at most 50 routines;
  a name is 3 to 60 characters; the lines are at most 20 and 1,000 characters,
  as Postgres counts them, with no blank line among them. A group over a limit
  gets no offer.
- **R39** On the note screen, a chip above the keyboard offers a routine when
  the cursor is at the end of a line that holds at least three characters and
  nothing else, and those characters, lowercased with everything but letters
  and digits dropped, are the start of the routine's name treated the same way.
  At most three chips show, shortest name first. Tapping a chip replaces the
  line with the heading and the routine's lines, with a blank line added above
  when the line above has text and below when the line below has text; none is
  added at the first or last line of the stored note. The chip then reads
  "Undo" until the next keystroke; tapping it restores the line as typed.
  Return is always a new line and never fills. Matching and filling happen on
  the device from its cached list, with no request. The list is fetched when
  the note screen opens and after any routine is saved or changed on that
  device; a stale list fills what it holds, which the athlete sees. Filled
  lines are ordinary note text from then on: the athlete edits them, and
  nothing links them back to the routine.
- **R40** A routine's name standing alone, with nothing under it, is not
  filled at Finish. The review shows it as a title with "Fill <name>?". The tap
  opens the note with the routine's lines inserted under that line, as R39's
  chip inserts them, and logs nothing: the lines are logged when the athlete
  taps Finish, as any edit is (R3). It is an offer, not a flag: it holds no
  set, and it is not in the open-flags list (R17). A routine is never expanded
  without the athlete.
- **R41** A routine changes only when the athlete changes it. The review of a
  note finished after the routine last changed, whose lines under that
  routine's heading differ from the routine's (compared line by line, spaces at
  either end ignored), offers "Update <name>". One tap replaces the routine's
  lines with that group's. "Not now" leaves the routine as it was and the offer
  does not show on that note again. No note already saved changes when a
  routine does.
- **R42** The profile page lists the athlete's routines. Each can be renamed,
  edited as text, or deleted, under R38's limits; none of these changes any
  note or any saved set. Routines are in the account export and removed with
  the account.
- **R43** "Save as", "Fill" and "Update" are worked out by the API each time a
  review is read, against the athlete's routines as they are then. A note
  parsed before a routine existed stops offering "Save as" once it does; a
  deleted or renamed routine leaves no offer behind. Saving, updating, renaming
  and deleting a routine need a connection, and a refusal is shown at the tap.

## Out of scope
- A note screen on the web. The API serves any client; the web UI is a later
  feature.
- Apex paying for parsing. It stays on the athlete's key (Shane, 2026-12-14);
  the managed tier is the `TECHSTACK.md` exit.
- Structuring a note while the athlete types, and any deterministic parser as a
  first pass. One model pass at Finish (Shane, 2026-12-13). R39's chip inserts
  text the athlete saved; it structures nothing.
- Reusing the W17 voice grammar. It is Swift in `ApexCore`; parsing is
  server-side TypeScript.
- Finishing automatically on idle or on leaving the app.
- Importing notes from Apple Notes, a share extension, or pasting old notes in
  bulk.
- Changing the tracker, the calendar's data model, or analytics.
- New kinds of proactive coach comment. The post-workout summary and the nightly
  reflection exist; this feature adds only the open-flags list (R17).
- A notation for delineating workouts.
- Conventions Apex proposes or infers, and conventions shared between athletes.
  Each athlete's are their own words (R33).
- A routine of more than one blank-line group, a routine inside a routine, a
  routine with blanks to fill in, routines Apex proposes, and routines shared
  between athletes. A whole planned workout is already a prefilled note (R20).
- A heading that carries a number ("3 rounds", "EMOM 10"). It is not inferred
  as a heading; it becomes one only as the name of a routine the athlete
  renamed to it (R42).
- A chip that completes exercise names. R39's chip offers routines only.

## Open questions
Each needs Shane before the milestone named.

1. **Roadmap.** This is not in `ROADMAP.md` Now. Does it enter Now, and in place
   of what? (Before M1. The spec was written at Shane's request; building it is
   a roadmap change, which is held.)
2. **Privacy.** `legal/privacy-v2.md` §4.1 lists what reaches Anthropic. A raw
   note is a new item there, and so are the athlete's conventions (R34), sent
   with it. Routines (R38) are stored athlete text that reaches Anthropic only
   as part of a note they were filled into. Does it ride the privacy-v3 bump W16 already needs,
   or take its own? (Before any build that can send a note reaches TestFlight.)
3. **Article VI.** R5 keeps the model from writing a digit: it points, code
   reads. It does not keep the model from deciding what a digit means (weight or
   reps); R7, R11 and question 8 bound that. Is this reading of "a model
   producing a number the athlete will rely on" accepted, and should
   `TECHSTACK.md` say so? (Before M3.)
4. **Article VII.** R12 saves unflagged sets with no confirmation, on the ground
   that the athlete typed them and tapped Finish. Is Finish the confirmation?
   (Before M3.)
5. **Which model parses.** Recommended: the cheapest model in the coach catalog
   that passes R27, fixed, with no new setting; the alternative is the athlete's
   chosen coach model. (Before M3.)
6. **The corpus.** R27 needs at least 20 of Shane's real gym notes, unedited.
   (Before M3.)
7. **Navigation for those who did not ask.** R24 changes the landing tab for
   every athlete with a key, including ones who only wanted the coach; the
   Mission's "will not" list names making an athlete adopt a feature they did
   not ask for. Is a key enough, or does the Note tab need its own switch? And
   should keyless athletes get the corner profile icon too, so there is one
   layout? (Before M6.)
8. **Records wait for a tap.** R11 holds every set that would be a record until
   the athlete confirms it. The digits are always the athlete's own (R5), but
   which number is the weight is the model's reading, and R27 tolerates 2% of
   unflagged sets being wrong. This is stricter than "save it all
   automatically"; the alternative is to accept that a misread can become a PR.
   (Before M2.)
9. **A convention applies silently.** R34 saves a line read with a convention
   without a flag, naming the convention in the review. A convention worded too
   broadly ("a number in brackets") can then misread a later line that used
   brackets for something else, and only the record rule (R11) and the label
   stand in the way. The alternative is to flag every such line until the
   convention has been confirmed on, say, three notes. Recommended: no flag;
   M7's counts say whether that holds. (Before M3.)
10. **Duplicate library entries.** The library has near-duplicates that split
    one exercise's history (`corpus/note-01.md`). Tolerant matching makes the
    split visible: a typed name lands on whichever duplicate matches first.
    Merging entries is outside this feature; should it come first? In
    `corpus/note-02.md` "Single leg calf raise", typed exactly, is flagged
    because two entries carry those words. (Before M7.)
11. **Which number is which.** `corpus/note-02.md` writes `20 x 3` (reps, sets)
    and `15 x 5` (weight, reps) in one note. R6 leaves the roles to the model,
    R11 holds any would-be record, and R27 allows 2% of unflagged sets to be
    wrong; a swapped pair that is no record would be saved. A rule in code was
    tried on 2026-12-21 (order by position on a loaded exercise) and withdrawn:
    it contradicted `3x12` and `185x5, 5, 5`, and the library has no reliable
    "logs weight" fact (`log_fields` is empty on older entries). Options: give
    the model each resolved exercise's last sets and flag a reading far from
    them; or flag every two-number line until a convention covers it. Shane's
    labels (2026-12-24) confirm both orders occur in one note. Decide after
    more notes. (Before M2.) Built in M2 (2026-12-29) as R11's last-session
    rule, a form of the first option that needs no threshold: a role the last
    session always logged is missing, or the pair fits that session better
    swapped. Its cost is one tap on a bodyweight day of an exercise last
    logged with weight, and one when weight and reps cross between sessions
    (10 × 12 last time, 12 × 10 today). Shane's to overturn.
12. **Does a routine follow its last use?** R41 changes a routine only on a
    tap, so a day the athlete cut the warm-up short does not shrink it for
    good. The cost: a routine exists to be edited to the day's numbers, so
    "Update" will show on most reviews of a loaded routine. The alternative is
    that a routine always fills with the lines last finished under its heading,
    with no "Update" at all: no offer to read, and one short day rewrites it.
    Recommended: the tap. (Before M5.)
13. **Is a heading safe to infer?** R37 reads an unknown, digitless first line
    over two or more lines as a heading. An exercise the library does not know,
    typed with no numbers at the top of a superset, is then shown as that
    group's title with "Save as", and loses the unknown-exercise flag (R11)
    that was the one prompt to create it. It logs nothing either way, since it
    has no numbers. The alternative is a mark on the heading (the quotes first
    suggested), which is notation. Recommended: infer; count misreads in the
    corpus and at M7. Neither note in `corpus/` has a heading yet. (Before M2.)
14. **Finishing twice.** R3 lets a finished note be edited and finished again,
    and R40's "Fill" leads there. Whether the second Finish moves the
    session's finish time and duration (R29) is not stated anywhere.
    Recommended: it does not. (Before M3.)
