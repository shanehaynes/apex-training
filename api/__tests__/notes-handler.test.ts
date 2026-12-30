import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { notes, notesConventions, notesFlags, notesParse, notesResolve, notesReview, notesRoutines } from '../_lib/handlers/notes';
import { getSupabaseAdmin } from '../_lib/supabaseAdmin';
import { enforceRateLimit } from '../_lib/rateLimit';
import { getAnthropicKey } from '../_lib/anthropicKey';
import { makeAnthropicClient } from '../_lib/anthropicClient';
import { TIMESTAMP_WINDOW_BODY } from '../_lib/handlers/workoutSessions';
import { L } from '../../src/lib/notes/__tests__/helpers';
import { DATE, EVENT, model, rowsOf, sets, world } from './helpers/notesWorld';

vi.mock('../_lib/supabaseAdmin.js', () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock('../_lib/auth.js', () => ({ requireUser: vi.fn(async () => 'user-1') }));
vi.mock('../_lib/rateLimit.js', () => ({ enforceRateLimit: vi.fn(async () => true) }));
vi.mock('../_lib/anthropicKey.js', () => ({ getAnthropicKey: vi.fn() }));
vi.mock('../_lib/anthropicClient.js', () => ({ makeAnthropicClient: vi.fn() }));
vi.mock('../_lib/services/liveActivity.js', () => ({ endLiveActivities: vi.fn(async () => 0) }));

// The HTTP door of note logging (docs/specs/note-logging, R4, R10): the key,
// the throttle and the request shapes. What the services do is in
// notes-parse.test.ts and notes-resolve.test.ts.

const KEY = 'sk-ant-api03-THIS-IS-THE-SECRET-KEY';
const logged: string[] = [];

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<void> | void;

async function call(handler: Handler, method: string, body?: unknown, query: Record<string, string> = {}) {
  const out = { status: 200, body: undefined as unknown };
  const res = {
    status(code: number) { out.status = code; return res; },
    json(b: unknown) { out.body = b; return res; },
    send(b: unknown) { out.body = b; return res; },
    setHeader: () => res,
  } as unknown as VercelResponse;
  await handler({ method, headers: {}, body, query } as unknown as VercelRequest, res);
  return out;
}

let db: ReturnType<typeof world>['db'];

beforeEach(() => {
  logged.length = 0;
  for (const level of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
  }
  const w = world();
  db = w.db;
  vi.mocked(getSupabaseAdmin).mockReturnValue(w.supabase);
  vi.mocked(enforceRateLimit).mockReset().mockResolvedValue(true);
  vi.mocked(getAnthropicKey).mockReset().mockResolvedValue(KEY);
  vi.mocked(makeAnthropicClient).mockReset().mockReturnValue(model([]).client as never);
});

const NOTE = 'Bench press 185x5\nPush ups 20';
const LINES = [L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 'n:Push ups', 'r:20')];
const put = (text: string, baseVersion = 0) => call(notes, 'PUT', { clientId: EVENT, eventDate: DATE, text, baseVersion });

describe('Finish through the handler (R4, R10)', () => {
  it('makes one model call, on the key from getAnthropicKey, and the key appears nowhere', async () => {
    const fake = model(LINES);
    vi.mocked(makeAnthropicClient).mockReturnValue(fake.client as never);
    const saved = await put(NOTE);
    expect(saved).toMatchObject({ status: 200, body: { note: { textVersion: 1 }, minted: true } });
    const parsed = await call(notesParse, 'POST', { eventId: EVENT, eventDate: DATE });
    expect(parsed).toMatchObject({ status: 200, body: { status: 'parsed' } });
    expect(makeAnthropicClient).toHaveBeenCalledTimes(1);
    expect(makeAnthropicClient).toHaveBeenCalledWith(KEY);
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(enforceRateLimit).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'user-1', 'noteParse');
    expect(sets(db)).toEqual(['Bench Press 185 lb×5', 'Push-Ups ×20']);

    const review = await call(notesReview, 'GET', undefined, { eventId: EVENT, eventDate: DATE });
    const flags = await call(notesFlags, 'GET');
    const read = await call(notes, 'GET', undefined, { eventId: EVENT, eventDate: DATE });
    expect(read).toMatchObject({ status: 200, body: { note: { rawText: NOTE, parseStatus: 'parsed', parseTextVersion: 1 } } });
    const everything = JSON.stringify([saved, parsed, review, flags, read, db.tables, logged]);
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain('sk-ant-');
  });

  it('answers a missing key as the coach does, before any model call', async () => {
    vi.mocked(getAnthropicKey).mockResolvedValue(null);
    await put(NOTE);
    expect(await call(notesParse, 'POST', { eventId: EVENT, eventDate: DATE })).toEqual({ status: 402, body: 'anthropic-key-missing' });
    expect(makeAnthropicClient).not.toHaveBeenCalled();
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    // The note is kept and can still be saved without a key.
    expect(await put(`${NOTE}\n`, 1)).toMatchObject({ status: 200 });
  });

  it('does not log the key when the model call throws with it in the message', async () => {
    vi.mocked(makeAnthropicClient).mockReturnValue(model(new Error(`401 invalid x-api-key: ${KEY}`)).client as never);
    await put(NOTE);
    const parsed = await call(notesParse, 'POST', { eventId: EVENT, eventDate: DATE });
    expect(parsed).toMatchObject({ status: 200, body: { status: 'failed', reason: 'model-unavailable' } });
    expect(JSON.stringify([parsed, logged, db.tables])).not.toContain('SECRET');
  });

  it('answers 429 past the rate limit, with no model call', async () => {
    await put(NOTE);
    vi.mocked(enforceRateLimit).mockImplementation(async (_db, res) => { res.status(429).send('Too many requests'); return false; });
    expect(await call(notesParse, 'POST', { eventId: EVENT, eventDate: DATE })).toMatchObject({ status: 429 });
    expect(getAnthropicKey).not.toHaveBeenCalled();
    expect(makeAnthropicClient).not.toHaveBeenCalled();
  });

  it('asks the model on a stated meaning only, and on the parse throttle', async () => {
    vi.mocked(makeAnthropicClient).mockReturnValue(model([{ ...L(1, 'n:Bench press', 'w:185', 'r:5'), ambiguous: true }]).client as never);
    await put('Bench press 185x5');
    await call(notesParse, 'POST', { eventId: EVENT, eventDate: DATE });
    vi.mocked(makeAnthropicClient).mockClear();
    const confirmed = await call(notesResolve, 'POST', { eventId: EVENT, eventDate: DATE, line: 0, action: { kind: 'confirm' } });
    expect(confirmed).toMatchObject({ status: 200, body: { review: { lines: [{ flags: [] }] } } });
    expect(makeAnthropicClient).not.toHaveBeenCalled();
    expect(enforceRateLimit).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'user-1', 'writes');
    vi.mocked(getAnthropicKey).mockResolvedValue(null);
    expect(await call(notesResolve, 'POST', { eventId: EVENT, eventDate: DATE, line: 0, action: { kind: 'meaning', meaning: 'x' } }))
      .toEqual({ status: 402, body: 'anthropic-key-missing' });
    expect(enforceRateLimit).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'user-1', 'noteParse');
  });
});

describe('request shapes', () => {
  it('refuses what is not a save', async () => {
    expect(await call(notes, 'POST', {})).toMatchObject({ status: 405 });
    expect(await call(notes, 'PUT', { clientId: EVENT, eventDate: 'today', text: 'x', baseVersion: 0 })).toMatchObject({ status: 400 });
    expect(await call(notes, 'PUT', { clientId: EVENT, eventDate: '2026-13-45', text: 'x', baseVersion: 0 })).toMatchObject({ status: 400 });
    expect(await call(notesParse, 'POST', { eventId: EVENT, eventDate: '2026-02-30' })).toMatchObject({ status: 400 });
    expect(await call(notes, 'PUT', { clientId: EVENT, eventDate: DATE, text: 5, baseVersion: 0 })).toMatchObject({ status: 400 });
    expect(await call(notes, 'PUT', { clientId: EVENT, eventDate: DATE, text: 'x' })).toMatchObject({ status: 400 });
    expect(await call(notes, 'PUT', { clientId: 'bad id\r\n', eventDate: DATE, text: 'x', baseVersion: 0 })).toMatchObject({ status: 400 });
    expect(await call(notes, 'PUT', { eventDate: DATE, text: 'x', baseVersion: 0 })).toMatchObject({ status: 400 });
    expect(await call(notes, 'PUT', { clientId: EVENT, eventDate: DATE, text: 'x', baseVersion: 0, startedAt: '2019-01-01T00:00:00Z' }))
      .toEqual({ status: 400, body: TIMESTAMP_WINDOW_BODY });
    expect(db.tables.workout_notes ?? []).toEqual([]);
  });

  it('refuses a parse or an answer that names no session, and an unknown action', async () => {
    expect(await call(notesParse, 'GET')).toMatchObject({ status: 405 });
    expect(await call(notesParse, 'POST', { eventId: EVENT })).toMatchObject({ status: 400 });
    expect(await call(notesParse, 'POST', { eventId: 'nothing-here', eventDate: DATE })).toMatchObject({ status: 404 });
    expect(await call(notesResolve, 'POST', { eventId: EVENT, eventDate: DATE, line: 0, action: { kind: 'delete-everything' } })).toMatchObject({ status: 400 });
    expect(await call(notesResolve, 'POST', { eventId: EVENT, eventDate: DATE, line: 0, action: { kind: 'exercise' } })).toMatchObject({ status: 400 });
    expect(await call(notesReview, 'GET', undefined, { eventId: EVENT })).toMatchObject({ status: 400 });
    expect(await call(notesReview, 'GET', undefined, { eventId: EVENT, eventDate: DATE })).toMatchObject({ status: 404 });
    expect(await call(notes, 'GET', undefined, { eventId: EVENT, eventDate: DATE })).toEqual({ status: 200, body: { note: null } });
  });

  it('serves the routine and convention lists, and never creates a convention', async () => {
    expect(await call(notesRoutines, 'PUT', { name: 'Hip Warmup', body: 'Leg swings 10' })).toMatchObject({ status: 200, body: { routine: { name: 'Hip Warmup' } } });
    const id = (db.tables.note_routines[0] as { id: string }).id;
    expect(await call(notesRoutines, 'PUT', { id, name: 'Hip Opener' })).toMatchObject({ status: 200, body: { routine: { name: 'Hip Opener', body: 'Leg swings 10' } } });
    expect(await call(notesRoutines, 'PUT', { name: 'No body' })).toMatchObject({ status: 400 });
    expect(await call(notesRoutines, 'PUT', { name: 'Bench Press', body: 'x' })).toEqual({ status: 409, body: 'routine-name-is-exercise' });
    expect(await call(notesRoutines, 'GET')).toMatchObject({ status: 200, body: { routines: [{ id }] } });
    expect(await call(notesRoutines, 'DELETE', undefined, { id })).toMatchObject({ status: 200 });
    expect(await call(notesRoutines, 'DELETE')).toMatchObject({ status: 400 });
    expect(await call(notesConventions, 'PUT', { body: 'a rule of my own' })).toMatchObject({ status: 400 });
    expect(await call(notesConventions, 'GET')).toEqual({ status: 200, body: { conventions: [] } });
    expect(await call(notesConventions, 'DELETE', undefined, { id: 'missing' })).toMatchObject({ status: 404 });
    expect(await call(notesFlags, 'POST')).toMatchObject({ status: 405 });
  });
});

describe('no client calls Anthropic (R4)', () => {
  it('names no Anthropic host in the web or iOS sources', () => {
    const root = join(__dirname, '../..');
    let hits = '';
    try {
      hits = execFileSync('grep', ['-rIl', '--exclude-dir=node_modules', '--exclude-dir=.build', '--exclude-dir=__tests__', 'api.anthropic.com', 'src', 'ios'], { cwd: root, encoding: 'utf8' });
    } catch (err) {
      // grep exits 1 when it finds nothing, which is the pass.
      if ((err as { status?: number }).status !== 1) throw err;
    }
    expect(hits.trim()).toBe('');
  });
});
