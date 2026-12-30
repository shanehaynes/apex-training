// Integration tests for note logging against the LOCAL Supabase stack
// (docs/specs/note-logging): what the in-memory tests cannot show. The real
// tables, their keys and CHECKs; the conditional update that makes two Finish
// requests one model call on real Postgres; the workout delete that takes the
// note with it. The model is a fake; nothing here spends a token.
//
// Runs as its own throwaway user, removed afterwards.
//
// Requires: supabase start + scripts/db-reset-local.sh, then
//   APEX_LOCAL_SUPABASE=1 vitest run api/__tests__/integration
// Skipped entirely when APEX_LOCAL_SUPABASE is unset.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { notes, notesFlags, notesParse, notesResolve, notesReview, notesRoutines } from '../../_lib/handlers/notes';
import eventsHandler from '../../_lib/handlers/events';
import accountHandler from '../../_lib/handlers/account';
import acceptanceHandler from '../../_lib/handlers/termsAcceptance';
import { makeAnthropicClient } from '../../_lib/anthropicClient';
import { L } from '../../../src/lib/notes/__tests__/helpers';
import { model } from '../helpers/notesWorld';
// @ts-expect-error plain-JS helper shared with the seed scripts
import { localSupabaseEnv } from '../../../scripts/lib/localEnv.mjs';

vi.mock('../../_lib/anthropicKey.js', () => ({ getAnthropicKey: vi.fn(async () => 'sk-ant-test-not-a-key') }));
vi.mock('../../_lib/anthropicClient.js', () => ({ makeAnthropicClient: vi.fn() }));

const RUN = !!process.env.APEX_LOCAL_SUPABASE;
const DATE = '2026-06-16';

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<unknown> | unknown;

function call(handler: Handler, token: string, method: string, body?: unknown, query: Record<string, string> = {}) {
  const captured = { statusCode: 200, body: undefined as unknown };
  const written: Buffer[] = [];
  const res = {
    setHeader: () => res,
    status(code: number) { captured.statusCode = code; return res; },
    json(b: unknown) { captured.body = b; return res; },
    send(b: unknown) { captured.body = b; return res; },
    write(chunk: string | Buffer) { written.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')); return true; },
    end() { if (written.length) captured.body = Buffer.concat(written).toString('utf8'); return res; },
  } as unknown as VercelResponse;
  const req = { method, headers: { authorization: `Bearer ${token}` }, query, body, cookies: {} } as unknown as VercelRequest;
  return Promise.resolve(handler(req, res)).then(() => captured);
}

describe.skipIf(!RUN)('note logging against the local stack', () => {
  let admin: SupabaseClient;
  let token: string;
  let userId: string;
  const stamp = Date.now();
  const event = (n: number) => `itest-note-${stamp}-${n}`;

  const setRows = async (eventId: string) => {
    const { data, error } = await admin
      .from('workout_set_logs')
      .select('exercise_name, set_number, actual_weight, actual_reps')
      .eq('user_id', userId).eq('event_id', eventId)
      .order('exercise_name').order('set_number');
    if (error) throw new Error(error.message);
    return data;
  };
  const put = (eventId: string, text: string, baseVersion = 0) =>
    call(notes, token, 'PUT', { clientId: eventId, eventDate: DATE, text, baseVersion });
  const answerWith = (...lines: ReturnType<typeof L>[]) => {
    const fake = model(lines);
    vi.mocked(makeAnthropicClient).mockReturnValue(fake.client as never);
    return fake;
  };

  beforeAll(async () => {
    const env = localSupabaseEnv();
    process.env.VITE_SUPABASE_URL = env.url;
    process.env.SUPABASE_SERVICE_ROLE_KEY = env.serviceKey;
    admin = createClient(env.url, env.serviceKey, { auth: { persistSession: false } });

    const email = `notes-${stamp}@apex.local`;
    const password = 'apex-notes-password';
    const { data: created, error: createErr } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (createErr || !created.user) throw new Error(`user create failed: ${createErr?.message}`);
    userId = created.user.id;

    const res = await fetch(`${env.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: env.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error(`sign-in failed: ${await res.text()}`);
    token = (await res.json() as { access_token: string }).access_token;

    const accepted = await call(acceptanceHandler, token, 'POST', undefined);
    if (accepted.statusCode !== 200) throw new Error(`terms acceptance failed: ${String(accepted.body)}`);

    const { error: defErr } = await admin.from('exercise_definitions').insert([
      { user_id: userId, id: 'itest-bench', canonical_name: 'Bench Press', category: 'strength' },
      { user_id: userId, id: 'itest-pushups', canonical_name: 'Push-Ups', category: 'strength' },
      { user_id: userId, id: 'itest-row', canonical_name: 'Barbell Row', category: 'strength' },
      { user_id: userId, id: 'itest-curl', canonical_name: 'Hammer Curl', category: 'strength' },
    ]);
    if (defErr) throw new Error(`definitions seed failed: ${defErr.message}`);
  });

  afterAll(async () => {
    if (!admin || !userId) return;
    const { error } = await admin.auth.admin.deleteUser(userId);
    expect(error).toBeNull();
    // Deleting the account takes the notes, conventions and routines with it (R1, R35, R42).
    for (const table of ['workout_notes', 'note_conventions', 'note_routines'] as const) {
      const { data } = await admin.from(table).select('user_id').eq('user_id', userId);
      expect(data, table).toEqual([]);
    }
  });

  it('saves, finishes, holds a first-ever set, and writes it on confirm', async () => {
    const id = event(1);
    const note = 'Bench press 185x5 for 3\nPush ups 20';
    expect(await put(id, 'Bench')).toMatchObject({ statusCode: 200, body: { note: { textVersion: 1 }, minted: true } });
    expect(await put(id, 'Bench')).toMatchObject({ statusCode: 200, body: { note: { textVersion: 1 } } });
    expect(await put(id, note, 1)).toMatchObject({ statusCode: 200, body: { note: { textVersion: 2 } } });
    expect(await put(id, 'stale', 1)).toMatchObject({ statusCode: 409, body: 'stale-note-version' });

    answerWith(L(1, 'n:Bench press', 'w:185', 'r:5', 's:3'), L(2, 'n:Push ups', 'r:20'));
    expect(await call(notesParse, token, 'POST', { eventId: id, eventDate: DATE })).toMatchObject({ statusCode: 200, body: { status: 'parsed' } });
    // A new athlete has no history, so every set is a first and waits (R11).
    expect(await setRows(id)).toEqual([]);
    const flags = await call(notesFlags, token, 'GET');
    expect((flags.body as { flags: { eventId: string }[] }).flags.filter(f => f.eventId === id)).toHaveLength(2);

    const confirmed = await call(notesResolve, token, 'POST', { eventId: id, eventDate: DATE, line: 0, action: { kind: 'confirm' } });
    expect(confirmed.statusCode, String(confirmed.body)).toBe(200);
    expect(await setRows(id)).toEqual([1, 2, 3].map(n => ({ exercise_name: 'Bench Press', set_number: n, actual_weight: '185 lb', actual_reps: '5' })));

    const { data: stored } = await admin.from('workout_notes').select('raw_text, parse_status, parse_text_version').eq('user_id', userId).eq('event_id', id).single();
    expect(stored).toEqual({ raw_text: note, parse_status: 'parsed', parse_text_version: 2 });
    const { data: session } = await admin.from('workout_sessions').select('finished_at').eq('user_id', userId).eq('event_id', id).single();
    expect(session?.finished_at).toEqual(expect.any(String));
    const { data: runs } = await admin.from('coach_runs').select('mode').eq('user_id', userId);
    expect(runs).toEqual([{ mode: 'note_parse' }]);
  });

  it('makes one model call for two concurrent Finish requests (R28)', async () => {
    const id = event(2);
    await put(id, 'Bench press 185x5');
    const fake = answerWith(L(1, 'n:Bench press', 'w:185', 'r:5'));
    const results = await Promise.all([
      call(notesParse, token, 'POST', { eventId: id, eventDate: DATE }),
      call(notesParse, token, 'POST', { eventId: id, eventDate: DATE }),
      call(notesParse, token, 'POST', { eventId: id, eventDate: DATE }),
    ]);
    expect(results.map(r => r.statusCode)).toEqual([200, 200, 200]);
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(results.filter(r => (r.body as { status: string }).status === 'parsed' && !(r.body as { replayed?: boolean }).replayed)).toHaveLength(1);
  });

  it('lands two overlapping answers as one row per line, never a held line in the logs (R13)', async () => {
    const id = event(5);
    // Two exercises with no history: each first set waits for the athlete.
    await put(id, 'Barbell row 135x8\nHammer curl 30x10');
    answerWith(L(1, 'n:Barbell row', 'w:135', 'r:8'), L(2, 'n:Hammer curl', 'w:30', 'r:10'));
    await call(notesParse, token, 'POST', { eventId: id, eventDate: DATE });
    const before = (await setRows(id)).length;
    const confirm = (line: number) => call(notesResolve, token, 'POST', { eventId: id, eventDate: DATE, line, action: { kind: 'confirm' } });
    const answers = await Promise.all([confirm(0), confirm(1)]);
    const refused = answers.flatMap((a, line) => (a.statusCode === 200 ? [] : [{ line, a }]));
    for (const { a } of refused) expect(a).toMatchObject({ statusCode: 409, body: 'note-answer-in-flight' });
    expect(refused.length).toBeLessThan(2);
    // The rows in the logs are exactly the lines no longer held.
    const review = await call(notesReview, token, 'GET', undefined, { eventId: id, eventDate: DATE });
    const held = (review.body as { review: { lines: { flags: unknown[] }[] } }).review.lines.filter(l => l.flags.length).length;
    expect(before).toBe(0);
    expect(held).toBe(refused.length);
    expect((await setRows(id)).length).toBe(2 - held);
    for (const { line } of refused) expect((await confirm(line)).statusCode).toBe(200);
    expect((await setRows(id)).map(r => r.exercise_name)).toEqual(['Barbell Row', 'Hammer Curl']);
  });

  it('holds a routine to its limits in the handler and the database alike (R38)', async () => {
    const body = '💪'.repeat(1000);
    const saved = await call(notesRoutines, token, 'PUT', { name: `Routine ${stamp}`, body });
    expect(saved.statusCode, String(saved.body)).toBe(200);
    expect(await call(notesRoutines, token, 'PUT', { name: `Too long ${stamp}`, body: `${body}x` })).toMatchObject({ statusCode: 400 });
    expect(await call(notesRoutines, token, 'PUT', { name: `routine  ${stamp}`, body: 'Plank 60s' })).toMatchObject({ statusCode: 409, body: 'routine-name-taken' });
    expect(await call(notesRoutines, token, 'PUT', { name: 'bench press', body: 'Plank 60s' })).toMatchObject({ statusCode: 409, body: 'routine-name-is-exercise' });
    const { data } = await admin.from('note_routines').select('body').eq('user_id', userId);
    expect(data).toEqual([{ body }]);
  });

  it('exports the note byte for byte, with the conventions and routines (R1, R35, R42)', async () => {
    const id = event(4);
    const text = '  Bench press 185x5 for 3 \u{1F4AA}\r\n\tPush ups 20  \n\nna\u00efve caf\u00e9 \u2014 "quoted" \\ back\n';
    await put(id, text);
    answerWith(L(1, 'n:Bench press', 'w:185', 'r:5', 's:3'), L(2, 'n:Push ups', 'r:20'));
    await call(notesParse, token, 'POST', { eventId: id, eventDate: DATE });
    const { error: convErr } = await admin.from('note_conventions').insert({ user_id: userId, body: 'a number in brackets is rounds' });
    expect(convErr).toBeNull();

    const exported = await call(accountHandler, token, 'GET');
    expect(exported.statusCode).toBe(200);
    const data = (JSON.parse(exported.body as string) as { data: Record<string, Record<string, unknown>[]> }).data;
    expect(data.workout_notes.find(n => n.event_id === id)?.raw_text).toBe(text);
    expect(data.note_conventions.map(c => c.body)).toEqual(['a number in brackets is rounds']);
    expect(data.note_routines.map(r => r.name)).toEqual([`Routine ${stamp}`]);
  });

  it('deletes the note with its workout (R30)', async () => {
    const id = event(3);
    await put(id, 'Push ups 20');
    answerWith(L(1, 'n:Push ups', 'r:20'));
    await call(notesParse, token, 'POST', { eventId: id, eventDate: DATE });
    expect(await call(notesReview, token, 'GET', undefined, { eventId: id, eventDate: DATE })).toMatchObject({ statusCode: 200 });
    const deleted = await call(eventsHandler, token, 'DELETE', { log: { event_title: 'Workout', triggered_by: 'user' } }, { id });
    expect(deleted.statusCode, String(deleted.body)).toBe(200);
    const { data } = await admin.from('workout_notes').select('event_id').eq('user_id', userId).eq('event_id', id);
    expect(data).toEqual([]);
    expect(await call(notesReview, token, 'GET', undefined, { eventId: id, eventDate: DATE })).toMatchObject({ statusCode: 404 });
  });
});
