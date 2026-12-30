import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSupabaseAdmin } from '../supabaseAdmin.js';
import { requireUser } from '../auth.js';
import { enforceRateLimit, type RateLimitBucket } from '../rateLimit.js';
import { getAnthropicKey } from '../anthropicKey.js';
import { makeAnthropicClient } from '../anthropicClient.js';
import { EVENT_ID_PATTERN } from '../allowlist.js';
import { sendFailure } from '../services/result.js';
import { loadNote, noteWire, parseNote, resolveNote, saveNote, type ResolveAction } from '../services/notes.js';
import {
  buildReview, changeRoutine, deleteConvention, deleteRoutine, editConvention, listConventions, listOpenFlags,
  listRoutines, saveRoutine,
} from '../services/noteLists.js';
import { TIMESTAMP_WINDOW_BODY } from './workoutSessions.js';

// Note logging (docs/specs/note-logging). Seven routes, one segment each
// because dev/vercelApiPlugin.ts rejects nested /api paths:
//
//   GET  /api/notes?eventId&eventDate   the note and whether its parse is of this text
//   PUT  /api/notes                     save raw text; a blank note mints its workout
//   POST /api/notes-parse               Finish: one model call, then code (R4)
//   POST /api/notes-resolve             the athlete's answer on one line (R16, R33, R36)
//   GET  /api/notes-review?eventId&eventDate   the whole reading, with each heading's offer (R43)
//   GET  /api/notes-flags               every open flag across sessions (R17)
//   GET · PUT · DELETE /api/notes-conventions   the athlete's shorthand (R35)
//   GET · PUT · DELETE /api/notes-routines      saved routines (R38, R41, R42)
//
// workout_notes, note_conventions and note_routines have no owner policy
// (phase62), so these are a client's only door to them. The model is called
// on the athlete's own key, read here and handed to the SDK and nowhere else.

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day: `2026-13-45` has the shape and is none. */
const isDate = (value: unknown): value is string =>
  typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const MAX_PAST_MS = 7 * 24 * 3600 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Admin client, caller and throttle, or null after answering. */
async function enter(req: VercelRequest, res: VercelResponse, bucket: RateLimitBucket): Promise<{ supabase: Admin; userId: string } | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).send('Supabase admin client not configured');
    return null;
  }
  const userId = await requireUser(req, res);
  if (!userId) return null;
  if (!(await enforceRateLimit(supabase, res, userId, bucket))) return null;
  return { supabase, userId };
}

/** The session a request names, or null after a 400. */
function sessionKey(res: VercelResponse, source: { eventId?: unknown; eventDate?: unknown }): { eventId: string; eventDate: string } | null {
  const { eventId, eventDate } = source;
  if (typeof eventId !== 'string' || !EVENT_ID_PATTERN.test(eventId) || !isDate(eventDate)) {
    res.status(400).send('Needs an eventId and a YYYY-MM-DD eventDate');
    return null;
  }
  return { eventId, eventDate };
}

/** An optional client timestamp: undefined when absent, null after the 400 the write queue knows. */
function clientTimestamp(res: VercelResponse, value: unknown): Date | null | undefined {
  if (value === undefined || value === null) return undefined;
  const t = typeof value === 'string' ? Date.parse(value) : NaN;
  const now = Date.now();
  if (Number.isNaN(t) || t < now - MAX_PAST_MS || t > now + MAX_FUTURE_MS) {
    res.status(400).send(TIMESTAMP_WINDOW_BODY);
    return null;
  }
  return new Date(t);
}

/** The athlete's key as a model client, or null after answering as the coach does without one. */
async function modelClient(res: VercelResponse, supabase: Admin, userId: string) {
  let apiKey: string | null;
  try {
    apiKey = await getAnthropicKey(supabase, userId);
  } catch (err) {
    console.error('[api/notes] key lookup failed:', err instanceof Error ? err.message : err);
    res.status(500).send('Failed to load API key');
    return null;
  }
  if (!apiKey) {
    res.status(402).send('anthropic-key-missing');
    return null;
  }
  return makeAnthropicClient(apiKey);
}

export async function notes(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'GET') {
    const ctx = await enter(req, res, 'reads');
    if (!ctx) return;
    const key = sessionKey(res, { eventId: first(req.query.eventId as string | string[]), eventDate: first(req.query.eventDate as string | string[]) });
    if (!key) return;
    const row = await loadNote(ctx.supabase, ctx.userId, key.eventId, key.eventDate);
    res.status(200).json({ note: row ? noteWire(row) : null });
    return;
  }
  if (req.method !== 'PUT') {
    res.status(405).send('Method not allowed');
    return;
  }
  // Autosave fires on every pause in typing: the tracker's bucket, for the same reason.
  const ctx = await enter(req, res, 'tracker');
  if (!ctx) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!isDate(body.eventDate)) {
    res.status(400).send('eventDate must be a YYYY-MM-DD date');
    return;
  }
  if (typeof body.text !== 'string') {
    res.status(400).send('text must be a string');
    return;
  }
  if (!Number.isInteger(body.baseVersion) || (body.baseVersion as number) < 0) {
    res.status(400).send('baseVersion must be the text version this save edited, or 0');
    return;
  }
  for (const field of ['eventId', 'clientId'] as const) {
    if (body[field] !== undefined && (typeof body[field] !== 'string' || !EVENT_ID_PATTERN.test(body[field] as string))) {
      res.status(400).send(`${field} is not a valid id`);
      return;
    }
  }
  const startedAt = clientTimestamp(res, body.startedAt);
  if (startedAt === null) return;
  const result = await saveNote(ctx.supabase, ctx.userId, {
    eventId: body.eventId as string | undefined,
    clientId: body.clientId as string | undefined,
    eventDate: body.eventDate,
    text: body.text,
    baseVersion: body.baseVersion as number,
    startedAt,
  });
  if (!result.ok) return sendFailure(res, result);
  res.status(200).json(result.value);
}

export async function notesParse(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).send('Method not allowed');
    return;
  }
  const ctx = await enter(req, res, 'noteParse');
  if (!ctx) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const key = sessionKey(res, body);
  if (!key) return;
  const finishedAt = clientTimestamp(res, body.finishedAt);
  if (finishedAt === null) return;
  const client = await modelClient(res, ctx.supabase, ctx.userId);
  if (!client) return;
  const result = await parseNote(ctx.supabase, ctx.userId, { ...key, finishedAt }, client);
  if (!result.ok) return sendFailure(res, result);
  res.status(200).json(result.value);
}

const ACTION_KINDS: ReadonlySet<string> = new Set([
  'confirm', 'exercise', 'new-exercise', 'meaning', 'confirm-meaning', 'sets', 'swap', 'discard', 'ungroup', 'not-now',
]);

export async function notesResolve(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).send('Method not allowed');
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const action = body.action as ResolveAction | undefined;
  // A stated meaning is one model call on the athlete's key; everything else is a write.
  const asksModel = action?.kind === 'meaning';
  const ctx = await enter(req, res, asksModel ? 'noteParse' : 'writes');
  if (!ctx) return;
  if (!action || typeof action !== 'object' || !ACTION_KINDS.has(action.kind)) {
    res.status(400).send('Unknown action');
    return;
  }
  const key = sessionKey(res, body);
  if (!key) return;
  if (action.kind === 'exercise' && typeof action.definitionId !== 'string') {
    res.status(400).send('exercise needs a definitionId');
    return;
  }
  const client = asksModel ? await modelClient(res, ctx.supabase, ctx.userId) : null;
  if (asksModel && !client) return;
  const result = await resolveNote(ctx.supabase, ctx.userId, { ...key, line: body.line as number | undefined, action }, client);
  if (!result.ok) return sendFailure(res, result);
  if ('preview' in result.value) {
    res.status(200).json({ preview: result.value.preview });
    return;
  }
  const review = await buildReview(ctx.supabase, ctx.userId, key.eventId, key.eventDate);
  if (!review.ok) return sendFailure(res, review);
  res.status(200).json({ review: review.value });
}

export async function notesReview(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.status(405).send('Method not allowed');
    return;
  }
  const ctx = await enter(req, res, 'reads');
  if (!ctx) return;
  const key = sessionKey(res, { eventId: first(req.query.eventId as string | string[]), eventDate: first(req.query.eventDate as string | string[]) });
  if (!key) return;
  const review = await buildReview(ctx.supabase, ctx.userId, key.eventId, key.eventDate);
  if (!review.ok) return sendFailure(res, review);
  res.status(200).json({ review: review.value });
}

export async function notesFlags(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.status(405).send('Method not allowed');
    return;
  }
  const ctx = await enter(req, res, 'reads');
  if (!ctx) return;
  res.status(200).json({ flags: await listOpenFlags(ctx.supabase, ctx.userId) });
}

export async function notesConventions(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'PUT' && req.method !== 'DELETE') {
    res.status(405).send('Method not allowed');
    return;
  }
  const ctx = await enter(req, res, req.method === 'GET' ? 'reads' : 'writes');
  if (!ctx) return;
  if (req.method === 'GET') {
    res.status(200).json({ conventions: await listConventions(ctx.supabase, ctx.userId) });
    return;
  }
  if (req.method === 'DELETE') {
    const id = first(req.query.id as string | string[]);
    if (!id) {
      res.status(400).send('Missing id');
      return;
    }
    const result = await deleteConvention(ctx.supabase, ctx.userId, id);
    if (!result.ok) return sendFailure(res, result);
    res.status(200).json({ ok: true });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  // No create: a convention comes only from an answer confirmed on a line (R33).
  if (typeof body.id !== 'string' || typeof body.body !== 'string') {
    res.status(400).send('Needs the id of a convention and its new body');
    return;
  }
  const result = await editConvention(ctx.supabase, ctx.userId, body.id, body.body);
  if (!result.ok) return sendFailure(res, result);
  res.status(200).json({ convention: result.value });
}

export async function notesRoutines(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'PUT' && req.method !== 'DELETE') {
    res.status(405).send('Method not allowed');
    return;
  }
  const ctx = await enter(req, res, req.method === 'GET' ? 'reads' : 'writes');
  if (!ctx) return;
  if (req.method === 'GET') {
    res.status(200).json({ routines: await listRoutines(ctx.supabase, ctx.userId) });
    return;
  }
  if (req.method === 'DELETE') {
    const id = first(req.query.id as string | string[]);
    if (!id) {
      res.status(400).send('Missing id');
      return;
    }
    const result = await deleteRoutine(ctx.supabase, ctx.userId, id);
    if (!result.ok) return sendFailure(res, result);
    res.status(200).json({ ok: true });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  for (const field of ['id', 'name', 'body'] as const) {
    if (body[field] !== undefined && typeof body[field] !== 'string') {
      res.status(400).send(`${field} must be a string`);
      return;
    }
  }
  const { id, name, body: lines } = body as { id?: string; name?: string; body?: string };
  if (!id && (name === undefined || lines === undefined)) {
    res.status(400).send('A new routine needs a name and a body');
    return;
  }
  const result = id
    ? await changeRoutine(ctx.supabase, ctx.userId, id, { name, body: lines })
    : await saveRoutine(ctx.supabase, ctx.userId, { name: name!, body: lines! });
  if (!result.ok) return sendFailure(res, result);
  res.status(200).json({ routine: result.value });
}
