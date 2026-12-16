# Exercise merge — requirements

## Goal
An athlete whose library holds the same exercise under two names can fold one
entry into the other, so the exercise has one history, one set of records and
one name. Today the only tools are rename and archive, and neither joins two
entries. It serves `MISSION.md` Article VI: a PR split across two entries is a
number that is not true.

Found 2026-12-15 in Shane's library: "Single Legs Calf Raise" beside "Calf
Raises (single leg)", and "Single Leg Romanian Deadlift" beside "Single-Leg
RDL", each pair splitting one exercise's sessions.

## Who and when
- An athlete, or an assistant on their write-scoped connection, who notices two
  library entries are one exercise.

## Requirements
"Duplicate" is the entry that goes away; "kept" is the one that stays.

- **R1** After a merge, the kept entry's history, records and last-performed
  date include every session logged under the duplicate, under any of its names.
- **R2** The duplicate's name and aliases become aliases of the kept entry, so
  typing or importing the old name resolves to the kept entry.
- **R3** Every logged set and cardio row, and every planned workout and template
  entry, that referenced the duplicate references the kept entry.
- **R4** The duplicate is removed from the library. Its full row, and the counts
  of what moved, are written to the definition mutation log first; if that record
  cannot be written the duplicate is not removed.
- **R5** A merge is refused, changing nothing, when: either entry does not exist
  for this athlete; both names resolve to the same entry; the two entries are in
  different categories; or they declare different log fields (one by weight and
  reps, the other by time).
- **R6** A merge interrupted partway can be run again and finishes; running the
  steps twice moves nothing twice.
- **R7** The connector exposes the merge as one write tool, marked destructive,
  taking the two entries by name. It is refused for a read-only connection and
  counts against the daily AI-change cap like every connector write.
- **R8** No logged weight, rep count, duration or date is changed by a merge.

## Out of scope
- A merge control in the web or iOS library screens (the next brief).
- Giving the in-app coach a merge tool. That is a coach change and needs the
  eval gate.
- Finding duplicates automatically, or suggesting merges.
- Undo. The log row holds what is needed to rebuild the duplicate by hand.
- Merging more than two entries in one call.

## Open questions
- None blocking. Whether the coach should be able to propose a merge is for the
  UI feature.
