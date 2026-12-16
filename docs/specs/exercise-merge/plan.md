# Exercise merge — plan

**Owns:** `api/_lib/services/definitions.ts` (the new `mergeDefinitions` only),
`api/_lib/mcp/writeTools.ts` (one new native tool and its list entry),
`api/_lib/mcp/protocol.ts` (one clause of the server instructions),
`api/__tests__/definitions-merge.test.ts` (new), the destructive-tool list in
`api/__tests__/mcpWriteTools.test.ts`, `CONNECTORS.md` (one table row),
`docs/specs/exercise-merge/`.
**Forbidden:** gate-protected paths; migrations; `src/lib/coach/` (no coach
tool); the alias and matching helpers in `src/lib/schedule/definitions.ts`.
**Depends on:** none.
**Status:** in review.

## Approach
History is already unified by name: every read builds an alias index from each
entry's canonical name and aliases and matches logged rows on `exercise_name`
(`src/lib/schedule/definitions.ts`, "Alias-aware history matching"). So the
join itself is step one below; the rest keeps ids consistent.

`mergeDefinitions(supabase, userId, duplicateId, keptId, triggeredBy)`:

1. Add the duplicate's canonical name and aliases to the kept entry's aliases.
2. Re-point `definition_id` on `workout_set_logs` and `workout_cardio_logs`.
3. Re-point `definitionId` inside the `warmup`, `exercises` and `cooldown` JSON
   of `workout_events` and `workout_templates`, and bump their `updated_at`.
4. Log `delete` on the duplicate (its row and the counts). This must succeed.
5. Delete the duplicate's row, then log `update` on the kept entry.

The duplicate is deleted, not archived: the alias index gives a spelling to the
last entry that claims it, so an archived duplicate would still compete for its
own name. There is no transaction across PostgREST calls and no migration here,
so the order is chosen so that every step is safe to repeat and the row that
makes a re-run possible (the duplicate) goes last.

Logged rows keep the `exercise_name` they were written with; the alias makes
them the kept entry's. No number is touched.

No `TECHSTACK.md` row is affected: no new dependency, root function or table.

## Milestones

### M1 — Service and connector tool
Delivers: R1, R2, R3, R4, R5, R6, R7, R8
- [x] `mergeDefinitions` in the definitions service, with the refusals in R5.
- [x] `merge_exercises` connector tool over it, resolving both names through
      the alias-aware exact match.
- [x] Tests in `api/__tests__/definitions-merge.test.ts` and the destructive
      list updated.
- [x] `CONNECTORS.md` and the server instructions name the tool.

## Decisions
- Delete, not archive, the duplicate (see Approach).
- Refuse on differing log fields only when both entries declare them; an entry
  that declares none logs whatever was typed and cannot be judged.
- Connector tool only in M1. It is the door Shane's assistant uses today, and
  it needs no coach or client change.
- The duplicate's technique notes and defaults are dropped from the library and
  kept in the log row.

- From the review: aliases are compared exactly, not case-insensitively, since
  history fetches match `exercise_name` exactly against the spellings; category
  must match as well as log fields; the log row is written before the delete;
  the tool resolves a name to the entry of that name before any entry holding
  it as an alias, so a stopped merge can be run again by name.
- Not done: an `event_mutations_log` row per rewritten workout (Coach activity
  shows the merge as two library changes); detecting an alias a third entry
  also claims; counts on a re-run are that run's only.

## Session log
- 2026-12-15 · M1 built and reviewed. The review caught a malformed
  containment filter that would have stopped every real merge after the logs
  had moved; fixed, with a test that reads the request the real client builds.
  Not verified: against the local Supabase stack (the tests use an in-memory
  fake plus that request-shape test); an iOS device holding a queued set for
  the deleted entry, or a cached copy of it; a web tab open during a merge;
  merging into an archived entry; the two merges in Shane's production library,
  which wait for this to deploy.

## Learned

## Next brief
**Merge in the library screens.** Add `POST /api/exercise-definitions/merge`
(body `{ duplicateId, keptId }`, `triggered_by: 'user'`, no AI-change cap) to
`api/_lib/handlers/exerciseDefinitions.ts` over `mergeDefinitions`, then a
"Merge into…" action on a library entry on the web
(`src/components/` library detail) and iOS (`ApexFeatures/Library/`, through the
iOS board): pick the kept entry, show how many sessions move
(`countDefinitionReferences` plus a log count), confirm, call the route. Refusal
messages come from the service. Decide there whether the in-app coach gets a
`merge_exercises` tool; if so it goes through the `eval-analyst` agent first.
