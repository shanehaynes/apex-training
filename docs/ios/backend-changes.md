# Backend changes

Every change the port needs on the web/API side, in landing order. All new routes register in
`api/_lib/app.ts` (one `app.all(...)` line each) with handlers under `api/_lib/handlers/`; the
root `api/*.ts` count stays at 4 (`scripts/ci-guards.sh`). Where the web has an in-browser path
that the endpoint replaces, the web switches in the same PR so there is one implementation.

Conventions for every new endpoint:
- JWT via `requireUser()`; user id never taken from the body.
- `today: 'YYYY-MM-DD'` from the client wherever "today" matters (the server never reads the
  clock for calendar logic; the web already passes `today` into `buildSystemPrompt`).
- New rate-limit bucket **`reads`** `{ windowSeconds: 600, max: 300 }` in `api/_lib/rateLimit.ts`
  (string key to `bump_rate_limit`, no migration).
- Any `src/lib` module newly pulled into the API graph uses `.js` import specifiers — the real
  cause of the historical `api/chat.ts` cold-start crash. W0 adds a mechanical guard.

## W0 — read foundation (Linux)

### `GET /api/schedule?start=YYYY-MM-DD&end=YYYY-MM-DD[&include=definitions,templates]`
Wraps `fetchExpandedSchedule` + `fetchCompletionsInRange` in `api/_lib/mcp/data.ts`
(they already do RRULE expansion with the same `expandRecurringEvents` the calendar uses).
Cap 400 days. Bucket `reads`.

```jsonc
{
  "window": { "start": "2026-07-04", "end": "2026-12-31" },
  "bases": [ /* one resolved WorkoutEvent per BASE event, exercises JSONB resolved via definitions */ ],
  "occurrences": [ { "id": "<baseId>__2026-09-02", "baseId": "…", "date": "2026-09-02",
                     "startTime": "17:30", "endTime": "18:30", "isCompleted": true, "completedAt": "…" } ],
  "definitions": [ /* when included */ ], "templates": [ /* when included */ ]
}
```
Bases once + tiny occurrence stubs keeps the payload at the web's full-table read plus a few KB.
Resolve exercises per base, not per occurrence (the MCP tool does it per occurrence because it
returns occurrences). Web keeps its in-browser path for now.

### `POST /api/workout-sessions { action: 'quick-complete' }` without body rows
Server builds the rows via `buildQuickCompleteLogs(event)` (`src/lib/tracking/plan.ts`) when
`setLogs`/`cardioLogs` are absent; the web can keep sending rows during transition. Lets W2
toggle completion without porting `plan.ts`.
A row Postgres refuses on its own terms (SQLSTATE class 22/23) answers `400 constraint-violation`,
the same body as `save` and `finish`; everything else stays 500. The queue treats the 400 as a
refusal (`retireRefused(.quickComplete)`) instead of retrying it.

### `POST /api/query { tool, args }`
A JWT door onto the read-only MCP registry (`api/_lib/mcp/toolRegistry.ts`): `get_prs`,
`get_period_stats`, `get_exercise_history`, `search_exercises`, `get_training_blocks`,
`get_meals`, `get_workout_detail`. Same `McpToolDef.execute(supabase, userId, args)`; bucket
`reads`. ~50 lines. **POST only** with the tool name and its arguments in the JSON body —
`args` is a JSON object (nested values, numbers, booleans), which is why `Endpoint.query` takes
`[String: JSONValue]` and not a flat string map (W2 fixed a GET-shaped first version). Gives Swift library stats, history, PRs, period stats and block progress with
zero new logic; add richer dedicated handlers only where a screen needs a different shape.

### Guards and generators
- Import-graph guard: already exists as `api/__tests__/esm-imports.test.ts` (runs in `npm test`);
  no change needed. Any `src/lib` module newly reached from `api/` must switch to `.js`
  specifiers or that test fails.
- `scripts/db-types.sh`: also `supabase gen types --lang=swift >
  ios/Packages/ApexKit/Sources/ApexAuth/Generated/DatabaseTypes.swift` (D-021: the emit needs
  supabase-swift's `AnyJSON`, so it lives in `ApexAuth`, not `ApexCore`); `--check` covers it.
- `api/__tests__/integration/ios-read.integration.test.ts`: runs handlers against the local
  stack and writes `ios/Fixtures/*.json|ndjson` (`APEX_FIXTURES_WRITE=1`); by default it checks
  the committed files, which is what CI's `full` job does (`npm run fixtures:ios` regenerates;
  `api/__tests__/ios-fixture-shape.test.ts` checks the bootstrap fixtures' field names without the DB). W2 added `schedule-empty.json`,
  `activity-streams.json` (read through the anon client under the user's JWT, so the RLS
  SELECT policy is part of the contract) and `query-get_meals.json`.

## W3 — tracker consolidation (Linux)

All in `api/_lib/handlers/workoutSessions.ts` (bucket `tracker`), with the loader and model in a
new `api/_lib/trackerSession.ts` importing `src/lib/tracking/plan.js` and `records.js`.

- **`bootstrap { eventId, eventDate }`** → get-or-create the session (as `start`), resolve the
  event (`baseIdOf(eventId)` → row → `rowToEvent` → `resolveEventExercises`, occurrence date =
  `eventDate`), run the `sessionRepo.loadSession` queries on the admin client with
  `.eq('user_id', userId)` and `fetchAllPages` (the web's `.limit(500)` silently truncates), then
  `buildTrackerModel`. Response:
  ```jsonc
  { "session": { … }, "event": { /* resolved occurrence */ }, "groups": [ /* TrackedSectionGroup[] */ ],
    "scored": true, "prs": [ /* when already finished */ ], "scoreRecord": null }
  ```
- **`start { startedAt? }` / `finish { finishedAt? }`**: optional client timestamps bounded to
  `[server_now − 7d, server_now + 5min]`, finish ≥ start. Needed so an offline session flushed
  hours later keeps real times. No migration.
- **`finish`** returns `{ ok, totalDurationSeconds, prs: PersonalRecord[] (with description
  strings), scoreRecord, recap }`: after the autofill upsert, re-read rows, rebuild groups,
  `computeSessionPRs` with the same history loader, `computeWorkoutScorePR`, and
  `buildSessionRecap` (`src/lib/coach/summary.ts` moves into the API graph).
- **`POST /api/coach-summary { eventId, eventDate }`**: server rebuilds the recap from rows,
  streams the summary as NDJSON (lift `streamToWireEvents` from `api/chat.ts` into
  `api/_lib/wire.ts`), and persists `coach_summary` itself — deleting the client `summary`
  round-trip. Accept the legacy `{ recap }` body during transition (still one-shot JSON), and
  keep the `summary` action so a stale web bundle mid-session can land its text.
- Web: `useWorkoutSession` switches to `bootstrap`; `sessionRepo.loadSession` and the client
  `computeSessionPRs` calls are deleted. `setToRow/cardioToRow/collectUntouchedPlanned/
  makeExtraSet` stay client-side (edit-time serializers).

### W4 addendum — `bootstrap { peek: true }` (landed with W4 PR A)
`bootstrap` is a get-or-create: it stamps `started_at` before it builds the model. The native
app prefetches today's and tomorrow's workouts so one can start offline, and a prefetch must
never create a session row with a start time nobody chose — so `peek: true` skips the upsert
and returns the same `TrackerBootstrap` with `session: null` when none exists (404 for an
unowned event, as before). Fixture: `ios/Fixtures/bootstrap-peek.json`. The offline open then
queues `start { startedAt }` with the phone's time and passes the same stamp to the online
`bootstrap`, so both paths converge on one `started_at`.

## W5a — chat v2: server-side prompt assembly (Linux)

`api/chat.ts` accepts
```jsonc
{ "mode": "chat" | "builder" | "analytics", "messages": [...], "withTools": true,
  "today": "2026-09-02", "context": { "draft": { /* WorkoutDraft | ChartDraft, builder/analytics only */ } } }
```
and builds `system` via new `api/_lib/coach/context.ts` (inside chat.ts's permitted import
surface): schedule window via `fetchExpandedSchedule`, definitions, today's meals, athlete
profile fields, block summary (`blocks/promptSummary.ts` fed by `computeBlockProgress`),
4-week completion rate → `buildSystemPrompt` / `buildBuilderPrompt(describeDraft(draft))` /
`buildAnalyticsPrompt`. `describeDraft` (`src/lib/builder/draft.ts`) and `describeChartDraft`
(`src/lib/analytics/draft.ts`) move into the API graph (pure reducers, `.js` specifiers).
Legacy `{ system }` bodies keep working until the web switches (same PR).

Wire extension (additive): `{ type: 'tool_use', id, name, input, label }` — the server computes
the display label with a real `CoachToolContext`, so Swift never needs `findCoachTool`. The
web's collector strips `label` before the block goes back to the model (unknown fields 400).
Landed 2026-09-03: `api/_lib/coach/context.ts`; the analytics "other sport" titles and the
builder's template titles are derived server-side too.

Prompt caching is unaffected: tools → system → messages prefix and the three breakpoints are
unchanged; the system text is byte-identical to what the client would have built. Building it
server-side is what later allows moving the volatile schedule block out of `system` (the TODO in
chat.ts) without a client change. Cold start grows by an estimated 100–200 ms; the `.js` guard
plus `scripts/deploy-verify.sh`'s preview curl cover the module-load risk.

## W5b — `POST /api/coach-tool` (Linux)

Body `{ toolUseId, name, input, today }` → `{ resultText, ok }` or, for draft tools,
`{ resultText, draft }`.
- Mutation tools (`create_event`, `update_event`, `delete_event`, `set_event_exercises`,
  `update_exercise_definition`, `log_meal`, `update_meal`, `delete_meal`): run
  `findCoachTool(name).execute(input, deps, ctx)` from `src/lib/coach/tools.ts` with a server
  `CoachToolDeps` (`api/_lib/coach/serverDeps.ts`). This needs the create/update/delete logic of
  `events.ts`, `eventInstances.ts`, `exerciseDefinitions.ts`, `meals.ts` extracted into callable
  services (`api/_lib/services/{events,eventInstances,definitions,meals}.ts`) that both the HTTP
  handlers and the deps call — the main cost (~400 lines moved, behaviour-preserving, covered by
  the existing integration tests).
- Server stamps `triggered_by: 'ai'` and enforces `enforceAiMutationCap` itself — closing the
  documented client-attribution hole in `rateLimit.ts`. Optional hardening: chat.ts HMAC-signs
  each tool_use id; coach-tool verifies.
- Draft tools (`update_workout_draft`, `update_chart_draft`): stateless reduce — body carries
  the current draft, server runs the reducer (`applyDraftUpdate` / `applyChartDraftUpdate`) and
  returns the next draft. Bucket `reads`.
- Buckets: `writes` for mutation tools (shared with UI edits, as today).
- Web: `confirmAction`'s executor becomes a `POST /api/coach-tool`; the sidebar's `tools.ts`
  deps wiring is deleted.
- Evals: unchanged (they drive the executors with `memoryDeps.ts`); add one integration test
  that runs a recorded eval case through `serverDeps` against the local stack.

### W6 addendum — `GET /api/profile` carries the coach model (landed with W6 PR A)
The web reads `profiles.coach_model` through RLS; the native app reads profile state only
through this endpoint, so it now also returns `coachModel` (the stored id, or `null` = follow
the default) and `coachModelLabel` (resolved with `resolveCoachModel`, the same allowlist
`/api/chat` applies to the request body — a retired id reads as the default it will run on).
Both are optional in `ProfileResponse` so a profile cached by an older build still decodes.
Fixture `profile.json` regenerated. The picker itself is W11; W6 shows the label read-only.

## W8 — `POST /api/analytics-compute { specs: ChartSpec[], today }` (Linux)

→ `{ tiles: TileResult[] }` (index-aligned, cap 24 specs; single-spec calls for the builder's
live preview). Wraps `computeTile` (`src/lib/analytics/engine.ts`), `needsHrZones/maxDayOffset`
(`spec.ts`), `zoneSeconds/zoneBounds` (`hrZones.ts`), and a server port of `loadAnalyticsInputs`
into `api/_lib/analyticsData.ts` using `fetchAllPages` (the web's bare `.select('*')` is capped
at PostgREST's 1000-row default — the server port changes numbers for heavy users; say so in the
PR). Active block for the `current-block` preset and HR settings load server-side. Bucket
`reads`. Promote `specProblem` into `analyticsTiles.ts` so the server validates specs and no
client does.
Landed 2026-09-03 (`api/_lib/analyticsData.ts`, `handlers/analyticsCompute.ts`); the web followed
in #152 — `useAnalyticsData` is gone, `useTileResults` posts one call for a whole dashboard
(chunked at the server's 24, content-keyed so a title edit costs nothing) and the tile builder's
preview posts its draft. The response now carries a `Server-Timing` header splitting the row read
from the aggregation, so a latency check on a deployed preview can tell server work from network
time.

## W7 — `POST /api/workout-draft` (landed with W7 PR A)

The builder's Apply, server-side. The web runs it in the browser
(`WorkoutBuilderView.tsx` over `ScheduleContext`: validate → template identity → template
upsert → event create, or PATCH / detach on edit); a native client sends the same
`WorkoutDraft` JSON it hands `/api/coach-tool` and the server runs the same pure functions
(`src/lib/builder/draft.ts`, `schedule/templates.ts`, `schedule/mapping.ts`) over the same
services. Nothing about row shapes, anchor snapping, template revival or retro-logging exists
in Swift (D-008).

```jsonc
{ "draft": { /* WorkoutDraft */ }, "today": "2026-09-08",
  "action": { "kind": "create" }
          // | { "kind": "update", "eventId": "<occurrence or base id>" }   one-off: with schedule; series: without
          // | { "kind": "detach", "eventId": "<occurrence id>", "occurrenceDate": "<originalDate>" } }
```
→ `{ ok: true, action, id, templateId?, date, completedOnCreate, isRecurring, detachedFrom?,
occurrenceDate?, event }` (`event` is the base as `/api/schedule` serves it), or
`{ ok: false, problem, violations? }` on **200** for the web's own pre-save toasts
(`draftProblem`, `validateUnilateral` keyed by entry id) — the `/api/coach-tool` shape, so the
client keeps the text. 4xx stays for malformed bodies, ownership (404), a detach on a one-off
(400) and service failures. Bucket `writes`; every log row is `triggered_by: 'user'`, so the AI
cap is never charged. `validateUnilateral` moved from the editor component into
`schedule/definitions.ts` so the API can import it. Handler `api/_lib/handlers/workoutDraft.ts`,
orchestration `api/_lib/services/workoutDraft.ts`, templates upsert extracted to
`services/templates.ts`. **The web posts this endpoint too** (#136): `WorkoutBuilderView` hands
the draft to `ScheduleContext.applyWorkoutDraft` and places the response's `event` /
`templateId` / `occurrenceDate`, so the flow has one implementation and the `ok:false` body
drives the web's toast and per-card errors as well. Validation is server-authoritative — the
browser no longer pre-checks, which costs a refused Apply one `writes` token.

Also in W7:
- **Supersets re-letter on every write.** `normalizeSupersets` used to run only in the web's
  editor, the draft reducer and the coach executors, so a direct `/api/events` or
  `/api/workout-templates` write stored whatever labels arrived. `services/supersets.ts`
  now normalises the section columns after the allowlist in events insert + patch, the
  templates upsert and detach. (Moved here from the W10 list.)
- **`originalDate` on `/api/schedule` occurrence stubs**: the date the occurrence was generated
  at — the id carries it for every occurrence but the series anchor, whose bare-id stub shows
  the overridden date once moved. `/api/event-instances` keys on this. Additive; the Swift
  model treats it as optional so a cached window from an older build still decodes.
- Fixtures: `schedule.json` gains a seeded template and `originalDate`; new
  `coach-tool-draft.json`, `workout-draft-{create,edit,detach}.json`, `chat-stream-builder.ndjson`.

## W9 — the analytics tiles API for the phone (landed with W9 PR A)

The web dashboard reads `analytics_tiles` straight from PostgREST under RLS and builds specs
client-side (`TileBuilder.tsx` over `src/lib/analytics/draft.ts`); the native app reads through
the API and sends the builder's `ChartDraft`, and the server runs the same pure functions
(`specFromDraft`, `chartDraftProblem`, `draftFromSpec`) — nothing about draft→spec exists in Swift
(D-008, D-029).

- **`GET /api/analytics-tiles`** → `{ tiles: [{ id, title, spec, draft, layout: {x,y,w,h},
  updatedAt }], options: { categories, otherWorkoutTitles } }`, rows in `y,x` order. `spec` is
  the validated spec or `null` (a row that predates server-side validation keeps its title);
  `draft` is `draftFromSpec(spec)`. `options` is what the builder's pickers offer beyond the
  catalog: the caller's distinct `exercise_definitions.category` values and the titles of
  workouts whose sport is `other`. Bucket `reads`; every write still charges `writes` (the
  limiter moved inside the method switch).
- **`POST /api/analytics-tiles { id, draft, layout? }`** — the native Save. Blank title → `200
  { ok:false, problem: "Give the tile a title" }` (the web's own pre-save check, moved
  server-side); `specFromDraft` error → `200 { ok:false, problem }` with `chartDraftProblem`'s
  text; else upsert and `200 { ok:true, id, tile }` (the GET shape). `layout` defaults to
  `{0,0,6,4}` and fills partially. Since #152 this is the web's Save too, so
  `e2e/mock/analytics.spec.ts` pins the draft body; the `{ id, spec, x,y,w,h }` body stays
  accepted for a caller that already holds a spec, and a body carrying both is a 400.
- **`POST /api/analytics-compute { drafts, today }`** — the builder's live preview: exactly one
  of `specs` / `drafts`, 1–24; each draft runs through `specFromDraft` and a refused one answers
  its person-phrased problem in that slot, index-aligned like a bad spec. Response unchanged.
- **The catalog is generated, not typed.** `ios/scripts/gen-analytics-catalog.mjs` loads
  `src/lib/analytics/spec.ts` (measures, limits, `sportCompatible`), the new
  `src/lib/analytics/labels.ts` (the option labels, moved out of `TileBuilder.tsx` so node can
  import them) and `src/utils/workoutColors.ts` under node's type stripping and writes
  `ApexCore/Analytics/Generated/AnalyticsCatalog.swift`; `--check` runs in `ci:guards`. Swift
  reads it for chips and dim reasons; it validates nothing.
- Fixtures: six seeded `ios-fixture-tile-*` rows (kpi, bar, stacked-bar by type, table
  max-grade with `gradeLabels`, line with a null week, area with an excluded entry) →
  `analytics-tiles.json`; `analytics-compute.json` regenerated over them (7 slots, the last a
  problem); `analytics-compute-preview.json`, `chart-draft-empty.json`,
  `coach-tool-chart-draft.json`, `analytics-tiles-save.json`, `chat-stream-analytics.ndjson`.
  `Series.gradeLabels` joins the Swift model. **The web switched to all three endpoints in #152**
  — tile read, Save, dashboard compute and builder preview. Nothing reads `analytics_tiles` from
  PostgREST any more, so the 1000-row cap that silently truncated a heavy user's numbers in the
  browser is gone; `e2e/lib/mock/analytics.mjs` answers the three routes in the mock suite, since
  the app-wide provider makes every spec issue the tiles GET.

## W10 — the cycle preview, the query tools widened, meals validated (Linux)

Landed 2026-09-16 (PR A of W10). Shane's call: the phone reads through the API only — no
PostgREST from the phone, extending D-028 — so the tools grew what the three screens need
instead of opening a second read path.

- **`POST /api/blocks?resource=cycle { spec }`** (`handlers/blockCycle.ts`): runs
  `blocks/cadence.ts` server-side. Preview only, nothing written. Answers
  `200 { ok:true, blocks, rows, totalWeeks, conflict }` — `blocks` camelCase for rendering,
  `rows` the exact `?batch=1` insert rows so a client commits what it was shown without
  spelling a column, `conflict` the first existing block the cycle would overlap (`{ id, name,
  startDate, endDateExclusive } | null`; the DB exclusion constraint stays the real guard on
  commit) — or `200 { ok:false, problem }` with the generator's or the per-block validator's
  own words (the `/api/workout-draft` convention). 400 for a body that is not a spec. Rate
  bucket **`reads`**, not `writes`: the preview fires on a 300 ms debounce and would exhaust
  120/hour in one editing session. The router dispatches `resource=cycle` before the patch that
  injects `resource=block` (`app.ts`); `api/__tests__/router.test.ts` pins both branches, and
  `training-blocks.test.ts` pins `MAX_BATCH_ROWS === MAX_CYCLE_BLOCKS`. `cadence.ts` and
  `validate.ts` entered the API import graph here and gained their `.js` specifiers. **The web's
  `CycleEditor` previews through it too** (debounced, latest-wins); `e2e/lib/mock/blocks.mjs`
  answers it in the mock suite with the real `generateCycle`.
- **`get_training_blocks`** (additive): `today` (the caller's local date — the server has no
  user zone and a fixture that read the clock would drift daily), `block_id` (progress for ANY
  block, answered under `block`; the detail screen for a past block had no other path),
  `include_objectives` (every objective with its id, for the editor's picker); summaries gain
  `id`, `objective_id`, `current_week`, and the nested objective its `id`. One progress
  computation per call: the named block when there is one, else the current.
- **`get_meals`** items gain `id`, `fat_saturated_g`, `fat_trans_g`, `alcohol_g` — the phone's
  list edits and deletes by id and its composer reopens the split it saved.
- **`search_exercises`** entries gain `id`; `include_references` adds `references`, the web
  library's "in N workouts" (`countDefinitionReferences` over the base events, server-side —
  the phone holds only a window of the schedule); `limit` ceiling 100 → 500.
- **`GET /api/meal-favorites`** → `{ favorites }` (camelCase via `rowToFavorite`, title order),
  under the `reads` bucket. POST/DELETE unchanged.
- **`/api/meals` validates** (`services/meals.ts`): every present macro a finite number ≥ 0,
  and the fat split (`validateFatSplit`) judged as it will exist after a PATCH merges (a fat
  edit reads the other two columns first; a foreign id is a 404). Refusals are 400 with the
  composer's own sentences, which now live once in `src/lib/nutrition/mapping.ts`
  (`MACRO_LABELS`, `negativeMacroMessage`, `FAT_SPLIT_MESSAGE`) and the web composer uses. Before
  this a bad macro was a raw 500 from the CHECK constraint.
- **Fixtures** (agent; blocks and objectives carved by `Fixture` name and their server uuids
  rewritten to `ios-fixture-block-base` / `-spring` / `-objective-1` before `normalize()`, which
  would otherwise collapse them to one `<uuid>`): `query-get_training_blocks.json`,
  `query-get_training_blocks-detail.json`, `query-get_exercise_history.json`,
  `meal-favorites.json`, `blocks-cycle.json` (asserted equal to `generateCycle(spec)` and
  committed through `?batch=1`), `blocks-cycle-conflict.json`, `blocks-cycle-problem.json`,
  `nutrition-derived.json` (the D-033 vectors); `query-get_meals.json` and
  `query-search_exercises.json` regenerated.
- ApexCore: `Models/Blocks.swift`, `Blocks/BlockForm.swift`, `Models/Library.swift` widened +
  `ExerciseHistoryResult`, `Library/DefinitionForm.swift`, `Models/Meals.swift` widened +
  `MealFavorite`, `Nutrition/MealForm.swift`, `Nutrition/Nutrition.swift` (the Atwater port,
  D-033), the W10 `Endpoint` factories, `CacheKind.mealFavorites/.libraryStats` and the
  `ScheduleCacheKey` entries. (Superset re-lettering in the services landed with W7.)

## W11 — profile, COROS, account (Linux + Mac)

Landed 2026-09-11 (`phase41_provider_client.sql`, `handlers/providerSync.ts`,
`handlers/providerCallback.ts`, `handlers/profile.ts`, `providers/connection.ts`).

- **Account deletion already exists**: `DELETE /api/account` (PR #93, `api/_lib/handlers/account.ts`).
  iOS surfaces it in W11; no backend work. App Store guideline 5.1.1(v). Note the coverage test
  in `account.test.ts` reaches `provider_connections` through `REDACTED_TABLES`, not
  `USER_DATA_TABLES` — the encrypted OAuth tokens are deliberately left out of the *export*,
  while deletion rides the `ON DELETE CASCADE` on `auth.users`.
- **COROS from the app**: `provider-sync connect-start { client: 'ios' }` persisted on the
  pending `provider_connections` row (**migration phase41: `provider_connections.client text`**,
  nullable, no CHECK), and `providerCallback.ts` redirects that client to
  `apextraining://connected?provider=coros` / `apextraining://connect_error?provider=coros&reason=<code>`.
  Universal links alone do not suffice: `ASWebAuthenticationSession` https callbacks need iOS 17.4
  and the callback lands on `/`, which the AASA must not match.
  The callback now resolves the pending row **before** every failure branch, because that row is
  the only record of the client and a declined or expired connect has to close the in-app browser
  too — `findPendingByState` returns a `PendingLookup` carrying `client` on both arms. Reasons are
  `denied` · `missing_code` · `expired` · `exchange_failed`, iOS only; the web keeps
  `/?connected=coros` and `/?connect_error=coros` byte-identical at 302, with no `reason` param.
  `client` is written on every connect-start including the web's (as null), since the pending row
  is an upsert on `(user_id, provider)`.
- **`GET /api/profile` widened** (additive; the web ignores the new keys and still reads its own
  `profiles` row over RLS). Adds `displayName`, `avatarKey`, `coachGoal`, `coachContext`, `maxHr`,
  `thresholdHr`, a server-composed `calendarFeedUrl` (`publicOrigin(req)` + the row's `ics_token`,
  so the bare token never ships and no client learns the URL's spelling), and `coachModels` — the
  `src/lib/coach/models.ts` catalog minus `params`, so the native picker does not hand-port it
  (D-008). Same call W6 made for the model badge, one endpoint wider.
- **Recovery redirect**: **done** — `scripts/auth-redirect-check.sh` already asserts
  `https://apextrainingcalendar.vercel.app/auth/callback`, and all five checks pass (Shane added
  it to the Supabase allow-list 2026-09-09).
- **Invite hand-off (W2, web)**: the SPA root shows "Open in the Apex app" when the hash carries
  `type=invite`, linking to `apextraining://auth#<same hash>`.

## G8 — the client version header and the minimum-build gate

Everything above assumes what `api/_lib/allowlist.ts` says out loud: "Vercel deploys are atomic,
so a legitimate client is never ahead of the server." That is true of the web and false of an
App Store binary, which runs for as long as someone leaves it installed. `pickAllowed` 400s an
unknown request key, `RetryPolicy` maps a 400 to a permanent `.fail`, and the user sees
"N sets could not be saved" — forever, with no way to tell them why. G8 is the two halves that
answer it.

### `X-Apex-Client: ios/<CFBundleShortVersionString>+<CFBundleVersion>`
Stamped by `ApexClient.request` on every call (`ClientTag` in ApexCore; nil, the default,
sends no header, so the tests and previews are unaffected). `api/_lib/clientVersion.ts`
`clientTag(req)` reads it — sanitised at the boundary, because the value is logged and a
newline is how one request forges a second log line — and `api/chat.ts` logs it in the
`[api/chat] usage` line as `client`, `'web'` when absent.

### `GET /api/version` → `{ sha, minBuild, message? }`
Already routed and already unauthenticated, which is what the check needs: it has to answer a
launch that is not signed in yet. `minBuild` is the oldest `CFBundleVersion` the deployment
serves, from `APEX_MIN_BUILD` (Vercel project env; unset or 0 gates nothing, and a
non-integer or negative value reads as unset — a typo in a dashboard field must not lock every
installed build out). `APEX_UPDATE_MESSAGE` fills `message` when the gate is raised for a
reason worth naming.

**A body field, not a response header.** The Hono bridge in `api/_lib/app.ts` wraps the
catch-all only, so a header set there would be missing from `api/chat.ts`,
`api/calendar-feed.ts` and `api/review-cron.ts` — the client would read the floor from some
endpoints and not others.

The app fetches it once at launch (`UpdateGate.check`, ApexCore) and shows a blocking
`UpdateRequiredView` below the floor, with the App Store link from `APEX_APP_STORE_URL`
(`Base.xcconfig` → Info.plist → `AppConfig.appStoreURL`; empty until the app has a listing,
and the screen then states the requirement without a dead link). Every step fails open —
offline, a 500, an unparseable body, an unreadable `CFBundleVersion` all leave the app
running. A write that 400s forever is bad; an app that will not open because the network was
down on the wrong morning is worse.

### Allowlists are append-only
**Never remove or rename a key in `api/_lib/allowlist.ts` while builds that send it are still
installed.** Add the new spelling, keep the old one accepted, and drop the old one only once
`APEX_MIN_BUILD` has been raised past every build that sent it. The same goes for a request
key a handler validates, an enum value it accepts, and the anon key itself — which cannot be
rotated at all until a floor exists that can force the old builds off it. The gate is the
lever; it only exists in binaries that carry it, which is why it landed in the Gate rather
than in Patch 1.

## Coach conversations — server thread persistence (D-013, web first)

D-013 chose local-only storage for iOS and put the server table on the Backlog, with the GRDB
tables deliberately shaped like it so the later move would be a sync rather than a rewrite.
This is that table, landed from the web side: `src/hooks/useChat.ts` kept the thread in React
state and a refresh lost it. The columns, the nullability and the `kind` vocabulary are the
ones `ConversationStore` already uses, so iOS's move is `ConversationStore` gaining a remote
implementation — no schema negotiation. **iOS is unchanged by this PR.**

**Not applicable to production until the Privacy Policy changes.** `coach_messages` stores
prompt and reply text; `legal/privacy-v1.md` (lines ~50, 95, 148) says prompt contents are not
logged. phase45's `coach_runs` could promise the opposite because it holds only counts. See the
migration header.

### `GET /api/coach-conversations?mode=chat|builder|analytics`
The caller's threads for one coach surface, newest activity first, capped at 20. Bucket
`conversations` `{ windowSeconds: 600, max: 200 }`.

```jsonc
{ "conversations": [ { "id": "…", "mode": "chat", "title": null,
                       "created_at": "2026-09-22T11:00:00Z", "updated_at": "2026-09-22T12:40:00Z" } ] }
```

### `GET /api/coach-conversations?id=<uuid>`
One thread's messages, oldest first, capped at the same 160 `/api/chat` accepts (`api/_lib/coach/limits.ts`).

```jsonc
{
  "conversation": { "id": "…", "mode": "chat", "title": null, "created_at": "…", "updated_at": "…" },
  "messages": [
    // api_content null = display-only (a notice, a stopped partial); display_text null = hidden
    // from the thread (the synthetic briefing prompt). D-025.
    { "id": "…", "role": "user", "api_content": "Give me my coaching briefing for today.",
      "display_text": null, "kind": "turn", "created_at": "…" },
    { "id": "…", "role": "assistant", "api_content": "Here is today…",
      "display_text": "Here is today…", "kind": "turn", "created_at": "…" }
  ]
}
```

### `POST /api/coach-conversations { mode, title? }` · `{ id, messages: [] }`
The two POSTs are told apart by the body: `messages` present is an append, absent is a create.
An append stores the batch and bumps `updated_at`; `413 Conversation too large` once the thread
would pass 160 messages or the batch passes 400 KB — the same caps `api/chat.ts` enforces (`api/_lib/coach/limits.ts`),
moved to where the growth happens. Each message is `{ role, api_content, display_text, kind }`
and must carry at least one of `api_content` / `display_text`.

```jsonc
{ "conversation": { "id": "…", … } }                       // create
{ "ok": true, "messages": [ { "id": "…", … } ] }           // append
```

### `PATCH /api/coach-conversations { id, title }` · `DELETE { id }`
Rename (title trimmed to 120 characters; empty stores null) and delete — `coach_messages`
cascades. Both answer `404 Conversation not found` for an id this user does not own, rather
than a 403 that would confirm it exists.

## W15 — connector access level (landed in the web's #371, 2026-10-06)

No new endpoint; two additive fields on `/api/mcp-tokens`, consumed by W15.

### `POST /api/mcp-tokens { name, access?: 'full' | 'read' }`
`access` decides the token's scope for life: `full` stores `mcp:read mcp:write`, `read` stores
`mcp:read`, and **absent stores `mcp:read`** — a client that does not send the field keeps
minting read-only tokens, which is what every app build before W15 did. The response is
unchanged (`{ id, token }`, the plaintext once).

### `GET /api/mcp-tokens` → `tokens[].scope`, `connections[].scope` (`string | null`)
`mcp:write` in the string means the holder may change data through `/api/mcp`; `null` is a token
or OAuth grant from before write access existed, read-only for life. The connection's scope is
its newest live refresh grant's. Fixture `mcp-tokens.json` regenerated (token `mcp:read`,
connection `null`).

### `POST` / `DELETE /api/live-activity-tokens` + APNs `end` sender (D-051, phase52)
`POST { eventId, eventDate, token, environment: 'sandbox'|'production', startedAt }` stores one
Live Activity push token (hex, upsert on the token; sweeps the user's rows older than a day).
`DELETE ?eventId=&eventDate=` forgets a session's tokens. `services/liveActivity.ts`
`endLiveActivities` pushes ActivityKit `end` from finish, cancel, quick-complete,
`recordCompletion` (completed) and the provider import; a no-op without `APNS_*`. Fixture
`live-activity-end.json` is written by `api/__tests__/live-activity.test.ts`, not the integration
emitter.

### `profiles.timezone`: `GET /api/profile` → `timezone`, `PATCH { timezone }` (D-057, phase58, #449)
`GET` returns `timezone: string | null` — the stored IANA zone, null when unset or before the
column exists (fixture `profile.json` carries `"timezone": null`). `PATCH { timezone }` takes a
name the server's Intl accepts (400 otherwise), `null` clears it, and a database without the
column answers 409 `column-missing`. The server computes "today" in it wherever no client sends
one (MCP fallbacks, the nightly reflection, the starter-plan copy, the provider cron's
fallback). The app writes `TimeZone.current` after sign-in, on foreground and after accepting
terms (`AppModel.syncTimezone`).

## W16 — Apple Health (planned, D-056)
Full contracts in [workstreams/W16-apple-health.md](workstreams/W16-apple-health.md); landing
order M0 → M2b → M3b. M0 landed (phase59, #469, applied to production); M2b landed (#472); M3b is
in review. The privacy-version bump that comes with
M2b waits for an iOS build that can re-accept terms while signed in (W16 MT): a bump answers
403 `terms-acceptance-required` on every JWT route.

### Migration `phase59_apple_health.sql` (M0)
`provider_connections.provider` CHECK widened to `('coros','apple')` and `+ categories jsonb`;
`provider_activity_imports.mode` gains `'skipped'`; new service-role-only `daily_metrics`
(PK `user_id, date, provider`); `profiles + body_weight_updated_at, body_weight_source`.
`daily_metrics` joins `USER_DATA_TABLES`.

### `POST /api/provider-sync` with `provider: 'apple'` (M2b)
New actions `connect`, `set-categories`, `ingest`; `preview`/`apply` take `activities` in the
body (the phone is the provider, no token) and a `'skip'` decision; `status` gains an `apple`
block; `disconnect` takes `purgeMetrics`; `connect-start` and `set-auto-sync` refuse `apple`.
Refused with 409 `category-off` unless `categories.workoutsRead`. Window from the batch's
earliest start, not the watermark; an activity overlapping a finished tracker session is a
`duplicate`, an open one `in-progress` (no ledger row). Skip rows use `event_id '-'` and are
ignored by the edit-times import check. Idempotent on the ledger PK
`(user_id, 'apple', activityId = HKWorkout.uuid)`. Fixtures `provider-status.json` (apple block),
`provider-preview-apple.json`.
As built: `preview` answers `{ proposals, skipped:[{ activityId, reason }] }` for apple (COROS
unchanged, `{ proposals }`), reasons `already-imported | own-app | out-of-window | in-progress |
duplicate`; `apply` refuses a fill or create of a set-aside workout with that reason in `errors`
(`skip` is always allowed) and answers `skipped` beside `created`/`filled`; `ingest` ledgers
`duplicate` and `own-app` as skipped, never `in-progress`. Every apple action but `disconnect`
needs `client:'ios'`. A finished session is a `duplicate` only when the two share at least half
of the shorter interval; a zero-length session (quick-complete, a coach log) never matches;
sessions are found by when they ran (`started_at`), not by their occurrence's date. A tracker
session opened and never finished counts as in progress for 12 h, then is abandoned and
blocks nothing. `summaryExtras` cannot set any field the server computes or the coach reads
(`avgHr`, `durationSec`, `trainingLoad`, `hrv`, `hrZones`, …). **Known gap:** dedup is Apple-side
only — a COROS import that arrives after the Apple copy of the same workout still creates a
second one (COROS is unchanged by M2b); a follow-up brief. The
account export gains `providerConnectionSummary` (provider, status, dates, Health categories —
no tokens).

### `POST` / `GET /api/daily-metrics` + profile weight fields (M3b)
Upsert per `(user_id, date, provider)`, absent fields untouched, `null` clears; fields from an
off category are 409 `category-off`. `bodyMassLb` writes `profiles.body_weight_lb` only when its
`bodyMassAt` is newer than `body_weight_updated_at`. POST rate-limits in `providerSync`, GET in
`reads`. `GET /api/profile` (already carrying `weightUnit`, `bodyWeightLb`) gains
`bodyWeightUpdatedAt`, `bodyWeightSource`. The coach's
`<physiology>` block gains sleep, resting HR, HRV (SDNN), steps and body mass lines. Fixtures
`daily-metrics.json`, `profile.json`.
As built: `POST` answers `{ ok, upserted, profileBodyWeightLb? }`; 409 `{ error:'not-connected' }`
or `{ error:'category-off', category }`, checked for the whole batch before anything is
written; 400s name the field and day. Each day is its own upsert (a batch would write nulls into
fields a day did not carry). The body-weight write is one conditional `UPDATE` (newer than the
stored stamp, or no stamp), so racing writes cannot move it backwards. `PATCH /api/profile
body_weight_lb` stamps `body_weight_updated_at` = now and `body_weight_source` = `'user'`. The
coach reads `daily_metrics` from the five-week window and computes over 28 days, **only for what
the athlete has switched on now** — a category turned off, or a disconnect without purging, stops
its stored values reaching the prompt at once (the same read feeds the nightly reflection and the
weekly review). Steps means use completed days only; HRV prefers the daily SDNN while it has a
reading in the last 7 days, never mixing it with activity readings (`HrvSummary.source:'daily'`);
with no daily data the panel is byte-identical to before. Clearing a field with `null` needs no
consent; `sources` needs no category of its own; instants are ISO with a zone and not in the
future. Clearing the profile weight (`body_weight_lb: null`) clears its provenance too.

## Open sign-up — Create account (docs/specs/open-signup.md M3; server landed in #452 and #477)

No new endpoint; the app consumes the web's.

### `POST /api/signup { email, captchaToken, ageConfirmed }`
Unauthenticated (no account yet), `Content-Type: application/json` required. `ageConfirmed`
must be the JSON boolean `true`; `captchaToken` is a Turnstile token, which the app gets from
the web's `/signup-check` page in a `WKWebView` (the token arrives over the `turnstile` message
handler). 200 `{ status: 'pending' }` for every address it accepts — new, already invited,
throttled or a confirmed account alike — so the app can only say "check your inbox"; every
refusal (400, 429, 500, 503) is `{ error }` with the sentence to show. The mailed link opens set-password through the existing
`apextraining://auth` hand-off. The app mirrors the handler's `EMAIL_RE` in
`SignUp.isPlausibleEmail`, so an address the server refuses never reaches the check.

## Runaway finish (docs/specs/tracker-runaway-finish M1)

No new endpoint; two changes to `/api/workout-sessions` the app consumes in M2.

- **`bootstrap`** adds `lastLoggedAt: string | null`: the latest `updated_at` among the
  occurrence's set and cardio rows that are not autofilled. The Finish prompt's default for a
  session that ran far past its plan. Optional to decode: an older server omits it.
- **`finish { finishedAt? }`**: the lower bound is now the earlier of `server_now − 7d` and the
  session's own `started_at`, so a finish inside the session's span is accepted however long
  ago it began. Everything refused before is still refused with the same body (before the
  week *and* the start → `timestamp-out-of-window`; inside the week but before the start →
  "finishedAt precedes the session start"). One effect on the write queue: an offline finish
  flushed more than a week late now lands with its real time instead of being re-sent
  unstamped. `start` keeps its week.

## Passkeys (docs/specs/google-passkey-signin M2)

No Apex endpoint; the app reads GoTrue directly, as the web does (M1).

### `GET <supabase>/auth/v1/settings` (public, `apikey: <anon key>`)
Read on the sign-in screen and after each sign-in (`AuthSettings.fetch`, ApexCore). The app
uses `passkeys_enabled` alone: true shows *Sign in with a passkey* and You › Account ›
Passkeys. `external.google` and `disable_signup` are decoded for parity with the web, and
unused on iOS. Fails closed: no network, a non-2xx answer, an unparseable body, or a field
that is absent or not a boolean all read as off, and email + password never wait on it. The
passkey calls themselves are supabase-swift 2.55.1's experimental API (`/auth/v1/passkeys/…`),
behind `@_spi(Experimental)` in `ApexAuth` only.

### `POST /api/terms-acceptance`: the 18+ refusal (M3 must answer exactly this)
An account with no 18+ attestation gets HTTP 400 with body `{"error":"age-confirmation-required"}`; the app maps that to R12's sentence (`TermsAcceptanceRefusal`) on the terms screen and after set-password.

## Not in this roadmap (Backlog)
`device_tokens` migration + `/api/devices` + APNs sender (push).

## Summary

| Endpoint | Workstream | Wraps | Web switches | Bucket | Est. lines | Migration |
|---|---|---|---|---|---|---|
| `GET /api/schedule` | W0 | mcp/data.ts | later | reads | 150 | — |
| `quick-complete` server-built | W0 | plan.ts | optional | tracker | 40 | — |
| `POST /api/query` | W0 | mcp/toolRegistry.ts | no | reads | 50 | — |
| guards + generators + fixtures | W0 | — | — | — | 150 | — |
| `bootstrap`, timestamped `start`/`finish`, PRs + recap | W3 | plan.ts, records.ts, summary.ts | **yes** | tracker | 350 | — |
| `coach-summary` v2 (streaming) | W3 | buildSessionRecap | yes | summary | 80 | — |
| `chat` v2 + `label` | W5a | prompt.ts, draft describers, promptSummary.ts | yes | chat | 260 | — |
| `coach-tool` | W5b | tools.ts + services extraction | yes | writes/reads | 670 | — |
| `analytics-compute` | W8 | engine.ts, spec.ts, hrZones.ts | yes (#179) | reads | 200 | — |
| `GET /api/analytics-tiles`, `{ draft }` on tiles POST and compute | W9 | draft.ts, tiles.ts | yes (#179) | reads / writes | 120 | — |
| `workout-draft`, supersets in services, `originalDate` | W7 | draft.ts, templates.ts, mapping.ts, supersets.ts | yes (#178) | writes | 300 | — |
| `blocks?resource=cycle`, tools widened (`get_training_blocks` `block_id`/`today`/objectives, `get_meals` ids + split, `search_exercises` ids + references), `GET /api/meal-favorites`, `/api/meals` validation | W10 | cadence.ts, mapping.ts (nutrition) | yes (cycle preview) | reads / writes | 320 | — |
| account deletion | W11 | exists: `DELETE /api/account` | — | — | 0 | — |
| COROS `client:'ios'` + scheme redirect | W11 | providers/* | no | providerSync | 40 | **yes** (phase41 `provider_connections.client`) |
| `GET /api/profile` widened (profiles row, feed URL, model catalog) | W11 | models.ts, oauth/common.ts | no | — | 50 | — |
| `X-Apex-Client` logged, `GET /api/version` → `{ sha, minBuild, message? }` | G8 | clientVersion.ts | no | — | 60 | — |
| `/api/coach-conversations` (list · load · create · append · rename · delete) | D-013 | new tables; shaped as `ConversationStore` | **yes** (useChat) | conversations | 330 | **yes** (phase46 `coach_conversations`, `coach_messages`) |
| `/api/live-activity-tokens` + APNs `end` sender | D-051 | apns.ts, services/liveActivity.ts | no (server hooks only) | writes | 300 | **yes** (phase52 `live_activity_tokens`) |
| `provider-sync` `apple` (connect · set-categories · ingest · preview/apply with body activities) | W16 M2b | providers/sync.ts, connection.ts | status label only | providerSync | 450 | **yes** (W16 M0) |
| `/api/daily-metrics` + profile weight fields + physiology lines | W16 M3b | coach/physiology.ts, physiology/compute.ts | no | providerSync / reads | 400 | **yes** (W16 M0 `daily_metrics`) |

## Quarterly best (docs/specs/tracker-quarter-pr)

No new endpoint; one addition to `/api/workout-sessions` `bootstrap`, which the app may
ignore until its tracker shows it.

- **Every tracked exercise** adds `quarterBest: { weight, reps, duration, date, quarter } | null`:
  for a `strength` exercise, the best performed set logged in the calendar quarter of the
  occurrence's date and before that date, as logged text (`''` for a field the row left
  empty), its `event_date` and the quarter 1–4. `null` for every other category and for a
  strength exercise with no such set. The web shows it in place of the planned targets.
  Optional to decode: an older server omits it.
