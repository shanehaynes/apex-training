import type Anthropic from '@anthropic-ai/sdk';
import type { getSupabaseAdmin } from '../supabaseAdmin.js';
import { fetchAllPages } from '../pagination.js';
import { fetchDefinitionRows } from '../mcp/data.js';
import { fetchWeightContext } from '../weightContext.js';
import { loadResolvedOccurrence, loadSavedRows } from '../trackerSession.js';
import { recordModelCall } from '../coachRuns.js';
import { writeFailure } from '../pgError.js';
import { EVENT_ID_PATTERN } from '../allowlist.js';
import { fail, succeed, type ServiceResult } from './result.js';
import * as events from './events.js';
import { recordCompletion } from './completions.js';
import { createDefinition, updateDefinition } from './definitions.js';
import { deleteSessionRows, startSession, stampSessionFinished, writeSessionSave, type ExerciseNoteEdit } from './sessions.js';
import {
  buildParseRequest, modelLinesFrom, NOTE_PARSE_MODEL, NOTE_PARSE_PROMPT_VERSION,
  type PromptConvention,
} from '../notes/prompt.js';
import {
  groundNote, locatePositions, splitLines,
  type Flag, type GroundedLine, type GroundedNote, type GroundedScore, type LinePositions, type NoteHistoryRow,
  type NoteLibraryEntry,
} from '../../../src/lib/notes/index.js';
import { rowToDefinition, slugifyName } from '../../../src/lib/schedule/definitions.js';
import { buildCompletionRows, eventFromCreateInput, eventToRow } from '../../../src/lib/schedule/mapping.js';
import { baseIdOf } from '../../../src/lib/schedule/occurrence.js';
import { ADDED_EXERCISE_PREFIX } from '../../../src/lib/tracking/plan.js';
import { toJson } from '../../../src/lib/db/types.js';
import type { Tables, TrackedSection, WorkoutSessionRow } from '../../../src/lib/db/types.js';
import type { WeightContext } from '../../../src/lib/tracking/weight.js';
import type { WorkoutEvent } from '../../../src/types/workout.js';

// Note logging, the server half (docs/specs/note-logging). A note is raw text
// kept forever against its session (R1). Finish sends it to the model once
// (R4); the model points, src/lib/notes reads, and this file writes what that
// library says may be written, through the same service the tracker's saves
// use. Everything the athlete then does to a flagged line changes the stored
// state and runs the same reconcile again, so a parse and a resolve can never
// disagree about what the logs should hold.
//
// The three tables have no owner policy (phase62): every read and write is
// here, on the service role, scoped by user_id.

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;
type ModelClient = Pick<Anthropic, 'messages'>;

export type NoteRow = Tables<'workout_notes'>;
export type ConventionRow = Tables<'note_conventions'>;
export type RoutineRow = Tables<'note_routines'>;

/** phase62's ceiling on raw_text, as Postgres counts characters. */
export const MAX_NOTE_CHARS = 20_000;
/** R14: a parse pending longer than this is treated as failed. */
export const PENDING_TIMEOUT_MS = 5 * 60 * 1000;
/** R35. */
export const MAX_CONVENTIONS = 20;
export const MAX_CONVENTION_CHARS = 200;
/** One non-streaming call inside the catch-all's 60 s; no retry, a later Finish is the retry (R14). */
const PARSE_TIMEOUT_MS = 45_000;
const MINTED_TITLE = 'Workout';

interface SetKey {
  section: TrackedSection;
  exerciseId: string;
  setNumber: number;
}

interface ExerciseKey {
  section: TrackedSection;
  exerciseId: string;
}

/** What the last reconcile left in the session's tables, so the next one can take it back. */
interface Written {
  sets: SetKey[];
  /**
   * What each set row held when the note wrote it, by set key. A row that no
   * longer matches was edited in the tracker, and the note leaves it alone.
   */
  values?: Record<string, string>;
  notes: ExerciseKey[];
  sessionNote: string | null;
  score: boolean;
}

/** One line of the stored reading. `text` is the line as typed. */
export interface ViewLine extends GroundedLine {
  text: string;
  /** The athlete said this line is not a set. Its flags are closed and nothing is written. */
  discarded?: true;
}

export interface NoteView {
  lines: ViewLine[];
  exercises: GroundedNote['exercises'];
  headings: GroundedNote['headings'];
  supersets: GroundedNote['supersets'];
  score: GroundedScore | null;
  issues: string[];
}

/** workout_notes.parse. Written by this file alone. */
export interface NoteState {
  v: 1;
  /** The note minted its workout (R29): emptied before any Finish, both go. */
  minted?: boolean;
  /** The model's reading, as positions already found in the note (R5). */
  positions: LinePositions[];
  /** The conventions the parse was given (R34). */
  conventionIds: string[];
  /** Line identities whose reading the athlete confirmed (R16). */
  confirmed: string[];
  /** Answers to "How many sets?" (R36), by line identity. */
  setCounts: Record<string, number>;
  discarded: string[];
  /** Supersets the athlete ungrouped (R31), each as its exercise keys joined. */
  ungrouped: string[];
  /** Routines whose "Update" the athlete answered "Not now" on this note (R41). */
  dismissedUpdates: string[];
  /** A re-read waiting for the athlete's confirmation (R33). Nothing of it is written. */
  pending?: { line: number; identity: string; meaning: string; positions: LinePositions | null };
  /** Which tracker exercise each library entry's sets are logged under. */
  exerciseIds: Record<string, string>;
  written: Written;
  /**
   * What a reconcile set out to write, stored before its writes and cleared
   * after them. Still here, a request died between the two: the reading says
   * more than the logs hold, and the next request finishes the job first.
   */
  writing?: Written;
  view: NoteView | null;
}

function emptyState(): NoteState {
  return {
    v: 1, positions: [], conventionIds: [], confirmed: [], setCounts: {}, discarded: [], ungrouped: [],
    dismissedUpdates: [], exerciseIds: {}, written: { sets: [], notes: [], sessionNote: null, score: false }, view: null,
  };
}

export function stateOf(row: Pick<NoteRow, 'parse'> | null | undefined): NoteState {
  const stored = row?.parse as Partial<NoteState> | null | undefined;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return emptyState();
  const empty = emptyState();
  return { ...empty, ...stored, written: { ...empty.written, ...(stored.written ?? {}) } };
}

/** `pending` past R14's five minutes reads as `failed`. */
export function effectiveStatus(row: Pick<NoteRow, 'parse_status' | 'parse_claimed_at'>, now: number = Date.now()): NoteRow['parse_status'] {
  if (row.parse_status !== 'pending') return row.parse_status;
  const claimed = row.parse_claimed_at ? Date.parse(row.parse_claimed_at) : NaN;
  return Number.isNaN(claimed) || now - claimed > PENDING_TIMEOUT_MS ? 'failed' : 'pending';
}

const charCount = (text: string) => [...text].length;
/** The first `max` characters, never half of one. */
const clip = (text: string, max: number) => (text.length <= max ? text : [...text].slice(0, max).join(''));

export async function loadNote(supabase: Admin, userId: string, eventId: string, eventDate: string): Promise<NoteRow | null> {
  const { data, error } = await supabase
    .from('workout_notes')
    .select('*')
    .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate)
    .maybeSingle();
  if (error) throw new Error(`workout_notes fetch failed: ${error.message}`);
  return (data as NoteRow | null) ?? null;
}

async function loadSession(supabase: Admin, userId: string, eventId: string, eventDate: string): Promise<WorkoutSessionRow | null> {
  const { data, error } = await supabase
    .from('workout_sessions')
    .select('*')
    .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate)
    .maybeSingle();
  if (error) throw new Error(`workout_sessions fetch failed: ${error.message}`);
  return (data as WorkoutSessionRow | null) ?? null;
}

export async function loadConventions(supabase: Admin, userId: string): Promise<ConventionRow[]> {
  const { data, error } = await supabase
    .from('note_conventions')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`note_conventions fetch failed: ${error.message}`);
  return (data ?? []) as ConventionRow[];
}

export async function loadRoutines(supabase: Admin, userId: string): Promise<RoutineRow[]> {
  const { data, error } = await supabase
    .from('note_routines')
    .select('*')
    .eq('user_id', userId)
    .order('name', { ascending: true });
  if (error) throw new Error(`note_routines fetch failed: ${error.message}`);
  return (data ?? []) as RoutineRow[];
}

/** The athlete's library as a name may resolve to it: archived entries left out. */
export async function loadLibrary(supabase: Admin, userId: string): Promise<NoteLibraryEntry[]> {
  const rows = await fetchDefinitionRows(supabase, userId);
  return rows.map(rowToDefinition).filter(d => !d.archivedAt).map(d => ({
    id: d.id, canonicalName: d.canonicalName, aliases: d.aliases ?? [], logFields: d.logFields,
  }));
}

// ─── The wire shape ───────────────────────────────────────────────────────────

export interface NoteWire {
  eventId: string;
  eventDate: string;
  rawText: string;
  textVersion: number;
  parseStatus: NoteRow['parse_status'];
  /** The stored parse read this version of the text. Behind `textVersion`, it is of older text. */
  parseTextVersion: number | null;
  parsedAt: string | null;
}

export function noteWire(row: NoteRow): NoteWire {
  return {
    eventId: row.event_id,
    eventDate: row.event_date,
    rawText: row.raw_text,
    textVersion: row.text_version,
    parseStatus: effectiveStatus(row),
    parseTextVersion: row.parse_text_version,
    parsedAt: row.parsed_at,
  };
}

// ─── Save (R2, R28, R29) ──────────────────────────────────────────────────────

export interface SaveBody {
  /** The session the note belongs to. Absent on a blank note's first save. */
  eventId?: string;
  /** The id a blank note's workout takes, minted by the client so a replay cannot make two. */
  clientId?: string;
  eventDate: string;
  text: string;
  /** The text_version this save edited; 0 when the device has never seen the note saved. */
  baseVersion: number;
  startedAt?: Date;
}

export type SaveOutcome =
  | { note: NoteWire; minted?: true }
  /** Nothing to keep: a blank note with no text, or a minted one emptied before any Finish. */
  | { note: null; removed?: true };

/** 409: the device edited an older version. It keeps its text as an unsent draft (R28). */
export const STALE_SAVE = 'stale-note-version';

export async function saveNote(supabase: Admin, userId: string, body: SaveBody): Promise<ServiceResult<SaveOutcome>> {
  const { eventDate, text, baseVersion } = body;
  if (charCount(text) > MAX_NOTE_CHARS) return fail(400, `A note holds at most ${MAX_NOTE_CHARS} characters`);
  // Postgres text holds no NUL; refused here, not as a failed write.
  if (text.includes('\u0000')) return fail(400, 'A note cannot hold a NUL character');
  const eventId = body.eventId ?? body.clientId;
  if (!eventId || !EVENT_ID_PATTERN.test(eventId)) return fail(400, 'A save needs an eventId, or a clientId for a blank note');
  const blank = text.trim() === '';

  const { data: eventRow, error: eventErr } = await supabase
    .from('workout_events')
    .select('id,date,is_recurring')
    .eq('user_id', userId).eq('id', baseIdOf(eventId))
    .maybeSingle();
  if (eventErr) return fail(500, 'Failed to load event');
  // A one-off workout has one date; a note for any other is for no session.
  if (eventRow && !eventRow.is_recurring && eventRow.date !== eventDate) return fail(404, 'No such event on that date');

  let minted = false;
  if (!eventRow) {
    if (body.eventId) return fail(404, 'No such event');
    // A blank note mints its workout on the first save that has text (R29).
    if (blank) return succeed({ note: null });
    const event = eventFromCreateInput(
      { type: 'weights', title: MINTED_TITLE, date: eventDate, estimatedDuration: 60, exercises: [] }, eventId, false,
    );
    const created = await events.createEvent(supabase, userId, eventToRow(event) as unknown as Record<string, unknown>, 'user');
    if (!created.ok) return created;
    minted = true;
  }

  let row = await loadNote(supabase, userId, eventId, eventDate);
  const now = new Date().toISOString();

  if (!row) {
    if (blank) return succeed({ note: null });
    const state = minted ? { ...emptyState(), minted: true } : null;
    const { data, error } = await supabase
      .from('workout_notes')
      .insert({
        user_id: userId, event_id: eventId, event_date: eventDate, raw_text: text, text_version: 1,
        parse: state ? toJson(state) : null,
      })
      .select('*')
      .maybeSingle();
    // Lost a race with this save's own replay: fall through to the row that won.
    if (error && error.code !== '23505') {
      // The workout this save minted has no note: it goes, so a retry mints it again.
      if (minted) await events.deleteEvent(supabase, userId, eventId, { event_title: MINTED_TITLE, event_date: eventDate, triggered_by: 'user' });
      return writeFailure('[api/notes] insert', error, 'Failed to save note');
    }
    row = (data as NoteRow | null) ?? await loadNote(supabase, userId, eventId, eventDate);
    if (!row) return fail(500, 'Failed to save note');
    if (data) {
      const started = await startSession(supabase, userId, eventId, eventDate, body.startedAt ?? new Date());
      if (started) return writeFailure('[api/notes] session start', started, 'Failed to start session');
      return succeed({ note: noteWire(row), ...(minted ? { minted: true as const } : {}) });
    }
  }

  if (row.raw_text === text) {
    // Nothing changed, or the device is replaying a save whose answer it never heard.
    return succeed({ note: noteWire(row) });
  }
  if (baseVersion !== row.text_version) return fail(409, STALE_SAVE);

  // A note emptied before any Finish goes, with the workout it minted (R29).
  const state = stateOf(row);
  if (blank && state.minted && row.parse_status === 'none') {
    const [session, logged, exerciseNotes] = await Promise.all([
      loadSession(supabase, userId, eventId, eventDate),
      loadSavedRows(supabase, userId, eventId, eventDate),
      supabase.from('workout_exercise_notes').select('exercise_id')
        .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate).limit(1),
    ]);
    // Only a workout that holds nothing but the note: anything the athlete
    // logged in the tracker keeps the session, and the note is emptied in place.
    const bare = !session?.finished_at && !session?.note
      && !logged.savedSets.length && !logged.savedCardio.length && !exerciseNotes.error && !exerciseNotes.data?.length;
    if (bare) {
      const { data: gone, error } = await supabase
        .from('workout_notes').delete()
        .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate)
        .eq('text_version', row.text_version)
        .select('event_id');
      if (error) return writeFailure('[api/notes] empty note', error, 'Failed to remove note');
      // Another save landed first: its text stands.
      if (!gone?.length) return fail(409, STALE_SAVE);
      const dropped = await deleteSessionRows(supabase, userId, eventId, eventDate);
      if (dropped) return writeFailure('[api/notes] empty note', dropped, 'Failed to remove note');
      await events.deleteEvent(supabase, userId, eventId, { event_title: MINTED_TITLE, event_date: eventDate, triggered_by: 'user' });
      return succeed({ note: null, removed: true });
    }
  }

  const { data: updated, error: updateErr } = await supabase
    .from('workout_notes')
    // A save during a parse discards that parse (R28): the claim is released
    // in the same write, and the parse's own store is refused by the version.
    .update({
      raw_text: text, text_version: row.text_version + 1, updated_at: now,
      ...(row.parse_status === 'pending' ? { parse_status: 'none', parse_claimed_at: null } : {}),
    })
    .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate)
    .eq('text_version', row.text_version)
    .select('*');
  if (updateErr) return writeFailure('[api/notes] save', updateErr, 'Failed to save note');
  const saved = (updated as NoteRow[] | null)?.[0];
  // Another save landed between the read and the write.
  if (!saved) return fail(409, STALE_SAVE);

  if (!blank) {
    const started = await startSession(supabase, userId, eventId, eventDate, body.startedAt ?? new Date());
    if (started) return writeFailure('[api/notes] session start', started, 'Failed to start session');
  }
  return succeed({ note: noteWire(saved) });
}

// ─── Grounding context ────────────────────────────────────────────────────────

interface GroundContext {
  library: NoteLibraryEntry[];
  routines: RoutineRow[];
  conventions: ConventionRow[];
  weightContext: WeightContext;
  history: NoteHistoryRow[];
  event: WorkoutEvent | null;
}

type HistoryRow = NoteHistoryRow & { event_id: string };

async function loadGroundContext(supabase: Admin, userId: string, eventId: string, eventDate: string): Promise<GroundContext> {
  const [library, routines, conventions, weightContext, rows, event] = await Promise.all([
    loadLibrary(supabase, userId),
    loadRoutines(supabase, userId),
    loadConventions(supabase, userId),
    fetchWeightContext(supabase, userId),
    fetchAllPages<HistoryRow>('workout_set_logs', (from, to) =>
      supabase
        .from('workout_set_logs')
        .select('definition_id,exercise_name,event_id,event_date,actual_weight,actual_reps,actual_duration,is_autofilled,is_warmup')
        .eq('user_id', userId)
        // Up to the note's own day: a session after it is not this note's past (R11).
        .lte('event_date', eventDate)
        .order('event_date', { ascending: true }).order('event_id').order('exercise_id').order('set_number')
        .range(from, to),
    ),
    loadResolvedOccurrence(supabase, userId, eventId, eventDate).catch(() => null),
  ]);
  return {
    library, routines, conventions, weightContext, event,
    // Earlier sets only: a session is never history to itself (R11).
    history: rows.filter(r => !(r.event_id === eventId && r.event_date === eventDate)),
  };
}

function ground(note: NoteRow, state: NoteState, ctx: GroundContext): { grounded: GroundedNote; view: NoteView } {
  const grounded = groundNote({
    note: note.raw_text,
    positions: state.positions,
    library: ctx.library,
    routineNames: ctx.routines.map(r => r.name),
    conventionIds: state.conventionIds,
    history: ctx.history,
    weightContext: ctx.weightContext,
    confirmed: state.confirmed,
    setCounts: state.setCounts,
  });
  const texts = splitLines(note.raw_text);
  const discarded = new Set(state.discarded);
  const view: NoteView = {
    lines: grounded.lines.map(line => ({
      ...line,
      text: texts[line.index].text,
      ...(line.flags.length && discarded.has(line.identity) ? { discarded: true as const } : {}),
    })),
    exercises: grounded.exercises,
    headings: grounded.headings,
    supersets: grounded.supersets,
    score: grounded.score,
    issues: grounded.issues,
  };
  return { grounded, view };
}

// ─── Reconcile: what the logs should hold, against what the note last put there ─

const SECTIONS: readonly (readonly [keyof Pick<WorkoutEvent, 'warmup' | 'exercises' | 'cooldown'>, TrackedSection])[] = [
  ['warmup', 'warmup'], ['exercises', 'exercise'], ['cooldown', 'cooldown'],
];

const setKey = (k: SetKey) => `${k.section}|${k.exerciseId}|${k.setNumber}`;
const exerciseKey = (k: ExerciseKey) => `${k.section}|${k.exerciseId}`;

/** The tracker exercise a library entry's sets are logged under: the plan's when it has one, else one the note adds. */
function targetFor(definitionId: string, event: WorkoutEvent | null, state: NoteState): ExerciseKey {
  for (const [field, section] of SECTIONS) {
    const planned = (event?.[field] ?? []).find(e => e.definitionId === definitionId);
    if (planned) return { section, exerciseId: planned.id };
  }
  let id = state.exerciseIds[definitionId];
  if (!id) {
    // Small numbers: the tracker's own added exercises are stamped with the
    // clock, so these never collide with them and sort first, in note order.
    const taken = Object.values(state.exerciseIds).map(v => Number(v.slice(ADDED_EXERCISE_PREFIX.length))).filter(Number.isFinite);
    id = `${ADDED_EXERCISE_PREFIX}${Math.max(0, ...taken) + 1}`;
    state.exerciseIds[definitionId] = id;
  }
  return { section: 'exercise', exerciseId: id };
}

interface WritePlan {
  setLogs: Record<string, unknown>[];
  staleSets: SetKey[];
  exerciseNotes: ExerciseNoteEdit[];
  sessionNote?: string;
  score: GroundedScore | null;
  clearScore: boolean;
  written: Written;
}

/** What a set row holds, as the note compares it. */
const rowValues = (r: { definition_id?: unknown; actual_weight?: unknown; actual_reps?: unknown; actual_duration?: unknown }) =>
  [r.definition_id, r.actual_weight, r.actual_reps, r.actual_duration].map(v => v ?? '').join('|');

/**
 * What to write and what to take back. Reads the session's rows so a set the
 * athlete logged in the tracker is never overwritten: the note's sets for
 * that exercise are numbered after it, and an exercise or session note the
 * note did not write is left alone.
 */
async function planWrites(
  supabase: Admin, userId: string, note: NoteRow, state: NoteState, grounded: GroundedNote, ctx: GroundContext,
): Promise<WritePlan> {
  const { event_id: eventId, event_date: eventDate } = note;
  const [saved, session, noteRows] = await Promise.all([
    loadSavedRows(supabase, userId, eventId, eventDate),
    loadSession(supabase, userId, eventId, eventDate),
    supabase
      .from('workout_exercise_notes')
      .select('section,exercise_id')
      .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate),
  ]);
  // The note's rows: what the last reconcile wrote, and what one that never
  // finished set out to write.
  const owned = [...state.written.sets, ...(state.writing?.sets ?? [])];
  const mine = new Set(owned.map(setKey));
  const wrote = (key: string) => [state.written.values?.[key], state.writing?.values?.[key]].filter(v => v !== undefined);
  const myNotes = new Set([...state.written.notes, ...(state.writing?.notes ?? [])].map(exerciseKey));

  const base = new Map<string, number>();
  // A row of the note's that no longer holds what the note wrote: the athlete
  // edited it in the tracker. It keeps its place and the note never rewrites
  // or removes it.
  const edited = new Set<string>();
  const holds = new Map<string, string>();
  for (const row of saved.savedSets) {
    const key = { section: row.section as TrackedSection, exerciseId: row.exercise_id, setNumber: row.set_number };
    if (mine.has(setKey(key))) {
      holds.set(setKey(key), `${rowValues(row)}|${row.exercise_name}`);
      const was = wrote(setKey(key));
      if (was.length && !was.includes(rowValues(row))) edited.add(setKey(key));
      continue;
    }
    base.set(exerciseKey(key), Math.max(base.get(exerciseKey(key)) ?? 0, row.set_number));
  }

  const setLogs: Record<string, unknown>[] = [];
  const writtenSets: SetKey[] = [];
  const values: Record<string, string> = {};
  for (const write of grounded.writes.sets) {
    const target = targetFor(write.definitionId, ctx.event, state);
    const setNumber = (base.get(exerciseKey(target)) ?? 0) + write.setNumber;
    const key = setKey({ ...target, setNumber });
    writtenSets.push({ ...target, setNumber });
    if (edited.has(key)) {
      // Remembered as last written, so it stays an edited row on every later pass.
      values[key] = wrote(key)[0];
      continue;
    }
    const row = {
      event_id: eventId, event_date: eventDate, section: target.section, exercise_id: target.exerciseId,
      exercise_name: write.exerciseName, definition_id: write.definitionId, set_number: setNumber,
      planned_weight: null, planned_reps: null, planned_duration: null,
      actual_weight: write.actualWeight, actual_reps: write.actualReps, actual_duration: write.actualDuration,
      is_autofilled: false, is_warmup: false,
    };
    values[key] = rowValues(row);
    // Already what the row holds: an answer about another line rewrites nothing.
    if (holds.get(key) !== `${values[key]}|${row.exercise_name}`) setLogs.push(row);
  }
  const desired = new Set(writtenSets.map(setKey));
  const seen = new Set<string>();
  const staleSets = owned.filter(k => {
    const key = setKey(k);
    if (desired.has(key) || edited.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const foreignNotes = new Set(((noteRows.data ?? []) as { section: TrackedSection; exercise_id: string }[])
    .map(r => exerciseKey({ section: r.section, exerciseId: r.exercise_id }))
    .filter(k => !myNotes.has(k)));
  const exerciseNotes: ExerciseNoteEdit[] = [];
  const writtenNotes: ExerciseKey[] = [];
  for (const { definitionId, note: text } of grounded.writes.exerciseNotes) {
    const target = targetFor(definitionId, ctx.event, state);
    if (foreignNotes.has(exerciseKey(target))) continue;
    exerciseNotes.push({ ...target, note: clip(text, 2000) });
    writtenNotes.push(target);
  }
  const keptNotes = new Set(writtenNotes.map(exerciseKey));
  for (const old of [...state.written.notes, ...(state.writing?.notes ?? [])]) {
    if (keptNotes.has(exerciseKey(old))) continue;
    keptNotes.add(exerciseKey(old));
    exerciseNotes.push({ ...old, note: '' });
  }

  // The session's note: only when it is empty or still what the note wrote.
  const wantNote = grounded.writes.sessionNote ? clip(grounded.writes.sessionNote, 2000) : null;
  const current = session?.note ?? null;
  const ours = current === null || current === state.written.sessionNote || (!!state.writing && current === state.writing.sessionNote);
  const sessionNote = ours && wantNote !== current ? (wantNote ?? '') : undefined;

  return {
    setLogs,
    staleSets,
    exerciseNotes,
    sessionNote,
    score: grounded.writes.score,
    clearScore: !grounded.writes.score && (state.written.score || !!state.writing?.score),
    written: {
      sets: writtenSets,
      values,
      notes: writtenNotes,
      sessionNote: ours ? wantNote : state.written.sessionNote,
      score: !!grounded.writes.score,
    },
  };
}

async function executeWrites(supabase: Admin, userId: string, note: NoteRow, ctx: GroundContext, plan: WritePlan): Promise<ServiceResult> {
  const { event_id: eventId, event_date: eventDate } = note;
  // Taken back first, each by its own key: a line the athlete deleted or
  // changed no longer has these sets (R3).
  const removed = await Promise.all(plan.staleSets.map(k => supabase
    .from('workout_set_logs')
    .delete()
    .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate)
    .eq('section', k.section).eq('exercise_id', k.exerciseId).eq('set_number', k.setNumber)));
  const removeErr = removed.find(r => r.error)?.error;
  if (removeErr) return writeFailure('[api/notes] remove sets', removeErr, 'Failed to save sets');

  const failed = await writeSessionSave(supabase, userId, eventId, eventDate, {
    setLogs: plan.setLogs, cardioLogs: [], removedSets: [], exerciseNotes: plan.exerciseNotes, sessionNote: plan.sessionNote,
  });
  if (failed) return writeFailure('[api/notes] write sets', failed, 'Failed to save sets');

  if (plan.score || plan.clearScore) {
    const score = plan.score;
    const { error } = await supabase
      .from('workout_sessions')
      .update({
        template_id: score ? ctx.event?.templateId ?? null : null,
        score_type: score?.type ?? null,
        score_time_seconds: score?.type === 'for-time' ? score.timeSeconds : null,
        score_rounds: score?.type === 'amrap' ? score.rounds : null,
        score_reps: score?.type === 'amrap' ? score.reps : null,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate);
    if (error) return writeFailure('[api/notes] score', error, 'Failed to save score');
  }
  return succeed(undefined);
}

/** Keep only what still names a line of the note: a changed line starts unconfirmed (R3). */
function pruneToLines(state: NoteState, view: NoteView): void {
  const identities = new Set(view.lines.map(l => l.identity));
  state.confirmed = state.confirmed.filter(id => identities.has(id));
  state.discarded = state.discarded.filter(id => identities.has(id));
  state.setCounts = Object.fromEntries(Object.entries(state.setCounts).filter(([id]) => identities.has(id)));
}

// ─── Parse (R4, R10, R12–R14, R28, R29) ───────────────────────────────────────

export interface ParseBody {
  eventId: string;
  eventDate: string;
  /** When the session really ended; an offline queue flushes late. */
  finishedAt?: Date;
}

export type ParseOutcome =
  /** Parsed and written. `replayed` when this text had already been parsed. */
  | { status: 'parsed'; replayed?: true }
  /** Another request holds the parse (R28). */
  | { status: 'pending' }
  /** The model did not answer, or its answer was not one. The note is kept; a later Finish parses it (R14). */
  | { status: 'failed'; reason: 'key-rejected' | 'model-unavailable' | 'unreadable-answer' }
  /** The note changed while it was being read; that reading was not stored (R28). */
  | { status: 'discarded' };

async function claimParse(supabase: Admin, userId: string, note: NoteRow): Promise<boolean> {
  const now = new Date();
  const claim = () => supabase
    .from('workout_notes')
    .update({ parse_status: 'pending', parse_claimed_at: now.toISOString() })
    .eq('user_id', userId).eq('event_id', note.event_id).eq('event_date', note.event_date)
    .eq('text_version', note.text_version);
  // One conditional update is the lock: whichever request's update matches
  // the row holds the parse. A claim older than five minutes may be taken.
  const fresh = await claim().neq('parse_status', 'pending').select('event_id');
  if (fresh.error) throw new Error(`parse claim failed: ${fresh.error.message}`);
  if (fresh.data?.length) return true;
  const stale = await claim()
    .eq('parse_status', 'pending')
    .lt('parse_claimed_at', new Date(now.getTime() - PENDING_TIMEOUT_MS).toISOString())
    .select('event_id');
  if (stale.error) throw new Error(`parse claim failed: ${stale.error.message}`);
  return !!stale.data?.length;
}

async function markFailed(supabase: Admin, userId: string, note: NoteRow): Promise<void> {
  const { error } = await supabase
    .from('workout_notes')
    .update({ parse_status: 'failed', parse_claimed_at: null })
    .eq('user_id', userId).eq('event_id', note.event_id).eq('event_date', note.event_date)
    .eq('text_version', note.text_version)
    .eq('parse_status', 'pending');
  if (error) console.error('[api/notes] marking the parse failed did not land:', error.message);
}

/**
 * Finish, as the tracker's Finish does (R29): stamp the end and the duration
 * and mark the workout complete. A session already finished keeps its times:
 * finishing an edited note again re-reads it and moves nothing (question 14).
 */
async function finishSession(supabase: Admin, userId: string, body: ParseBody, event: WorkoutEvent | null): Promise<ServiceResult> {
  const { eventId, eventDate } = body;
  let session = await loadSession(supabase, userId, eventId, eventDate);
  if (!session) {
    const started = await startSession(supabase, userId, eventId, eventDate, body.finishedAt ?? new Date());
    if (started) return writeFailure('[api/notes] session start', started, 'Failed to finish session');
    session = await loadSession(supabase, userId, eventId, eventDate);
  }
  if (!session) return fail(500, 'Failed to finish session');
  if (session.finished_at) return succeed(undefined);

  const startedMs = new Date(session.started_at as string).getTime();
  const finishedAt = body.finishedAt && body.finishedAt.getTime() >= startedMs ? body.finishedAt : new Date();
  const totalSeconds = Math.max(0, Math.round((finishedAt.getTime() - startedMs) / 1000));
  const stamped = await stampSessionFinished(supabase, userId, eventId, eventDate, finishedAt, totalSeconds);
  if (stamped) return writeFailure('[api/notes] finish', stamped, 'Failed to finish session');
  if (event) {
    const rows = buildCompletionRows(event, true);
    const completed = await recordCompletion(
      supabase, userId,
      rows.completionRow as unknown as Record<string, unknown>,
      rows.logRow as unknown as Record<string, unknown>,
    );
    if (!completed.ok) return completed;
  }
  return succeed(undefined);
}

async function callModel(
  supabase: Admin, userId: string, client: ModelClient,
  request: Parameters<typeof buildParseRequest>[0],
): Promise<Anthropic.Message> {
  return recordModelCall(
    supabase,
    { user_id: userId, model: NOTE_PARSE_MODEL, prompt_version: NOTE_PARSE_PROMPT_VERSION, mode: 'note_parse' },
    async () => {
      try {
        return await client.messages.create(buildParseRequest(request), { timeout: PARSE_TIMEOUT_MS, maxRetries: 0 });
      } catch (err) {
        // The class and the HTTP status, never the SDK's own message: it is
        // stored in coach_runs and logged, and it can quote the request.
        throw new ModelCallError(err);
      }
    },
  );
}

class ModelCallError extends Error {
  readonly status: number | null;
  constructor(cause: unknown) {
    const status = typeof (cause as { status?: unknown })?.status === 'number' ? (cause as { status: number }).status : null;
    const name = (cause as Error)?.constructor?.name ?? typeof cause;
    super(status ? `${name} ${status}` : name);
    this.status = status;
  }
  /** Why the athlete got no reading: their key, or the model. */
  get reason(): 'key-rejected' | 'model-unavailable' {
    return this.status === 401 || this.status === 403 ? 'key-rejected' : 'model-unavailable';
  }
}

const promptConventions = (rows: ConventionRow[]): PromptConvention[] => rows.map(r => ({ id: r.id, body: r.body }));

export async function parseNote(supabase: Admin, userId: string, body: ParseBody, client: ModelClient): Promise<ServiceResult<ParseOutcome>> {
  const { eventId, eventDate } = body;
  const note = await loadNote(supabase, userId, eventId, eventDate);
  if (!note) return fail(404, 'No note for this session');
  // An emptied note that was never read has nothing to finish. One that was
  // read is finished like any other: its sets come back out of the logs (R3).
  const blank = !note.raw_text.trim();
  if (blank && !stateOf(note).view) return fail(400, 'The note is empty');

  // Two Finish requests for the same text make one model call (R28).
  if (note.parse_status === 'parsed' && note.parse_text_version === note.text_version) {
    const state = stateOf(note);
    if (state.writing) {
      // The request that stored this reading died before its writes landed.
      const healed = await reconcile(supabase, userId, note, state, await loadGroundContext(supabase, userId, eventId, eventDate));
      if (!healed.ok) return healed;
    }
    return succeed({ status: 'parsed', replayed: true });
  }
  if (!(await claimParse(supabase, userId, note))) {
    const now = await loadNote(supabase, userId, eventId, eventDate);
    if (now && now.parse_status === 'parsed' && now.parse_text_version === now.text_version) {
      return succeed({ status: 'parsed', replayed: true });
    }
    return succeed(now && now.text_version !== note.text_version ? { status: 'discarded' } : { status: 'pending' });
  }

  let ctx: GroundContext;
  try {
    ctx = await loadGroundContext(supabase, userId, eventId, eventDate);
    // Finished whatever the parse does next: the athlete tapped Finish and left (R14, R29).
    const finished = await finishSession(supabase, userId, body, ctx.event);
    if (!finished.ok) {
      await markFailed(supabase, userId, note);
      return finished;
    }
  } catch (err) {
    await markFailed(supabase, userId, note);
    throw err;
  }

  const conventionIds = ctx.conventions.map(c => c.id);
  let modelLines: ReturnType<typeof modelLinesFrom> = [];
  // A note with no text has nothing for a model to read.
  if (!blank) {
    try {
      const message = await callModel(supabase, userId, client, {
        note: note.raw_text,
        conventions: promptConventions(ctx.conventions),
        library: ctx.library,
      });
      modelLines = modelLinesFrom(message, new Set(conventionIds));
    } catch (err) {
      const failure = err instanceof ModelCallError ? err : new ModelCallError(err);
      console.error('[api/notes] parse call failed:', failure.message);
      await markFailed(supabase, userId, note);
      return succeed({ status: 'failed', reason: failure.reason });
    }
  }
  if (!modelLines) {
    await markFailed(supabase, userId, note);
    return succeed({ status: 'failed', reason: 'unreadable-answer' });
  }

  const state = stateOf(note);
  state.positions = keepReadings(note, state, locatePositions(note.raw_text, modelLines).positions, ctx);
  state.conventionIds = conventionIds;
  delete state.pending;
  const { grounded, view } = ground(note, state, ctx);
  pruneToLines(state, view);
  const plan = await planWrites(supabase, userId, note, state, grounded, ctx);
  state.writing = plan.written;
  state.view = view;

  // Stored only if the text it read is still the current version (R28).
  const now = nextStamp(note.updated_at);
  const { data: stored, error: storeErr } = await supabase
    .from('workout_notes')
    .update({
      parse: toJson(state), parse_status: 'parsed', parse_text_version: note.text_version, parse_claimed_at: null,
      parsed_at: now, parse_model: NOTE_PARSE_MODEL, prompt_version: NOTE_PARSE_PROMPT_VERSION, updated_at: now,
    })
    .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate)
    .eq('text_version', note.text_version)
    .eq('parse_status', 'pending')
    .select('event_id');
  if (storeErr) {
    await markFailed(supabase, userId, note);
    return writeFailure('[api/notes] store parse', storeErr, 'Failed to store the parse');
  }
  if (!stored?.length) return succeed({ status: 'discarded' });
  note.updated_at = now;

  // A failure from here leaves `writing` on the stored reading, and the next
  // Finish or answer brings the logs in line before it does anything else.
  const wrote = await executeWrites(supabase, userId, note, ctx, plan);
  if (!wrote.ok) return wrote;
  state.written = plan.written;
  delete state.writing;
  const settled = await storeState(supabase, userId, note, state);
  if (!settled.ok && settled.status !== 409) return settled;
  return succeed({ status: 'parsed' });
}

/**
 * A line the athlete did not touch keeps the reading it had (R3): a second
 * Finish does not hand it to the model's new opinion, so a line they
 * confirmed or corrected stays as they left it. Only a line that is new, or
 * whose text or exercise changed, takes the fresh reading, and it starts
 * unconfirmed.
 */
function keepReadings(note: NoteRow, state: NoteState, fresh: LinePositions[], ctx: GroundContext): LinePositions[] {
  if (!state.view) return fresh;
  // Positions are offsets into the whole note, so a kept reading moves with its line.
  let offset = 0;
  const before = new Map<string, { text: string; start: number; position: LinePositions | undefined }>();
  for (const l of [...state.view.lines].sort((a, b) => a.index - b.index)) {
    before.set(l.identity, { text: l.text, start: offset, position: state.positions.find(p => p.line === l.index) });
    offset += l.text.length + 1;
  }
  const starts = splitLines(note.raw_text).map(l => l.span.start);
  const moved = (position: LinePositions, by: number, line: number): LinePositions => {
    const shift = (span: { start: number; end: number }) => ({ start: span.start + by, end: span.end + by });
    return {
      ...position, line,
      ...(position.name ? { name: shift(position.name) } : {}),
      parts: position.parts.map(part => ({ ...part, span: shift(part.span) })),
    };
  };
  const firstPass = ground(note, { ...state, positions: fresh }, ctx).view;
  const kept: LinePositions[] = [];
  const reread = new Set<string>();
  for (const line of firstPass.lines) {
    const old = before.get(line.identity);
    if (old && old.text === line.text) {
      if (old.position) kept.push(moved(old.position, starts[line.index] - old.start, line.index));
      continue;
    }
    const now = fresh.find(p => p.line === line.index);
    if (now) kept.push(now);
    // The same words with different spacing: read afresh, so no answer given
    // to the old reading carries to this one.
    if (old) reread.add(line.identity);
  }
  state.confirmed = state.confirmed.filter(id => !reread.has(id));
  state.discarded = state.discarded.filter(id => !reread.has(id));
  for (const id of reread) delete state.setCounts[id];
  return kept;
}

/** A stamp later than the row's last, so it can serve as the row's revision. */
function nextStamp(previous: string | null | undefined): string {
  const last = previous ? Date.parse(previous) : NaN;
  return new Date(Math.max(Date.now(), Number.isNaN(last) ? 0 : last + 1)).toISOString();
}

// ─── Resolve (R16, R31, R33, R36, R41) ────────────────────────────────────────

export type ResolveAction =
  /** Accept the line as read. */
  | { kind: 'confirm' }
  /** The typed name is this library entry. Saved as its alias. */
  | { kind: 'exercise'; definitionId: string }
  /** The typed name is a new exercise. */
  | { kind: 'new-exercise' }
  /** "What does this mean?": re-read the line with the athlete's sentence. Writes nothing. */
  | { kind: 'meaning'; meaning: string }
  /** Accept the re-read: write the sets and keep the sentence as a convention. */
  | { kind: 'confirm-meaning' }
  /** The answer to "How many sets?". */
  | { kind: 'sets'; count: number }
  /** The weight and the reps are the other way round. */
  | { kind: 'swap' }
  /** The line is not a set. */
  | { kind: 'discard' }
  /** Take a superset apart. Changes no set. */
  | { kind: 'ungroup' }
  /** "Not now" on a routine's Update offer. */
  | { kind: 'not-now'; routineId: string };

export interface ResolveBody {
  eventId: string;
  eventDate: string;
  /** The line, from 0. Not needed for `not-now`. */
  line?: number;
  action: ResolveAction;
}

/** A re-read shown for confirmation (R33). */
export interface MeaningPreview {
  line: number;
  meaning: string;
  /** Null when the model's re-read could not be found in the line. */
  reading: ViewLine | null;
}

/** 409: the note was edited after the parse the athlete is looking at. Finish reads it again. */
export const PARSE_NOT_CURRENT = 'note-changed-since-parse';
/** 409: the athlete already holds 20 conventions (R35). */
export const TOO_MANY_CONVENTIONS = 'too-many-conventions';

const CONFIRMABLE: ReadonlySet<Flag['reason']> = new Set([
  'orphan-number', 'ambiguous', 'role-not-logged', 'record', 'no-history', 'unlike-last-session',
]);

/** 409: another answer for this note landed first. The device reads the review again and repeats its own. */
export const NOTE_BUSY = 'note-answer-in-flight';

/**
 * Store the state if the row is as this request read it: same text, and no
 * other request's store since (`updated_at` is the row's revision; every
 * write to the row moves it). Two answers that overlap cannot both land on
 * the same reading and each write its own idea of the logs.
 */
async function storeState(supabase: Admin, userId: string, note: NoteRow, state: NoteState): Promise<ServiceResult> {
  const stamp = nextStamp(note.updated_at);
  const { data, error } = await supabase
    .from('workout_notes')
    .update({ parse: toJson(state), updated_at: stamp })
    .eq('user_id', userId).eq('event_id', note.event_id).eq('event_date', note.event_date)
    .eq('text_version', note.text_version)
    .eq('updated_at', note.updated_at)
    .select('event_id');
  if (error) return writeFailure('[api/notes] store state', error, 'Failed to save');
  if (data?.length) {
    note.updated_at = stamp;
    return succeed(undefined);
  }
  const now = await loadNote(supabase, userId, note.event_id, note.event_date);
  return fail(409, now && now.text_version === note.text_version ? NOTE_BUSY : PARSE_NOT_CURRENT);
}

/**
 * Ground again from the stored state and bring the logs in line. The
 * reading is stored first with what it is about to write, then the writes,
 * then what was written: a request that dies between leaves `writing`
 * behind, and the next one repeats the same writes before anything else.
 */
async function reconcile(supabase: Admin, userId: string, note: NoteRow, state: NoteState, ctx: GroundContext): Promise<ServiceResult<NoteView>> {
  const { grounded, view } = ground(note, state, ctx);
  const plan = await planWrites(supabase, userId, note, state, grounded, ctx);
  state.view = view;
  state.writing = plan.written;
  const claimed = await storeState(supabase, userId, note, state);
  if (!claimed.ok) return claimed;
  const wrote = await executeWrites(supabase, userId, note, ctx, plan);
  if (!wrote.ok) return wrote;
  state.written = plan.written;
  delete state.writing;
  const settled = await storeState(supabase, userId, note, state);
  if (!settled.ok) return settled;
  return succeed(view);
}

export async function resolveNote(
  supabase: Admin, userId: string, body: ResolveBody, client: ModelClient | null,
): Promise<ServiceResult<{ view: NoteView } | { preview: MeaningPreview }>> {
  const { eventId, eventDate, action } = body;
  const note = await loadNote(supabase, userId, eventId, eventDate);
  if (!note) return fail(404, 'No note for this session');
  if (note.parse_status !== 'parsed' || note.parse_text_version !== note.text_version) return fail(409, PARSE_NOT_CURRENT);
  const state = stateOf(note);
  let ctx = await loadGroundContext(supabase, userId, eventId, eventDate);
  if (state.writing) {
    // An earlier request stored its reading and died before its writes landed.
    const healed = await reconcile(supabase, userId, note, state, ctx);
    if (!healed.ok) return healed;
  }
  let { view } = ground(note, state, ctx);

  if (action.kind === 'not-now') {
    if (typeof action.routineId !== 'string' || !ctx.routines.some(r => r.id === action.routineId)) return fail(404, 'No such routine');
    if (!state.dismissedUpdates.includes(action.routineId)) state.dismissedUpdates.push(action.routineId);
    const done = await reconcile(supabase, userId, note, state, ctx);
    return done.ok ? succeed({ view: done.value }) : done;
  }

  const line = Number.isInteger(body.line) ? view.lines[body.line as number] : undefined;
  if (!line || line.kind === 'blank') return fail(400, 'No such line');
  const flagged = line.flags.map(f => f.reason);

  switch (action.kind) {
    case 'confirm': {
      if (!flagged.length) return fail(409, 'The line is not flagged');
      if (!flagged.every(r => CONFIRMABLE.has(r)) || line.match?.status !== 'resolved') {
        return fail(409, 'The line has no reading to confirm');
      }
      state.confirmed.push(line.identity);
      break;
    }
    case 'exercise':
    case 'new-exercise': {
      const exercise = view.exercises.find(e => e.key === line.exerciseKey);
      if (!exercise || exercise.match.status === 'resolved' || !flagged.includes('exercise')) {
        return fail(409, 'The line has no unknown exercise');
      }
      const typed = exercise.typedName.trim();
      const lines = exercise.lines;
      if (action.kind === 'exercise') {
        const entry = ctx.library.find(e => e.id === action.definitionId);
        if (!entry) return fail(404, 'No such exercise');
        // The typed name becomes an alias, so it resolves with no flag from now on (R16).
        const saved = await updateDefinition(
          supabase, userId, entry.id, { aliases: [...new Set([...entry.aliases, typed])] },
          { definition_name: entry.canonicalName, triggered_by: 'user' },
        );
        if (!saved.ok) return saved;
      } else {
        const id = slugifyName(typed);
        if (!id) return fail(400, 'The typed name cannot name an exercise');
        const created = await createDefinition(
          supabase, userId, { id, canonical_name: typed, category: 'strength', aliases: [] }, 'user',
        );
        if (!created.ok) return created;
      }
      ctx = await loadGroundContext(supabase, userId, eventId, eventDate);
      ({ view } = ground(note, state, ctx));
      // The name is answered and nothing else is: with the exercise known,
      // each line is judged against its history like any other, so a would-be
      // record still waits for its own confirmation (R11).
      if (action.kind === 'new-exercise') {
        // createDefinition answers a taken id as done; an archived entry holds it.
        if (view.lines[line.index].match?.status !== 'resolved') {
          return fail(409, 'An archived exercise already has this name. Restore it in the library, or choose another exercise.');
        }
        // Creating the exercise is the athlete saying these are its first sets.
        for (const i of lines) {
          const now = view.lines[i];
          if (now.flags.length && now.flags.every(f => f.reason === 'no-history') && now.match?.status === 'resolved') {
            state.confirmed.push(now.identity);
          }
        }
      }
      break;
    }
    case 'meaning': {
      const meaning = typeof action.meaning === 'string' ? action.meaning.trim() : '';
      if (!meaning || charCount(meaning) > MAX_CONVENTION_CHARS) {
        return fail(400, `A meaning is 1 to ${MAX_CONVENTION_CHARS} characters`);
      }
      if (!flagged.includes('orphan-number') && !flagged.includes('ambiguous')) {
        return fail(409, 'The line does not ask what it means');
      }
      if (!client) return fail(500, 'No model client');
      let reread: LinePositions | null = null;
      try {
        const message = await callModel(supabase, userId, client, {
          note: note.raw_text,
          conventions: promptConventions(ctx.conventions),
          library: ctx.library,
          only: { line: line.index + 1, meaning, conventionId: PENDING_CONVENTION },
        });
        const modelLines = modelLinesFrom(message, new Set([...ctx.conventions.map(c => c.id), PENDING_CONVENTION]));
        const located = locatePositions(note.raw_text, (modelLines ?? []).filter(l => l.line === line.index + 1));
        reread = located.positions[0] ?? null;
        // A re-read whose quotes are not in the line is no reading (R5).
        if (reread?.rejected) reread = null;
      } catch (err) {
        console.error('[api/notes] re-read call failed:', (err instanceof ModelCallError ? err : new ModelCallError(err)).message);
        return fail(502, 'The line could not be re-read; try again');
      }
      // Read under the stated meaning whether or not the model said so.
      if (reread) reread = { ...reread, conventionId: PENDING_CONVENTION, ambiguous: undefined };
      state.pending = { line: line.index, identity: line.identity, meaning, positions: reread };
      const stored = await storeState(supabase, userId, note, state);
      if (!stored.ok) return stored;
      const preview = reread ? ground(note, withReread(state, reread, PENDING_CONVENTION), ctx).view.lines[line.index] : null;
      return succeed({ preview: { line: line.index, meaning, reading: preview && !preview.flags.some(f => f.reason === 'rejected') ? preview : null } });
    }
    case 'confirm-meaning': {
      const pending = state.pending;
      if (!pending || pending.line !== line.index || pending.identity !== line.identity || !pending.positions) {
        return fail(409, 'There is no re-read to confirm');
      }
      if (ctx.conventions.length >= MAX_CONVENTIONS) return fail(409, TOO_MANY_CONVENTIONS);
      const { data, error } = await supabase
        .from('note_conventions')
        .insert({ user_id: userId, body: pending.meaning, example_line: clip(line.text, 2000) })
        .select('*')
        .maybeSingle();
      if (error || !data) return writeFailure('[api/notes] convention', error, 'Failed to save the convention');
      const convention = data as ConventionRow;
      const next = withReread(state, pending.positions, convention.id);
      state.positions = next.positions;
      state.conventionIds = next.conventionIds;
      delete state.pending;
      ctx = { ...ctx, conventions: [...ctx.conventions, convention] };
      ({ view } = ground(note, state, ctx));
      const now = view.lines[line.index];
      // Confirming the re-read confirms the line: what else it was held for, the athlete has seen.
      if (now.flags.length && now.flags.every(f => CONFIRMABLE.has(f.reason))) state.confirmed.push(now.identity);
      break;
    }
    case 'sets': {
      if (!line.howManySets) return fail(409, 'The line does not ask how many sets');
      if (!Number.isInteger(action.count) || action.count < 1 || action.count > 100) return fail(400, 'count is a whole number from 1 to 100');
      state.setCounts[line.identity] = action.count;
      break;
    }
    case 'swap': {
      const position = state.positions.find(p => p.line === line.index);
      const roles = new Set(position?.parts.map(p => p.role));
      if (!position || position.rejected || !roles.has('weight') || !roles.has('reps')) {
        return fail(409, 'The line has no weight and reps to swap');
      }
      position.parts = position.parts.map(p => (
        p.role === 'weight' ? { ...p, role: 'reps' as const } : p.role === 'reps' ? { ...p, role: 'weight' as const } : p
      ));
      position.ambiguous = undefined;
      ({ view } = ground(note, state, ctx));
      const now = view.lines[line.index];
      if (now.flags.some(f => !CONFIRMABLE.has(f.reason))) return fail(409, 'The line does not read the other way round');
      state.confirmed.push(now.identity);
      break;
    }
    case 'discard': {
      if (!flagged.length) return fail(409, 'The line is not flagged');
      state.discarded.push(line.identity);
      break;
    }
    case 'ungroup': {
      const group = view.supersets.find(s => s.lines.includes(line.index));
      if (!group) return fail(409, 'The line is in no superset');
      const key = group.exerciseKeys.join('|');
      if (!state.ungrouped.includes(key)) state.ungrouped.push(key);
      break;
    }
    default:
      return fail(400, 'Unknown action');
  }

  const done = await reconcile(supabase, userId, note, state, ctx);
  return done.ok ? succeed({ view: done.value }) : done;
}

/** A convention id that is no row's: the meaning the athlete stated and has not yet confirmed. */
const PENDING_CONVENTION = 'stated';

function withReread(state: NoteState, reread: LinePositions, conventionId: string): NoteState {
  return {
    ...state,
    positions: [...state.positions.filter(p => p.line !== reread.line), { ...reread, conventionId }],
    conventionIds: [...new Set([...state.conventionIds, conventionId])],
  };
}

// ─── Session lifecycle (R30) ──────────────────────────────────────────────────

/** Cancelling the session in the tracker keeps the note's text and clears its parse. */
export async function clearNoteParse(supabase: Admin, userId: string, eventId: string, eventDate: string): Promise<void> {
  const note = await loadNote(supabase, userId, eventId, eventDate).catch(() => null);
  if (!note) return;
  const state = stateOf(note);
  const kept = state.minted ? { ...emptyState(), minted: true } : null;
  const { error } = await supabase
    .from('workout_notes')
    .update({
      parse: kept ? toJson(kept) : null, parse_status: 'none', parse_text_version: null, parse_claimed_at: null,
      parsed_at: null, parse_model: null, prompt_version: null,
    })
    .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate);
  if (error) console.error('[api/notes] clearing the parse on cancel failed:', error.message);
}
