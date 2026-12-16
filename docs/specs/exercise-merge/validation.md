# Exercise merge — validation

## Gate
`npm run agent:check` on every commit.

## Requirement proofs

| Req | Proof | Kind | Status |
|---|---|---|---|
| R1 | `definitions-merge.test.ts` "history reads as one": after the merge the alias index maps the duplicate's name and aliases to the kept name | unit | proven (this PR) |
| R2 | same file, "adds the duplicate's names as aliases": aliases on the kept row, no duplicate of the kept name | unit | proven (this PR) |
| R3 | same file, "re-points logs and planned entries": set logs, cardio logs, event and template JSON in all three sections | unit | proven (this PR) |
| R4 | same file, "removes the duplicate and logs it": row gone, `delete` log row carries the row and counts | unit | proven (this PR) |
| R5 | same file, "refuses…" cases: missing entry, same entry, differing log fields; no write recorded in each | unit | proven (this PR) |
| R6 | same file, "finishes when run again": a failure injected after the logs move, then a second run completes with nothing moved twice | unit | proven (this PR) |
| R7 | same file, "merge_exercises tool": resolves names and aliases, refuses unknown names; `mcpWriteTools.test.ts` destructive list and the existing write-scope test over every write tool | unit | proven (this PR) |
| R8 | same file, "leaves logged values alone": weight, reps, duration, date and exercise name of every log row unchanged | unit | proven (this PR) |

## Beyond the gate
- The local-stack run is not part of this PR: the service is exercised against
  an in-memory fake. The first real merge is Shane's two pairs, after deploy,
  read back with `get_exercise_history`.

## Done means
Every milestone box checked, every proof proven, the PR merged,
`scripts/git-tidy.sh --yes` run, the Next brief filled in, and the replan
opened.
