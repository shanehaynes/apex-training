import type { getSupabaseAdmin } from '../supabaseAdmin.js';
import { upsertByShape } from '../upsertByShape.js';
import { isAddedExerciseId } from '../../../src/lib/tracking/plan.js';
import { toJson } from '../../../src/lib/db/types.js';
import type { TablesInsert, TrackedSection } from '../../../src/lib/db/types.js';
import type { ExerciseOrder } from '../../../src/lib/tracking/order.js';

// The session's writes, extracted from api/_lib/handlers/workoutSessions.ts so
// a second caller can make them: a note's parse (services/notes.ts) writes its
// sets, notes and finish stamp through the same code the tracker's saves use,
// which is why PRs and analytics need no second path
// (docs/specs/note-logging/plan.md, M3). Validation of request bodies stays
// with each caller; everything here takes rows already checked.

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

/** A failed write as PostgREST reports it; `code` carries the SQLSTATE. */
export interface WriteError {
  message: string;
  code?: string;
}

export interface RemovedSetKey {
  section: TrackedSection;
  exerciseId: string;
  setNumber: number;
}

export interface ExerciseNoteEdit {
  section: TrackedSection;
  exerciseId: string;
  note: string;
}

// user_id leads every conflict target: a forged event_id from another user
// can only ever upsert into the caller's own partition.
export const SET_LOG_CONFLICT = 'user_id,event_id,event_date,section,exercise_id,set_number';
export const CARDIO_CONFLICT = 'user_id,event_id,event_date,section,exercise_id';

/** Get-or-create the session row, preserving a started_at already there. */
export async function startSession(
  supabase: Admin, userId: string, eventId: string, eventDate: string, startedAt: Date,
): Promise<WriteError | null> {
  const { error } = await supabase
    .from('workout_sessions')
    .upsert(
      { user_id: userId, event_id: eventId, event_date: eventDate, started_at: startedAt.toISOString() },
      { onConflict: 'user_id,event_id,event_date', ignoreDuplicates: true },
    );
  return error;
}

export interface SessionSave {
  setLogs: Record<string, unknown>[];
  cardioLogs: Record<string, unknown>[];
  removedSets: RemovedSetKey[];
  exerciseNotes: ExerciseNoteEdit[];
  /** undefined = untouched; an empty string clears it. */
  sessionNote?: string;
  /** undefined = untouched, null = back to the plan's order. */
  exerciseOrder?: ExerciseOrder | null;
}

/**
 * Idempotent upsert of everything one save touched. Returns the first failed
 * write, or null.
 */
export async function writeSessionSave(
  supabase: Admin, userId: string, eventId: string, eventDate: string, save: SessionSave,
): Promise<WriteError | null> {
  const { setLogs, cardioLogs, removedSets, exerciseNotes: notes, sessionNote, exerciseOrder } = save;
  const now = new Date().toISOString();
  // `code` rides along so sendWriteFailure can read the SQLSTATE class.
  const ops: PromiseLike<{ error: WriteError | null }>[] = [];

  // An exercise added mid-workout is only its rows, so removing it from
  // the tracker names it here; a cardio one has one row, with no set number.
  // A cardio or note write for it in the same batch is skipped, so the
  // deletes below cannot race an upsert.
  const removedAdded = new Map<string, RemovedSetKey>();
  for (const key of removedSets) {
    if (typeof key.exerciseId === 'string' && isAddedExerciseId(key.exerciseId)) {
      removedAdded.set(`${key.section}|${key.exerciseId}`, key);
    }
  }
  // By shape: rows may carry different optional columns (rpe, is_warmup…).
  if (setLogs.length) {
    ops.push(upsertByShape(
      setLogs.map(r => ({ ...r, user_id: userId, updated_at: now })),
      batch => supabase
        .from('workout_set_logs')
        .upsert(batch as TablesInsert<'workout_set_logs'>[], { onConflict: SET_LOG_CONFLICT }),
    ));
  }
  const keptCardio = cardioLogs.filter(r => !removedAdded.has(`${r.section}|${r.exercise_id}`));
  if (keptCardio.length) {
    ops.push(upsertByShape(
      keptCardio.map(r => ({ ...r, user_id: userId, updated_at: now })),
      batch => supabase
        .from('workout_cardio_logs')
        .upsert(batch as TablesInsert<'workout_cardio_logs'>[], { onConflict: CARDIO_CONFLICT }),
    ));
  }
  for (const n of notes) {
    if (removedAdded.has(`${n.section}|${n.exerciseId}`)) continue;
    const note = n.note.trim();
    const key = { user_id: userId, event_id: eventId, event_date: eventDate, section: n.section, exercise_id: n.exerciseId };
    ops.push(note
      ? supabase
        .from('workout_exercise_notes')
        .upsert({ ...key, note, updated_at: now }, { onConflict: 'user_id,event_id,event_date,section,exercise_id' })
      : supabase
        .from('workout_exercise_notes')
        .delete()
        .eq('user_id', userId).eq('event_id', eventId)
        .eq('event_date', eventDate)
        .eq('section', n.section)
        .eq('exercise_id', n.exerciseId));
  }
  // The session's own note (phase55): the row exists since bootstrap, so
  // this is an update, never an insert — a save cannot start a session.
  if (typeof sessionNote === 'string') {
    ops.push(supabase
      .from('workout_sessions')
      .update({ note: sessionNote.trim() || null, updated_at: now })
      .eq('user_id', userId).eq('event_id', eventId)
      .eq('event_date', eventDate));
  }
  // This sitting's exercise order (phase60): an update like the note.
  if (exerciseOrder !== undefined) {
    ops.push(supabase
      .from('workout_sessions')
      .update({ exercise_order: exerciseOrder === null ? null : toJson(exerciseOrder), updated_at: now })
      .eq('user_id', userId).eq('event_id', eventId)
      .eq('event_date', eventDate));
  }
  for (const key of removedSets) {
    ops.push(supabase
      .from('workout_set_logs')
      .delete()
      .eq('user_id', userId).eq('event_id', eventId)
      .eq('event_date', eventDate)
      .eq('section', key.section)
      .eq('exercise_id', key.exerciseId)
      .eq('set_number', key.setNumber));
  }
  // Its note goes too: nothing rebuilds an added exercise without its rows.
  for (const key of removedAdded.values()) {
    for (const table of ['workout_cardio_logs', 'workout_exercise_notes'] as const) {
      ops.push(supabase
        .from(table)
        .delete()
        .eq('user_id', userId).eq('event_id', eventId)
        .eq('event_date', eventDate)
        .eq('section', key.section)
        .eq('exercise_id', key.exerciseId));
    }
  }

  const results = await Promise.all(ops);
  return results.find(r => r.error)?.error ?? null;
}

/** Stamp the session finished: its end, its duration, and a score when it has one. */
export async function stampSessionFinished(
  supabase: Admin, userId: string, eventId: string, eventDate: string,
  finishedAt: Date, totalSeconds: number, scoreColumns: Record<string, string | number> = {},
): Promise<WriteError | null> {
  const { error } = await supabase
    .from('workout_sessions')
    .update({
      finished_at: finishedAt.toISOString(),
      total_duration_seconds: totalSeconds,
      updated_at: finishedAt.toISOString(),
      ...scoreColumns,
    })
    .eq('user_id', userId).eq('event_id', eventId)
    .eq('event_date', eventDate);
  return error;
}

/** Forget the session entirely: its rows, its notes, the session itself. */
export async function deleteSessionRows(
  supabase: Admin, userId: string, eventId: string, eventDate: string,
): Promise<WriteError | null> {
  const results = await Promise.all([
    supabase.from('workout_set_logs').delete().eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate),
    supabase.from('workout_cardio_logs').delete().eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate),
    supabase.from('workout_exercise_notes').delete().eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate),
    supabase.from('workout_sessions').delete().eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate),
  ]);
  return results.find(r => r.error)?.error ?? null;
}
