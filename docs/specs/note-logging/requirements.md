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
  re-parses it; a line whose text did not change keeps its structure and any
  confirmation the athlete gave it.

### Parsing
- **R4** Finish sends the note to the model on the athlete's own Anthropic key,
  in one call, through one server handler. No client calls Anthropic and no
  client holds the key.
- **R5** The model returns positions in the note (which characters are an
  exercise name, a weight, a rep count, a duration, a set count, a comment),
  never a number. Code reads every weight, rep count, duration, distance and
  score out of the note's own characters. A parse that points outside the note,
  at overlapping ranges, or at text that is not a number where one is required
  is rejected for that line.
- **R6** Code expands shorthand the positions describe: `3x12` at one weight
  becomes three sets; `185x5, 5, 5` becomes three sets at 185.
- **R7** An exercise name resolves against the athlete's exercise library by
  canonical name and alias, in code. The model may propose a library entry; code
  accepts it only if that entry exists for this athlete.
- **R8** Text that is not a set, score or exercise name is kept: as the
  exercise's note when it sits on that exercise's lines, otherwise as the
  session note. No character of the note is discarded without being shown in the
  review.
- **R9** A typed workout with a whole-session result (a time, rounds, reps) is
  saved with that score on the session, using the scoring fields the tracker
  already writes.
- **R10** Every parse writes one `coach_runs` row naming the surface, model and
  prompt version, and is rate limited per athlete.

### Confidence
- **R11** A line is flagged, by rules in code, when any of these holds: its
  exercise does not resolve to a library entry; a number on it was assigned to
  nothing; its positions were rejected (R5); the model marked it ambiguous; or a
  set's weight exceeds the athlete's best for that exercise by more than 20%.
- **R12** Unflagged sets are written to the session's logs at Finish with no
  further action from the athlete, and count toward PRs and analytics at once.
- **R13** Flagged sets are written to no log table. They exist only in the
  stored parse until the athlete confirms or corrects them, so no PR, analytics
  tile or coach read can see them.
- **R14** If the parse fails, or the athlete has no network, the session exists
  with its note and nothing else; the parse runs when Finish is next possible.
  Nothing the athlete typed is lost.

### Review
- **R15** The finished session shows the whole workout as structured sets, with
  every flagged line marked and unflagged lines unmarked. It is not a list of
  flagged lines only.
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
  workout's note when today has one, a blank note when it does not.
- **R20** A planned workout's note opens with one header per planned exercise
  and, under each, that exercise's last session and best of the past year. Both
  are computed in code and neither is part of the note's saved text.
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
  prompt or model change to the parse ships only when: no case writes a number
  the note does not contain (zero tolerance), and unflagged sets match the
  hand-labelled truth in at least 98% of cases.

## Out of scope
- A note screen on the web. The API serves any client; the web UI is a later
  feature.
- Apex paying for parsing. It stays on the athlete's key (Shane, 2026-12-14);
  the managed tier is the `TECHSTACK.md` exit.
- Structuring a note while the athlete types, and any deterministic parser as a
  first pass. One model pass at Finish (Shane, 2026-12-13).
- Reusing the W17 voice grammar. It is Swift in `ApexCore`; parsing is
  server-side TypeScript.
- Finishing automatically on idle or on leaving the app.
- Importing notes from Apple Notes, a share extension, or pasting old notes in
  bulk.
- Changing the tracker, the calendar's data model, or analytics.
- New kinds of proactive coach comment. The post-workout summary and the nightly
  reflection exist; this feature adds only the open-flags list (R17).
- A notation for delineating workouts.

## Open questions
Each needs Shane before the milestone named.

1. **Roadmap.** This is not in `ROADMAP.md` Now. Does it enter Now, and in place
   of what? (Before M1. The spec was written at Shane's request; building it is
   a roadmap change, which is held.)
2. **Privacy.** `legal/privacy-v2.md` §4.1 lists what reaches Anthropic. A raw
   note is a new item there. Does it ride the privacy-v3 bump W16 already needs,
   or take its own? (Before any build that can send a note reaches TestFlight.)
3. **Article VI.** R5 is the reading that keeps "a model producing a number the
   athlete will rely on" out of this feature: the model points, code reads. Is
   that reading accepted, and should `TECHSTACK.md` say so? (Before M3.)
4. **Article VII.** R12 saves unflagged sets with no confirmation, on the ground
   that the athlete typed them and tapped Finish. Is Finish the confirmation?
   (Before M3.)
5. **Which model parses.** Recommended: the cheapest model in the coach catalog
   that passes R27, fixed, with no new setting; the alternative is the athlete's
   chosen coach model. (Before M3.)
6. **The corpus.** R27 needs at least 20 of Shane's real gym notes, unedited.
   (Before M3.)
7. **Keyless navigation.** R24 and R25 move the profile to a corner icon only
   for athletes with a key. Should keyless athletes get the corner icon too, so
   there is one layout? (Before M6.)
