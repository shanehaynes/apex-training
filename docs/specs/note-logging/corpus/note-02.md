# Corpus note 02

Shane's gym note, supplied 2026-12-21, unedited. The second case for the parse
eval (R27). The expected reading below is this session's and is unconfirmed
where marked; Shane's labels replace it before it becomes an eval fixture in
`evals/`.

## The note

```
Pushups: 20 x 3
Single leg calf raise: 15 x 3 x 3

Pullups 6 x 2 extra controlled on descent 

Sing Arm Seated  Cable Pulldown 100/130/130 x 5
Goblet held Bulgarian split squat 50 x 5 x 3 

Horizontal single arm cable row 100 x 5 x 2
Seated incline single arm dumbbell press with reach 35 x 5 x 3

Tabatha hang 2:30 full body weight 5:30 70%

Singe leg RDL 15 x 5
Wrist twist 15 x 5 
Wrist extensor 15 x 5 
Arm reaches with cable 20 x 5
```

## What it shows that note 01 did not

- **The set count moved.** Note 01 wrote `for 3`; this note writes a trailing
  `x 3`. `for` never appears. One athlete, six days apart.
- **`A x B` has no fixed meaning.** `20 x 3` (push-ups) is reps then sets.
  `15 x 5` (RDL) is weight then reps. Nothing in the characters tells them
  apart; only whether the exercise is loaded does. `3x12`, sets then reps, the
  order most gym notation uses, would be a third reading of the same shape.
- **`A x B x C`** is weight, reps, sets on a loaded exercise (`50 x 5 x 3`). On
  the calf raise (`15 x 3 x 3`) it may instead be reps, sets per round, rounds:
  note 01 wrote that exercise as `10x10 (3) for 3`.
- **Durations as `m:ss`** (`2:30`), where note 01 wrote `3 min`.
- **A colon after the name** on two lines, none on the rest.
- **The same exercise under a new name.** "Cable horizontal pull" (01) is
  "Horizontal single arm cable row" here; "SL Calf Raise Pinch" is "Single leg
  calf raise"; "Tabatha hangs" is "Tabatha hang". An alias saved from note 01
  would have caught only the last.
- **Blank-line groups of one, two and four.** The last group is four exercises,
  one line each.
- Typos in names: "Sing", "Singe", "Tabatha", a doubled space.

## Expected reading

The truth once every flag is resolved, not what is saved unflagged. Which
number is which on lines 1, 3 and 9 to 12 is the open matter (open question 12).


| Line | Exercise as typed | Sets | Notes kept | Unconfirmed |
|---|---|---|---|---|
| 1 | Pushups | 3 × 20 reps | | |
| 2 | Single leg calf raise | 9 × 15 reps: three back to back, three times | | reps or weight for the 15; nine sets or three |
| 3 | Pullups | 2 × 6 reps | "extra controlled on descent" | |
| 4 | Sing Arm Seated Cable Pulldown | 5 at 100, 5 at 130, 5 at 130 | | |
| 5 | Goblet held Bulgarian split squat | 3 × 5 at 50 | | |
| 6 | Horizontal single arm cable row | 2 × 5 at 100 | | |
| 7 | Seated incline single arm dumbbell press with reach | 3 × 5 at 35 | | |
| 8 | Tabatha hang | 2:30, then 5:30 | "full body weight", "70%" | whether these are two sets of one exercise |
| 9 | Singe leg RDL | 1 × 5 at 15 | | one set of 5 at 15, or 5 sets of 15 |
| 10 | Wrist twist | 1 × 5 at 15 | | same; the library default is 15 reps at 15 lbs |
| 11 | Wrist extensor | 1 × 5 at 15 | | same |
| 12 | Arm reaches with cable | 1 × 5 at 20 | | same |

Supersets (R31): lines 1–2, 4–5, 6–7, and 9–12 as one group of four. Lines 3
and 8 stand alone.

## Names against the library on 2026-12-21 (101 entries)

| Typed | Library entry | How |
|---|---|---|
| Pushups | Push-Ups | same words |
| Pullups | Pull-Ups | same words |
| Wrist twist | Wrist Twist | same words |
| Singe leg RDL | Single-Leg RDL | one mistyped letter |
| Single leg calf raise | "Calf Raises (single leg)" and "Single Legs Calf Raise" | flag: two entries at the same step |
| Goblet held Bulgarian split squat | Bulgarian Split Squats | entry's words all typed; a loaded variant folded into the plain entry |
| Wrist extensor | none; nearest Wrist Extensor Stretch — Palm-Up Prayer | flag (R7 as first written matched it to the stretch; he means a loaded wrist exercise) |
| Sing Arm Seated Cable Pulldown | none; nearest Lat Pulldown | flag |
| Horizontal single arm cable row | none; nearest Standing One Arm Cabel Rows | flag |
| Seated incline single arm dumbbell press with reach | none; nearest One Arm Incline Dumbell Press w Extension | flag |
| Tabatha hang | none; nearest Deadhang | flag |
| Arm reaches with cable | none | flag, new exercise |

Five of twelve resolve. Seven are flagged.

What the names say about R7 as first written:

- Step 3 in the direction "every typed word is in the entry's name" matched a
  two-word name to a six-word stretch. It now holds only when the entry is at
  most one word longer than what was typed (R7).
- Step 3 in the other direction folds "Goblet held Bulgarian split squat" into
  the plain entry. The review shows
  the library name beside the typed one (R15), and a would-be record is held
  (R11); whether a variant should share the plain exercise's history is open
  question 11.
- The duplicate calf-raise entries now cost a flag on a name typed exactly
  right (open question 10).
- "one arm" and "single arm", and the library's own "Cabel" and "Dumbell",
  defeat every step. Two of the three near misses are the athlete's own library
  spelled differently.
