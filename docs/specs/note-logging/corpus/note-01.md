# Corpus note 01

Shane's gym note, supplied 2026-12-15, unedited. The first case for the parse
eval (R27). The expected reading below is this session's and is unconfirmed
where marked; Shane's labels replace it before it becomes an eval fixture in
`evals/`.

## The note

```
Offset ring x4 lower is others upper for 3
Star jumps x5 for 3

Push ups 20 for 3
Zercher Bulgarian 65x5 for 3

Cable horizontal pull 100/120/120 x 5 for 3
Single Leg RDL 15 x 10 for 3

SL Calf Raise Pinch 10x10 (3) for 3
Landline press w Reach 55 x 5 for 3

Pull ups 5 for 2 (till I felt I couldn’t get another set of 5) 

Tabatha hangs: 3 min full weight, 5 minutes 70%
```

## What it shows about how notes are written

- The exercise name and its numbers share one line. There are no headers.
- `for 3` is the set count, on nearly every line. `3x12` never appears.
- A bare `x4`, or `20`, is reps with no weight.
- `100/120/120 x 5` is a weight per set.
- Brackets hold a comment (`(till I felt…)`) or a number whose meaning is not
  on the page (`(3)`: sets done back to back, per round).
- Durations come with a qualifier that is not a load (`full weight`, `70%`).
- Blank lines group the lines in pairs, and each pair is a superset (Shane,
  2026-12-15): lines 1–2, 3–4, 5–6 and 7–8. Lines 9 and 10 stand alone.
- No units anywhere.

## Expected reading

| Line | Exercise as typed | Sets | Notes kept | Unconfirmed |
|---|---|---|---|---|
| 1 | Offset ring | 3 × 4 reps | "lower is others upper" | |
| 2 | Star jumps | 3 × 5 reps | | |
| 3 | Push ups | 3 × 20 reps | | |
| 4 | Zercher Bulgarian | 3 × 5 at 65 | | |
| 5 | Cable horizontal pull | 5 at 100, 5 at 120, 5 at 120 | | |
| 6 | Single Leg RDL | 3 × 10 at 15 | | |
| 7 | SL Calf Raise Pinch | 9 × 10 at 10: three back-to-back sets, three times (Shane, 2026-12-15) | | |
| 8 | Landline press w Reach | 3 × 5 at 55 | | |
| 9 | Pull ups | 2 × 5 reps | "till I felt I couldn’t get another set of 5" | |
| 10 | Tabatha hangs | 3 min, then 5 min | "full weight", "70%" | two sets of one exercise, as Shane read the same line in note 02 (2026-12-24) |

## Names against the library on 2026-12-15 (101 entries)

| Typed | Library entry | How |
|---|---|---|
| Push ups | Push-Ups | same words |
| Pull ups | Pull-Ups | same words |
| Single Leg RDL | Single-Leg RDL | same words |
| Offset ring | none; nearest Offset Ring Pull Ups | flag (matched before 2026-12-21, when R7 limited typed-words-inside-entry to entries one word longer) |
| Landline press w Reach | Landmine Press + Reach | one-letter typo, filler word |
| Zercher Bulgarian | none; nearest Bulgarian Split Squats | flag |
| Cable horizontal pull | none; nearest Seated Cable Row | flag |
| SL Calf Raise Pinch | none; three calf-raise entries near | flag |
| Star jumps | none | flag, new exercise |
| Tabatha hangs | none; nearest Deadhang | flag |

Matching on the same words alone resolves 3 of 10. The tolerant rules in R7
resolve 4 of 10. The other six are flagged.

The library holds near-duplicates that split one exercise's history:
"Single-Leg RDL" (last logged 2026-09-11) and "Single Leg Romanian Deadlift"
(last logged 2026-11-13); and "Calf Raises (single leg)", "Single Legs Calf
Raise" and "Single Leg Calf Raise Hold". The typed "Single Leg RDL" matches the
entry with the older history. Merging duplicates is outside this feature.
