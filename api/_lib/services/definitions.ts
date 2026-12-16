import type { getSupabaseAdmin } from '../supabaseAdmin.js';
import { pickAllowed, DEFINITION_INSERT_COLUMNS, DEFINITION_PATCH_COLUMNS } from '../allowlist.js';
import { fail, succeed, type ServiceResult } from './result.js';
import type { ExerciseDefinitionRow, Json, TablesInsert } from '../../../src/lib/db/types.js';
import type { TriggeredBy } from './events.js';

// Exercise library mutations (EXERCISE_LIBRARY_SPEC.md §3), extracted from
// api/_lib/handlers/exerciseDefinitions.ts (W5b). Every mutation appends to
// definition_mutations_log.

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export interface DefinitionMutationLogEntry {
  definition_name: string;
  diff?: Json;
  /** Omitted → the DB default ('ai'); UI-driven edits send 'user'. */
  triggered_by?: TriggeredBy;
}

async function logDefinitionMutation(
  supabase: Admin,
  userId: string,
  operation: 'create' | 'update' | 'archive' | 'unarchive',
  definitionId: string,
  log: DefinitionMutationLogEntry,
): Promise<void> {
  const { error } = await supabase.from('definition_mutations_log').insert({
    user_id: userId,
    operation,
    definition_id: definitionId,
    definition_name: log.definition_name,
    diff: log.diff,
    // Runtime guard, not just the type: the entry arrives in request bodies.
    ...(log.triggered_by === 'ai' || log.triggered_by === 'user'
      ? { triggered_by: log.triggered_by }
      : {}),
  });
  if (error) console.error('[api/exercise-definitions] mutation log insert failed:', error.message);
}

export async function createDefinition(
  supabase: Admin,
  userId: string,
  row: Record<string, unknown>,
  triggeredBy: TriggeredBy | undefined,
): Promise<ServiceResult<{ id: string; existing?: true }>> {
  if (typeof row.id !== 'string' || typeof row.canonical_name !== 'string' || typeof row.category !== 'string') {
    return fail(400, 'Missing required definition fields (id, canonical_name, category)');
  }
  const { picked, rejected } = pickAllowed(row, DEFINITION_INSERT_COLUMNS);
  if (rejected.length > 0) {
    console.error('[api/exercise-definitions] insert rejected unknown fields:', rejected.join(', '));
    return fail(400, `Unknown definition fields: ${rejected.join(', ')}`);
  }

  const { error } = await supabase
    .from('exercise_definitions')
    .insert({ ...picked, user_id: userId } as TablesInsert<'exercise_definitions'>);
  // The key is (user_id, id) and the id is the name's slug, so a duplicate is
  // this user's own row: a create replayed by the iOS tracker's offline queue
  // after its first attempt landed unanswered. Already done, not a failure.
  if (error?.code === '23505') return succeed({ id: row.id, existing: true });
  if (error) {
    console.error('[api/exercise-definitions] insert failed:', error.message);
    return fail(500, 'Failed to create definition');
  }

  await logDefinitionMutation(supabase, userId, 'create', row.id, {
    definition_name: row.canonical_name,
    triggered_by: triggeredBy,
  });
  return succeed({ id: row.id });
}

export async function updateDefinition(
  supabase: Admin,
  userId: string,
  id: string,
  fields: Record<string, unknown>,
  log: DefinitionMutationLogEntry,
): Promise<ServiceResult> {
  const { data: current, error: fetchErr } = await supabase
    .from('exercise_definitions')
    .select('canonical_name,aliases,archived_at')
    .eq('id', id)
    .eq('user_id', userId)
    .single();
  if (fetchErr || !current) return fail(404, 'Definition not found');

  const { picked, rejected } = pickAllowed(fields, DEFINITION_PATCH_COLUMNS);
  if (rejected.length > 0) {
    console.error('[api/exercise-definitions] update rejected unknown fields:', rejected.join(', '));
    return fail(400, `Unknown definition fields: ${rejected.join(', ')}`);
  }

  const patch = picked as Partial<ExerciseDefinitionRow>;
  // Renames auto-append the old canonical name as an alias, so history
  // matching never forks (spec §2.3). Never skip this.
  if (patch.canonical_name && patch.canonical_name !== current.canonical_name) {
    const aliases = new Set([...(patch.aliases ?? current.aliases ?? []), current.canonical_name]);
    aliases.delete(patch.canonical_name);
    patch.aliases = [...aliases];
  }

  const { error } = await supabase
    .from('exercise_definitions')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId);
  if (error) {
    console.error('[api/exercise-definitions] update failed:', error.message);
    return fail(500, 'Failed to update definition');
  }

  const operation =
    'archived_at' in fields
      ? (fields.archived_at ? 'archive' : 'unarchive')
      : 'update';
  await logDefinitionMutation(supabase, userId, operation, id, log);
  return succeed(undefined);
}

// ─── Merge ───────────────────────────────────────────────────────────────────
// Folds one library entry (the duplicate) into another (the kept one):
// docs/specs/exercise-merge/. History is matched on exercise_name through the
// alias index (src/lib/schedule/definitions.ts), so handing the duplicate's
// names to the kept entry is what joins the two histories; the rest keeps the
// ids in logs and planned workouts pointing at a row that exists.
//
// There is no transaction across these calls. The order makes every step safe
// to repeat, and the duplicate's row — what a second run needs to find — goes
// last. The duplicate is deleted rather than archived because the alias index
// gives a spelling to the last entry that claims it: an archived duplicate
// would still compete with the kept entry for its own name.

const PLAN_SECTIONS = ['warmup', 'exercises', 'cooldown'] as const;
const PLAN_TABLES = ['workout_events', 'workout_templates'] as const;
const REPOINT_PAGE = 200;
const REPOINT_MAX_PAGES = 50;

/** The section's entries with every reference to `from` pointed at `to`. */
function repointEntries(value: unknown, from: string, to: string): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.map(entry =>
    entry && typeof entry === 'object' && (entry as { definitionId?: unknown }).definitionId === from
      ? { ...entry, definitionId: to }
      : entry,
  );
}

async function repointPlans(
  supabase: Admin,
  userId: string,
  table: (typeof PLAN_TABLES)[number],
  from: string,
  to: string,
): Promise<ServiceResult<number>> {
  const touched = new Set<string>();
  for (const section of PLAN_SECTIONS) {
    for (let page = 0; page < REPOINT_MAX_PAGES; page++) {
      // A rewritten row no longer matches, so each pass reads the next batch.
      const { data, error } = await supabase
        .from(table)
        .select('id,warmup,exercises,cooldown')
        .eq('user_id', userId)
        // A JSON string, not an array: postgrest-js writes an array argument as a
        // Postgres array literal, which is not jsonb containment.
        .contains(section, JSON.stringify([{ definitionId: from }]))
        .limit(REPOINT_PAGE);
      if (error) return fail(500, `Merge stopped reading ${table}; run it again to finish`);
      const rows = data ?? [];
      for (const row of rows) {
        const { error: writeErr } = await supabase
          .from(table)
          .update({ [section]: repointEntries(row[section], from, to), updated_at: new Date().toISOString() } as never)
          .eq('user_id', userId)
          .eq('id', row.id);
        if (writeErr) return fail(500, `Merge stopped updating ${table}; run it again to finish`);
        touched.add(row.id);
      }
      if (rows.length < REPOINT_PAGE) break;
      if (page === REPOINT_MAX_PAGES - 1) return fail(500, `Merge moved part of ${table}; run it again to finish`);
    }
  }
  return succeed(touched.size);
}

export interface MergeOutcome {
  kept_id: string;
  kept_name: string;
  merged_name: string;
  aliases_added: string[];
  moved: { set_logs: number; cardio_logs: number; events: number; templates: number };
}

export async function mergeDefinitions(
  supabase: Admin,
  userId: string,
  duplicateId: string,
  keptId: string,
  triggeredBy: TriggeredBy | undefined,
): Promise<ServiceResult<MergeOutcome>> {
  if (duplicateId === keptId) return fail(400, 'Both names are the same library entry; there is nothing to merge');

  const { data: found, error: fetchErr } = await supabase
    .from('exercise_definitions')
    .select('*')
    .eq('user_id', userId)
    .in('id', [duplicateId, keptId]);
  if (fetchErr) return fail(500, 'Failed to read the library');
  const duplicate = (found ?? []).find(d => d.id === duplicateId);
  const kept = (found ?? []).find(d => d.id === keptId);
  if (!duplicate || !kept) return fail(404, `No library entry "${!duplicate ? duplicateId : keptId}"`);

  // Category decides how analytics reads a row (a strength set filed under a
  // climbing entry would be counted as a pitch), so the two must share it.
  if (duplicate.category !== kept.category) {
    return fail(409, `"${duplicate.canonical_name}" is ${duplicate.category} and "${kept.canonical_name}" is ${kept.category}; they log different things, so their histories cannot be one`);
  }
  // An entry that declares no log fields logs whatever was typed, so it cannot
  // be judged; two that both declare them must agree.
  const fieldsOf = (row: ExerciseDefinitionRow) => [...(row.log_fields ?? [])].sort().join(',');
  if (fieldsOf(duplicate) && fieldsOf(kept) && fieldsOf(duplicate) !== fieldsOf(kept)) {
    return fail(409, `"${duplicate.canonical_name}" and "${kept.canonical_name}" log different things (${fieldsOf(duplicate)} vs ${fieldsOf(kept)}), so their histories cannot be one`);
  }

  // 1. Names: this is what joins the histories.
  const before = kept.aliases ?? [];
  const aliases = [...before];
  for (const name of [duplicate.canonical_name, ...(duplicate.aliases ?? [])]) {
    // Exact comparison on purpose: history fetches match exercise_name exactly
    // against these spellings, so a casing variant is a spelling worth keeping.
    if (name === kept.canonical_name || aliases.includes(name)) continue;
    aliases.push(name);
  }
  const aliasesAdded = aliases.slice(before.length);
  if (aliasesAdded.length > 0) {
    const { error } = await supabase
      .from('exercise_definitions')
      .update({ aliases, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('id', keptId);
    if (error) return fail(500, 'Merge stopped before anything moved; run it again');
  }

  // 2. Logged rows. exercise_name stays as written; only the reference moves.
  const moved = { set_logs: 0, cardio_logs: 0, events: 0, templates: 0 };
  for (const [table, key] of [['workout_set_logs', 'set_logs'], ['workout_cardio_logs', 'cardio_logs']] as const) {
    // Counted by the database: returned rows are capped (max_rows), a count is not.
    const { count, error } = await supabase
      .from(table)
      .update({ definition_id: keptId }, { count: 'exact' })
      .eq('user_id', userId)
      .eq('definition_id', duplicateId);
    if (error) return fail(500, `Merge stopped updating ${table}; run it again to finish`);
    moved[key] = count ?? 0;
  }

  // 3. Planned workouts and templates.
  for (const [table, key] of [['workout_events', 'events'], ['workout_templates', 'templates']] as const) {
    const result = await repointPlans(supabase, userId, table, duplicateId, keptId);
    if (!result.ok) return result;
    moved[key] = result.value;
  }

  // 4. The record of what is about to go, before it goes: this row is the only
  // copy of the duplicate's notes and defaults, so the delete waits for it.
  const { error: logErr } = await supabase.from('definition_mutations_log').insert({
    user_id: userId,
    operation: 'delete',
    definition_id: duplicateId,
    definition_name: duplicate.canonical_name,
    diff: { merged_into: keptId, before: duplicate, moved } as unknown as Json,
    ...(triggeredBy === 'ai' || triggeredBy === 'user' ? { triggered_by: triggeredBy } : {}),
  });
  if (logErr) return fail(500, 'Merge moved everything but could not record the duplicate; run it again to finish');

  // 5. The duplicate itself, last.
  const { error: deleteErr } = await supabase
    .from('exercise_definitions')
    .delete()
    .eq('user_id', userId)
    .eq('id', duplicateId);
  if (deleteErr) return fail(500, 'Merge moved everything but could not remove the duplicate; run it again to finish');

  await logDefinitionMutation(supabase, userId, 'update', keptId, {
    definition_name: kept.canonical_name,
    diff: { merged_from: duplicateId, before: { aliases: before }, after: { aliases } } as unknown as Json,
    triggered_by: triggeredBy,
  });

  return succeed({
    kept_id: keptId,
    kept_name: kept.canonical_name,
    merged_name: duplicate.canonical_name,
    aliases_added: aliasesAdded,
    moved,
  });
}
