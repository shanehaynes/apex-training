import type { getSupabaseAdmin } from '../supabaseAdmin.js';
import { writeFailure } from '../pgError.js';
import { fail, succeed, type ServiceResult } from './result.js';
import {
  loadConventions, loadLibrary, loadNote, loadRoutines, noteWire, stateOf,
  MAX_CONVENTION_CHARS,
  type ConventionRow, type NoteRow, type NoteState, type NoteWire, type RoutineRow, type ViewLine,
} from './notes.js';
import { sameName, type GroundedNote, type GroundedScore, type NoteLibraryEntry } from '../../../src/lib/notes/index.js';

// The athlete's conventions (R35) and routines (R38, R41, R42), and the two
// reads a client makes of a parsed note: the review (R15, R43) and the open
// flags (R17). The limits a row cannot be judged by alone live here, because
// they need the athlete's other rows or the name normaliser (phase62).

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

const charCount = (text: string) => [...text].length;

// ─── Conventions (R35) ────────────────────────────────────────────────────────

export interface ConventionWire {
  id: string;
  body: string;
  exampleLine: string | null;
  updatedAt: string;
}

const conventionWire = (row: ConventionRow): ConventionWire => ({
  id: row.id, body: row.body, exampleLine: row.example_line, updatedAt: row.updated_at,
});

export async function listConventions(supabase: Admin, userId: string): Promise<ConventionWire[]> {
  return (await loadConventions(supabase, userId)).map(conventionWire);
}

/**
 * Edit the sentence of a convention the athlete holds. There is no create
 * here: a convention comes only from an answer confirmed on a real line (R33).
 */
export async function editConvention(supabase: Admin, userId: string, id: string, body: string): Promise<ServiceResult<ConventionWire>> {
  const text = body.trim();
  if (!text || charCount(text) > MAX_CONVENTION_CHARS) return fail(400, `A convention is 1 to ${MAX_CONVENTION_CHARS} characters`);
  const { data, error } = await supabase
    .from('note_conventions')
    .update({ body: text, updated_at: new Date().toISOString() })
    .eq('user_id', userId).eq('id', id)
    .select('*');
  if (error) return writeFailure('[api/notes] convention edit', error, 'Failed to save the convention');
  const row = (data as ConventionRow[] | null)?.[0];
  return row ? succeed(conventionWire(row)) : fail(404, 'No such convention');
}

/** Deleting changes no saved set; it stops applying from the next parse. */
export async function deleteConvention(supabase: Admin, userId: string, id: string): Promise<ServiceResult> {
  const { data, error } = await supabase
    .from('note_conventions')
    .delete()
    .eq('user_id', userId).eq('id', id)
    .select('id');
  if (error) return writeFailure('[api/notes] convention delete', error, 'Failed to delete the convention');
  return data?.length ? succeed(undefined) : fail(404, 'No such convention');
}

// ─── Routines (R38, R41, R42) ─────────────────────────────────────────────────

export const MAX_ROUTINES = 50;
export const MAX_ROUTINE_LINES = 20;
export const MAX_ROUTINE_CHARS = 1000;
export const ROUTINE_NAME_MIN = 3;
export const ROUTINE_NAME_MAX = 60;

/** 409 bodies a client detects by status and token, on the `anthropic-key-missing` convention. */
export const ROUTINE_NAME_TAKEN = 'routine-name-taken';
export const ROUTINE_NAME_IS_EXERCISE = 'routine-name-is-exercise';
export const TOO_MANY_ROUTINES = 'too-many-routines';

export interface RoutineWire {
  id: string;
  name: string;
  body: string;
  updatedAt: string;
}

const routineWire = (row: RoutineRow): RoutineWire => ({ id: row.id, name: row.name, body: row.body, updatedAt: row.updated_at });

export async function listRoutines(supabase: Admin, userId: string): Promise<RoutineWire[]> {
  return (await loadRoutines(supabase, userId)).map(routineWire);
}

/** Why a name or a body is outside R38's limits, or null. Characters are counted as Postgres counts them. */
export function routineProblem(name: string | undefined, body: string | undefined): string | null {
  if (name !== undefined) {
    const length = charCount(name);
    if (length < ROUTINE_NAME_MIN || length > ROUTINE_NAME_MAX) {
      return `A routine's name is ${ROUTINE_NAME_MIN} to ${ROUTINE_NAME_MAX} characters`;
    }
  }
  if (body !== undefined) {
    const lines = body.split('\n');
    if (!body.trim()) return 'A routine needs at least one line';
    if (lines.some(l => l.trim() === '')) return 'A routine has no blank line among its lines';
    if (lines.length > MAX_ROUTINE_LINES) return `A routine holds at most ${MAX_ROUTINE_LINES} lines`;
    if (charCount(body) > MAX_ROUTINE_CHARS) return `A routine holds at most ${MAX_ROUTINE_CHARS} characters`;
  }
  return null;
}

const isLibraryName = (name: string, library: NoteLibraryEntry[]) =>
  library.some(e => [e.canonicalName, ...e.aliases].some(n => sameName(n, name)));

/** Save a new routine: the heading as its name, the lines under it as typed (R38). */
export async function saveRoutine(supabase: Admin, userId: string, input: { name: string; body: string }): Promise<ServiceResult<RoutineWire>> {
  const name = input.name.trim();
  const problem = routineProblem(name, input.body);
  if (problem) return fail(400, problem);
  const [routines, library] = await Promise.all([loadRoutines(supabase, userId), loadLibrary(supabase, userId)]);
  // Names are compared as R7 step 1 compares them, at each write: no
  // normalised copy is stored, so a change to the normaliser leaves no stale key.
  if (routines.some(r => sameName(r.name, name))) return fail(409, ROUTINE_NAME_TAKEN);
  if (isLibraryName(name, library)) return fail(409, ROUTINE_NAME_IS_EXERCISE);
  if (routines.length >= MAX_ROUTINES) return fail(409, TOO_MANY_ROUTINES);
  const { data, error } = await supabase
    .from('note_routines')
    .insert({ user_id: userId, name, body: input.body })
    .select('*')
    .maybeSingle();
  if (error || !data) return writeFailure('[api/notes] routine save', error, 'Failed to save the routine');
  return succeed(routineWire(data as RoutineRow));
}

/** Rename a routine, edit its lines, or both (R41's Update, R42). Changes no note and no set. */
export async function changeRoutine(
  supabase: Admin, userId: string, id: string, input: { name?: string; body?: string },
): Promise<ServiceResult<RoutineWire>> {
  const name = input.name?.trim();
  if (name === undefined && input.body === undefined) return fail(400, 'Nothing to change');
  const problem = routineProblem(name, input.body);
  if (problem) return fail(400, problem);
  const routines = await loadRoutines(supabase, userId);
  if (!routines.some(r => r.id === id)) return fail(404, 'No such routine');
  if (name !== undefined && routines.some(r => r.id !== id && sameName(r.name, name))) return fail(409, ROUTINE_NAME_TAKEN);
  const { data, error } = await supabase
    .from('note_routines')
    .update({
      ...(name !== undefined ? { name } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId).eq('id', id)
    .select('*');
  if (error) return writeFailure('[api/notes] routine change', error, 'Failed to save the routine');
  const row = (data as RoutineRow[] | null)?.[0];
  return row ? succeed(routineWire(row)) : fail(404, 'No such routine');
}

export async function deleteRoutine(supabase: Admin, userId: string, id: string): Promise<ServiceResult> {
  const { data, error } = await supabase
    .from('note_routines')
    .delete()
    .eq('user_id', userId).eq('id', id)
    .select('id');
  if (error) return writeFailure('[api/notes] routine delete', error, 'Failed to delete the routine');
  return data?.length ? succeed(undefined) : fail(404, 'No such routine');
}

// ─── The review read (R15, R43) ───────────────────────────────────────────────

export type HeadingOffer = 'save' | 'fill' | 'update';

export interface ReviewHeading {
  line: number;
  text: string;
  /** The lines under it, as typed. */
  body: string[];
  /** What the title offers now, against the athlete's routines as they are now (R43). */
  offer: HeadingOffer | null;
  /** The routine `fill` and `update` are about. */
  routine?: RoutineWire;
}

export interface ReviewLine extends ViewLine {
  definitionId?: string;
  /** The library's name, where the typed one matched by anything but the same words (R15). */
  libraryName?: string;
  /** The sentence of the convention the line was read with (R34). */
  convention?: string;
}

export interface NoteReview {
  note: NoteWire;
  /** False when the text was edited after this reading: Finish reads it again (R3). */
  parseIsCurrent: boolean;
  lines: ReviewLine[];
  exercises: GroundedNote['exercises'];
  supersets: GroundedNote['supersets'];
  headings: ReviewHeading[];
  score: GroundedScore | null;
}

const sameLines = (typed: string[], saved: string) => {
  const a = typed.map(l => l.trim());
  const b = saved.split('\n').map(l => l.trim());
  return a.length === b.length && a.every((l, i) => l === b[i]);
};

function headingOffers(
  state: NoteState, finishedAt: string | null, routines: RoutineRow[], library: NoteLibraryEntry[],
): ReviewHeading[] {
  return (state.view?.headings ?? []).map(h => {
    const base = { line: h.line, text: h.text, body: h.body };
    const routine = routines.find(r => sameName(r.name, h.text));
    if (routine) {
      // A routine's name standing alone is not filled at Finish; the athlete is asked (R40).
      if (h.body.length === 0) return { ...base, offer: 'fill' as const, routine: routineWire(routine) };
      // Only a note finished after the routine last changed may offer to change it (R41).
      const newer = !!finishedAt && Date.parse(finishedAt) > Date.parse(routine.updated_at);
      const update = newer && !sameLines(h.body, routine.body) && !state.dismissedUpdates.includes(routine.id)
        && routineProblem(undefined, h.body.join('\n')) === null;
      return { ...base, offer: update ? 'update' as const : null, routine: routineWire(routine) };
    }
    const savable = h.body.length > 0
      && routineProblem(h.text.trim(), h.body.join('\n')) === null
      && !isLibraryName(h.text, library)
      && routines.length < MAX_ROUTINES;
    return { ...base, offer: savable ? 'save' as const : null };
  });
}

export async function buildReview(supabase: Admin, userId: string, eventId: string, eventDate: string): Promise<ServiceResult<NoteReview>> {
  const note = await loadNote(supabase, userId, eventId, eventDate);
  if (!note) return fail(404, 'No note for this session');
  const state = stateOf(note);
  const [routines, library, conventions, session] = await Promise.all([
    loadRoutines(supabase, userId),
    loadLibrary(supabase, userId),
    loadConventions(supabase, userId),
    supabase
      .from('workout_sessions')
      .select('finished_at')
      .eq('user_id', userId).eq('event_id', eventId).eq('event_date', eventDate)
      .maybeSingle(),
  ]);
  const view = state.view;
  const byId = new Map(library.map(e => [e.id, e]));
  const sentences = new Map(conventions.map(c => [c.id, c.body]));
  const ungrouped = new Set(state.ungrouped);
  return succeed({
    note: noteWire(note),
    parseIsCurrent: note.parse_status === 'parsed' && note.parse_text_version === note.text_version,
    lines: (view?.lines ?? []).map(line => {
      const match = line.match?.status === 'resolved' ? line.match : null;
      return {
        ...line,
        ...(match ? { definitionId: match.definitionId } : {}),
        ...(match && match.step > 1 && line.name ? { libraryName: byId.get(match.definitionId)?.canonicalName } : {}),
        ...(line.conventionId && sentences.has(line.conventionId) ? { convention: sentences.get(line.conventionId) } : {}),
      };
    }),
    exercises: view?.exercises ?? [],
    supersets: (view?.supersets ?? []).filter(s => !ungrouped.has(s.exerciseKeys.join('|'))),
    headings: headingOffers(state, (session.data as { finished_at: string | null } | null)?.finished_at ?? null, routines, library),
    score: view?.score ?? null,
  });
}

// ─── Open flags (R17) ─────────────────────────────────────────────────────────

export interface OpenFlag {
  eventId: string;
  eventDate: string;
  line: number;
  text: string;
  reasons: string[];
  /** R36's question: the set typed is saved; this asks whether there were more. */
  howManySets: boolean;
}

/** Every unresolved flag across the athlete's notes, newest session first. An offer (R40) is not a flag. */
export async function listOpenFlags(supabase: Admin, userId: string): Promise<OpenFlag[]> {
  const { data, error } = await supabase
    .from('workout_notes')
    .select('event_id,event_date,parse')
    .eq('user_id', userId).eq('parse_status', 'parsed')
    .order('event_date', { ascending: false });
  if (error) throw new Error(`workout_notes fetch failed: ${error.message}`);
  const flags: OpenFlag[] = [];
  for (const row of (data ?? []) as Pick<NoteRow, 'event_id' | 'event_date' | 'parse'>[]) {
    for (const line of stateOf(row).view?.lines ?? []) {
      const held = line.flags.length > 0 && !line.discarded;
      if (!held && !line.howManySets) continue;
      flags.push({
        eventId: row.event_id, eventDate: row.event_date, line: line.index, text: line.text,
        reasons: held ? line.flags.map(f => f.reason) : [], howManySets: line.howManySets,
      });
    }
  }
  return flags;
}
