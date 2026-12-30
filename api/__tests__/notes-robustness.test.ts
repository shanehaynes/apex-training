import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTE_BUSY, parseNote, resolveNote, saveNote, stateOf } from '../_lib/services/notes';
import { buildReview, listOpenFlags } from '../_lib/services/noteLists';
import { L } from '../../src/lib/notes/__tests__/helpers';
import { DATE, EVENT, USER, definition, finish, model, pastSet, rowsOf, save, sets, world, type Admin } from './helpers/notesWorld';

vi.mock('../_lib/services/liveActivity.js', () => ({ endLiveActivities: vi.fn(async () => 0) }));

// docs/specs/note-logging: the ways the logs and the stored reading could
// come apart, each found by review of M3 and held here. The rule under all of
// them: a set is in the logs only if the athlete's note says it and no flag
// holds it, whatever order requests arrive in and wherever one dies.

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

const resolve = (supabase: Admin, line: number | undefined, action: Parameters<typeof resolveNote>[2]['action'], eventId = EVENT) =>
  resolveNote(supabase, USER, { eventId, eventDate: DATE, line, action }, null);
const refinish = async (supabase: Admin, text: string, base: number, lines: ReturnType<typeof L>[]) => {
  await save(supabase, text, base);
  return parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model(lines).client);
};
const flags = async (supabase: Admin, eventId = EVENT) => {
  const review = await buildReview(supabase, USER, eventId, DATE);
  if (!review.ok) throw new Error(review.message);
  return review.value.lines.map(l => l.flags.map(f => f.reason));
};
/** No line that is still held has a row, and every row belongs to an unheld line. */
async function expectLogsMatchReading(db: ReturnType<typeof world>['db'], supabase: Admin, eventId = EVENT) {
  const state = stateOf(db.tables.workout_notes.find(n => n.event_id === eventId) as never);
  expect(state.writing).toBeUndefined();
  const keys = rowsOf(db, 'workout_set_logs', eventId).map(r => `${r.section}|${r.exercise_id}|${r.set_number}`).sort();
  expect(keys).toEqual(state.written.sets.map(k => `${k.section}|${k.exerciseId}|${k.setNumber}`).sort());
  const review = await buildReview(supabase, USER, eventId, DATE);
  const held = review.ok ? review.value.lines.filter(l => l.flags.length && !l.discarded).length : -1;
  expect((await listOpenFlags(supabase, USER)).filter(f => f.eventId === eventId && f.reasons.length)).toHaveLength(held);
}

const PLANNED = {
  user_id: USER, id: 'planned', title: 'Push day', date: DATE, type: 'weights', is_recurring: false,
  exercises: [
    { id: 'ex-bench', name: 'Bench Press', definitionId: 'bench', category: 'strength', sets: 3, reps: '5' },
    { id: 'ex-ohp', name: 'Overhead Press', definitionId: 'ohp', category: 'strength', sets: 3, reps: '5' },
  ],
};

describe('a line the athlete did not touch keeps its reading (R3, R11)', () => {
  const NOTE = 'Calf raise 15 x 5\nPush ups 20';
  const FIRST = [L(1, 'n:Calf raise', 'w:15', 'r:5'), L(2, 'n:Push ups', 'r:20')];

  it('does not undo a swap when another line is edited and the note finished again', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, FIRST);
    expect(sets(db)).toEqual(['Push-Ups ×20']);
    expect(await resolve(supabase, 0, { kind: 'swap' })).toMatchObject({ ok: true });
    expect(sets(db)).toEqual(['Calf Raise 5 lb×15', 'Push-Ups ×20']);
    // The model reads line 1 as it did the first time.
    await refinish(supabase, NOTE.replace('20', '22'), 1, [FIRST[0], L(2, 'n:Push ups', 'r:22')]);
    expect(sets(db)).toEqual(['Calf Raise 5 lb×15', 'Push-Ups ×22']);
    await expectLogsMatchReading(db, supabase);
    // A line added above it: the corrected line moves and keeps its reading.
    await refinish(supabase, `Pull ups 10\n${NOTE.replace('20', '22')}`, 2, [L(1, 'n:Pull ups', 'r:10'), L(2, 'n:Calf raise', 'w:15', 'r:5'), L(3, 'n:Push ups', 'r:22')]);
    expect(sets(db)).toEqual(['Calf Raise 5 lb×15', 'Pull-Ups ×10', 'Push-Ups ×22']);
  });

  it('does not carry a confirmation to a different reading of the same line', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Bench press 225x5\nPush ups 20', [L(1, 'n:Bench press', 'w:225', 'r:5'), L(2, 'n:Push ups', 'r:20')]);
    await resolve(supabase, 0, { kind: 'confirm' });
    // Second time the model swaps the roles: the confirmed reading stands.
    await refinish(supabase, 'Bench press 225x5\nPush ups 21', 1, [L(1, 'n:Bench press', 'w:5', 'r:225'), L(2, 'n:Push ups', 'r:21')]);
    expect(sets(db)).toEqual(['Bench Press 225 lb×5', 'Push-Ups ×21']);
    // Respaced, the line is read afresh and starts unconfirmed.
    await refinish(supabase, ' Bench press 225x5\nPush ups 21', 2, [L(1, 'n:Bench press', 'w:225', 'r:5'), L(2, 'n:Push ups', 'r:21')]);
    expect(sets(db)).toEqual(['Push-Ups ×21']);
    expect(await flags(supabase)).toEqual([['record'], []]);
  });
});

describe('answers that overlap (R13)', () => {
  for (const [name, seed, eventId] of [['a planned workout', { workout_events: [PLANNED] }, 'planned'], ['a blank note', {}, EVENT]] as [string, Record<string, Record<string, unknown>[]>, string][]) {
    it(`never leaves a held line's set in the logs, on ${name}`, async () => {
      const { db, supabase } = world(seed);
      const text = 'Bench press 225x5\nOverhead press 150x5';
      const saved = await saveNote(supabase, USER, { ...(eventId === EVENT ? { clientId: EVENT } : { eventId }), eventDate: DATE, text, baseVersion: 0 });
      expect(saved.ok).toBe(true);
      await parseNote(supabase, USER, { eventId, eventDate: DATE }, model([L(1, 'n:Bench press', 'w:225', 'r:5'), L(2, 'n:Overhead press', 'w:150', 'r:5')]).client);
      expect(rowsOf(db, 'workout_set_logs', eventId)).toEqual([]);

      const answers = await Promise.all([0, 1].map(line => resolve(supabase, line, { kind: 'confirm' }, eventId)));
      await expectLogsMatchReading(db, supabase, eventId);
      const lost = answers.flatMap((a, line) => (a.ok ? [] : [{ line, a }]));
      for (const { a } of lost) expect(a).toMatchObject({ status: 409, message: NOTE_BUSY });
      expect(lost.length).toBeLessThan(2);
      // The one refused is repeated, and each line has exactly one row.
      for (const { line } of lost) expect(await resolve(supabase, line, { kind: 'confirm' }, eventId)).toMatchObject({ ok: true });
      expect(sets(db, eventId)).toEqual(['Bench Press 225 lb×5', 'Overhead Press 150 lb×5']);
      await expectLogsMatchReading(db, supabase, eventId);
    });
  }
});

describe('a request that dies between the reading and the writes', () => {
  it('lands a confirmation\'s sets on the next request', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Bench press 225x5\nOverhead press 150x5', [L(1, 'n:Bench press', 'w:225', 'r:5'), L(2, 'n:Overhead press', 'w:150', 'r:5')]);
    db.failNext.workout_set_logs = { message: 'connection reset' };
    expect(await resolve(supabase, 0, { kind: 'confirm' })).toMatchObject({ ok: false, status: 500 });
    expect(sets(db)).toEqual([]);
    // Any next answer finishes the job first.
    expect(await resolve(supabase, 1, { kind: 'confirm' })).toMatchObject({ ok: true });
    expect(sets(db)).toEqual(['Bench Press 225 lb×5', 'Overhead Press 150 lb×5']);
    await expectLogsMatchReading(db, supabase);
  });

  it('lands a parse\'s sets on the next Finish, with no second model call', async () => {
    const { db, supabase } = world();
    await save(supabase, 'Push ups 20');
    const { client, create } = model([L(1, 'n:Push ups', 'r:20')]);
    db.failNext.workout_set_logs = { message: 'connection reset' };
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client)).toMatchObject({ ok: false, status: 500 });
    expect(sets(db)).toEqual([]);
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client)).toMatchObject({ ok: true, value: { status: 'parsed', replayed: true } });
    expect(create).toHaveBeenCalledTimes(1);
    expect(sets(db)).toEqual(['Push-Ups ×20']);
    await expectLogsMatchReading(db, supabase);
  });
});

describe('what the tracker wrote is the athlete\'s (Article VII)', () => {
  it('keeps the workout, session and sets when a minted note is emptied after a set was logged in the tracker', async () => {
    const { db, supabase } = world();
    await save(supabase, 'Bench');
    db.tables.workout_set_logs.push({ ...pastSet('bench', 'Bench Press', { weight: '185 lb', reps: '5' }), event_id: EVENT, event_date: DATE, exercise_id: 'added-1700000000000' });
    expect(await save(supabase, '', 1)).toMatchObject({ ok: true, value: { note: { rawText: '' } } });
    expect(rowsOf(db, 'workout_set_logs')).toHaveLength(1);
    expect(rowsOf(db, 'workout_sessions')).toHaveLength(1);
    expect(db.tables.workout_events).toHaveLength(1);
  });

  it('leaves a set the athlete edited in the tracker alone, on every later answer and Finish', async () => {
    const { db, supabase } = world({ workout_events: [PLANNED] });
    const text = 'Bench press 185x5\nBench press 185x5\nOverhead press 150x5';
    await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text, baseVersion: 0 });
    const lines = [L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 'n:Bench press', 'w:185', 'r:5'), L(3, 'n:Overhead press', 'w:150', 'r:5')];
    await parseNote(supabase, USER, { eventId: 'planned', eventDate: DATE }, model(lines).client);
    const first = rowsOf(db, 'workout_set_logs', 'planned').find(r => r.exercise_id === 'ex-bench' && r.set_number === 1)!;
    Object.assign(first, { actual_weight: '190 lb', rpe: 9 });

    expect(await resolve(supabase, 2, { kind: 'confirm' }, 'planned')).toMatchObject({ ok: true });
    const bench = () => rowsOf(db, 'workout_set_logs', 'planned').filter(r => r.exercise_id === 'ex-bench').map(r => [r.set_number, r.actual_weight]);
    expect(bench()).toEqual([[1, '190 lb'], [2, '185 lb']]);
    // The line deleted from the note: its edited row is no longer the note's to remove.
    await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text: 'Overhead press 150x5', baseVersion: 1 });
    await parseNote(supabase, USER, { eventId: 'planned', eventDate: DATE }, model([L(1, 'n:Overhead press', 'w:150', 'r:5')]).client);
    expect(bench()).toEqual([[1, '190 lb']]);
  });
});

describe('history is the note\'s past (R11)', () => {
  it('holds a record of its day when a later session lifted more', async () => {
    const { db, supabase } = world();
    db.tables.workout_set_logs.push({ ...pastSet('bench', 'Bench Press', { weight: '250 lb', reps: '5' }), event_id: 'later', event_date: '2027-01-06' });
    await finish(supabase, 'Bench press 225x5', [L(1, 'n:Bench press', 'w:225', 'r:5')]);
    expect(sets(db)).toEqual([]);
    expect(await flags(supabase)).toEqual([['record']]);
  });

  it('holds a would-be record on a name the athlete has just matched to an exercise', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Flat barbell thing 500x5\nFlat barbell thing 185x5', [L(1, 'n:Flat barbell thing', 'w:500', 'r:5'), L(2, 'n:Flat barbell thing', 'w:185', 'r:5')]);
    expect(await resolve(supabase, 0, { kind: 'exercise', definitionId: 'bench' })).toMatchObject({ ok: true });
    expect(sets(db)).toEqual(['Bench Press 185 lb×5']);
    expect((await flags(supabase))[0]).toContain('record');
  });
});

describe('an answer that changes no set still leaves the logs as the reading says', () => {
  it('writes a line whose flag history has since lifted, on a discard of another line', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Bench press 225x5\n\nZercher thing 5x5', [L(1, 'n:Bench press', 'w:225', 'r:5'), L(3, 'n:Zercher thing', 'r:5', 's:5')]);
    // A backfilled older session: 225x5 is no record after all.
    db.tables.workout_set_logs.push({ ...pastSet('bench', 'Bench Press', { weight: '300 lb', reps: '5' }), event_id: 'backfill', event_date: '2026-11-01' });
    expect(await resolve(supabase, 2, { kind: 'discard' })).toMatchObject({ ok: true });
    await expectLogsMatchReading(db, supabase);
  });
});

describe('a finished note with every line deleted (R3)', () => {
  it('takes its sets back out of the logs, with no model call', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Push ups 20', [L(1, 'n:Push ups', 'r:20')]);
    expect(await save(supabase, '', 1)).toMatchObject({ ok: true, value: { note: { rawText: '' } } });
    const { client, create } = model([]);
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client)).toMatchObject({ ok: true, value: { status: 'parsed' } });
    expect(create).not.toHaveBeenCalled();
    expect(sets(db)).toEqual([]);
    expect(await parseNote(supabase, USER, { eventId: 'never', eventDate: DATE }, client)).toMatchObject({ ok: false, status: 404 });
  });

  it('still refuses to finish a note that never had text read', async () => {
    const { supabase } = world({ workout_events: [PLANNED] });
    await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text: 'x', baseVersion: 0 });
    await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text: '', baseVersion: 1 });
    expect(await parseNote(supabase, USER, { eventId: 'planned', eventDate: DATE }, model([]).client)).toMatchObject({ ok: false, status: 400 });
  });
});

describe('answers that name something that is not there', () => {
  it('says so when "new exercise" meets an archived entry of that name', async () => {
    const { db, supabase } = world();
    db.tables.exercise_definitions.push(definition('zercher-thing', 'Zercher thing', { archived_at: '2026-01-01T00:00:00Z' }));
    await finish(supabase, 'Zercher thing 5x5', [L(1, 'n:Zercher thing', 'r:5', 's:5')]);
    expect(await resolve(supabase, 0, { kind: 'new-exercise' })).toMatchObject({ ok: false, status: 409 });
    expect(sets(db)).toEqual([]);
  });

  it('refuses "Not now" for a routine the athlete does not have, and a note for a day its workout is not on', async () => {
    const { db, supabase } = world({ workout_events: [PLANNED] });
    await finish(supabase, 'Push ups 20', [L(1, 'n:Push ups', 'r:20')]);
    expect(await resolve(supabase, undefined, { kind: 'not-now', routineId: 'x'.repeat(100_000) })).toMatchObject({ ok: false, status: 404 });
    expect(stateOf(db.tables.workout_notes[0] as never).dismissedUpdates).toEqual([]);
    expect(await saveNote(supabase, USER, { eventId: 'planned', eventDate: '2031-01-01', text: 'x', baseVersion: 0 })).toMatchObject({ ok: false, status: 404 });
    expect(await save(supabase, 'a\u0000b', 1)).toMatchObject({ ok: false, status: 400 });
  });
});

describe('why a parse failed', () => {
  it('tells a rejected key from an outage, and stores nothing of the SDK\'s message', async () => {
    const { db, supabase } = world();
    await save(supabase, 'Push ups 20');
    const rejected = Object.assign(new Error('401 invalid x-api-key: sk-ant-api03-SECRET'), { status: 401 });
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model(rejected).client)).toMatchObject({ value: { status: 'failed', reason: 'key-rejected' } });
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model(new Error('sk-ant-api03-SECRET timed out')).client)).toMatchObject({ value: { status: 'failed', reason: 'model-unavailable' } });
    expect(db.tables.coach_runs.map(r => r.error)).toEqual(['Error 401', 'Error']);
    expect(JSON.stringify(db.tables)).not.toContain('SECRET');
  });
});
