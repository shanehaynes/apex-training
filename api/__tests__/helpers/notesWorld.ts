import { vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { fakeSupabase } from './fakeSupabase';
import type { getSupabaseAdmin } from '../../_lib/supabaseAdmin';
import { NOTE_PARSE_TOOL } from '../../_lib/notes/prompt';
import { parseNote, saveNote, type ParseOutcome } from '../../_lib/services/notes';
import type { ModelLine } from '../../../src/lib/notes';

// A small athlete for the notes service tests: a library, one earlier session
// per exercise (so an ordinary set is no record and no first), and a fake
// model that answers with whatever lines a test hands it.

export type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export const USER = 'user-1';
export const DATE = '2026-12-30';

type Row = Record<string, unknown>;

export function definition(id: string, canonicalName: string, extra: Row = {}): Row {
  return { user_id: USER, id, canonical_name: canonicalName, aliases: [], category: 'strength', archived_at: null, log_fields: [], is_unilateral: false, ...extra };
}

export function pastSet(definitionId: string, name: string, values: { weight?: string; reps?: string; duration?: string }, setNumber = 1): Row {
  return {
    user_id: USER, event_id: `old-${definitionId}`, event_date: '2026-12-01', section: 'exercise', exercise_id: definitionId,
    exercise_name: name, definition_id: definitionId, set_number: setNumber,
    actual_weight: values.weight ?? null, actual_reps: values.reps ?? null, actual_duration: values.duration ?? null,
    is_autofilled: false, is_warmup: false,
  };
}

export function world(seed: Record<string, Row[]> = {}) {
  const { db, client } = fakeSupabase({
    profiles: [{ id: USER, weight_unit: 'lb', body_weight_lb: null }],
    exercise_definitions: [
      definition('bench', 'Bench Press'),
      definition('pushups', 'Push-Ups'),
      definition('pullups', 'Pull-Ups'),
      definition('deadhang', 'Deadhang'),
      definition('ohp', 'Overhead Press'),
      definition('calf', 'Calf Raise'),
      definition('old-lift', 'Retired Lift', { archived_at: '2026-01-01T00:00:00Z' }),
    ],
    workout_set_logs: [
      pastSet('bench', 'Bench Press', { weight: '200 lb', reps: '5' }),
      pastSet('pushups', 'Push-Ups', { reps: '25' }),
      pastSet('pullups', 'Pull-Ups', { reps: '12' }),
      pastSet('deadhang', 'Deadhang', { duration: '3:00' }),
      pastSet('ohp', 'Overhead Press', { weight: '100 lb', reps: '8' }),
      pastSet('calf', 'Calf Raise', { weight: '10 lb', reps: '12' }),
    ],
    ...seed,
  });
  return { db, supabase: client as unknown as Admin };
}

export type WireLine = ModelLine & { convention?: string; proposed?: string };

/** The model's answer for these lines, as the SDK returns a forced tool call. */
export function answer(lines: WireLine[]): Anthropic.Message {
  return {
    id: 'msg_test', type: 'message', role: 'assistant', model: 'test', stop_reason: 'tool_use', stop_sequence: null,
    content: [{ type: 'tool_use', id: 'toolu_test', name: NOTE_PARSE_TOOL, input: { lines } }],
    usage: { input_tokens: 100, output_tokens: 50 },
  } as unknown as Anthropic.Message;
}

/** A model client that answers each call with the next reply: lines, a ready message, or an error to throw. */
export function model(...replies: (WireLine[] | Anthropic.Message | Error | (() => Promise<Anthropic.Message>))[]) {
  let call = 0;
  const create = vi.fn(async (_params: unknown, _options?: unknown) => {
    const reply = replies[Math.min(call++, replies.length - 1)];
    await Promise.resolve();
    if (reply instanceof Error) throw reply;
    if (typeof reply === 'function') return reply();
    return Array.isArray(reply) ? answer(reply) : reply;
  });
  return { client: { messages: { create } } as unknown as Pick<Anthropic, 'messages'>, create };
}

export const EVENT = 'note-1';

/** Save a blank note's text as the device does: a client id, version 0 the first time. */
export async function save(supabase: Admin, text: string, baseVersion = 0, eventId: string = EVENT) {
  return saveNote(supabase, USER, { clientId: eventId, eventDate: DATE, text, baseVersion });
}

/** Save and Finish a note with the given model lines. */
export async function finish(supabase: Admin, text: string, lines: WireLine[], eventId: string = EVENT): Promise<ParseOutcome> {
  const saved = await save(supabase, text, 0, eventId);
  if (!saved.ok) throw new Error(`save failed: ${saved.message}`);
  const parsed = await parseNote(supabase, USER, { eventId, eventDate: DATE }, model(lines).client);
  if (!parsed.ok) throw new Error(`parse failed: ${parsed.message}`);
  return parsed.value;
}

export const rowsOf = (db: { tables: Record<string, Row[]> }, table: string, eventId: string = EVENT) =>
  (db.tables[table] ?? []).filter(r => r.event_id === eventId);

/** A session's set rows as "name weight×reps[duration]", in exercise and set order. */
export function sets(db: { tables: Record<string, Row[]> }, eventId: string = EVENT): string[] {
  return rowsOf(db, 'workout_set_logs', eventId)
    .sort((a, b) => String(a.exercise_name).localeCompare(String(b.exercise_name)) || (a.set_number as number) - (b.set_number as number))
    .map(r => `${r.exercise_name} ${r.actual_weight ?? ''}×${r.actual_reps ?? ''}${r.actual_duration ? `[${r.actual_duration}]` : ''}`);
}
