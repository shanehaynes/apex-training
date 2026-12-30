import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearNoteParse, loadNote, parseNote, resolveNote, saveNote, stateOf, STALE_SAVE, PENDING_TIMEOUT_MS } from '../_lib/services/notes';
import { buildReview, listOpenFlags } from '../_lib/services/noteLists';
import { purgeTrackedEventData, relabelTrackedEventId } from '../_lib/eventCleanup';
import { NOTE_PARSE_MODEL, NOTE_PARSE_PROMPT_VERSION } from '../_lib/notes/prompt';
import { L } from '../../src/lib/notes/__tests__/helpers';
import { bestHistoricalDuration, bestHistoricalOneRM, bestHistoricalReps, isPerformedSet } from '../../src/lib/tracking/records';
import type { SetLogRow } from '../../src/lib/db/types';
import { DATE, EVENT, USER, answer, finish, model, rowsOf, save, sets, world } from './helpers/notesWorld';

vi.mock('../_lib/services/liveActivity.js', () => ({ endLiveActivities: vi.fn(async () => 0) }));

// docs/specs/note-logging: the service half of R1 to R4, R10, R12 to R14,
// R28 to R30, against an in-memory database and a fake model.

const NOTE = 'Bench press 185x5 for 3\nPush ups 20\n\nZercher thing 5x5';
const LINES = [
  L(1, 'n:Bench press', 'w:185', 'r:5', 's:3'),
  L(2, 'n:Push ups', 'r:20'),
  L(4, 'n:Zercher thing', 'r:5', 's:5'),
];

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('PUT /api/notes: the note is saved as text (R2, R28, R29)', () => {
  it('mints one workout for a blank note, however often the first save is replayed', async () => {
    const { db, supabase } = world();
    const first = await save(supabase, 'Bench');
    const replay = await save(supabase, 'Bench');
    expect(first).toMatchObject({ ok: true, value: { note: { textVersion: 1, rawText: 'Bench' }, minted: true } });
    expect(replay).toMatchObject({ ok: true, value: { note: { textVersion: 1 } } });
    const next = await save(supabase, 'Bench press 185x5', 1);
    expect(next).toMatchObject({ ok: true, value: { note: { textVersion: 2, rawText: 'Bench press 185x5' } } });
    expect(db.tables.workout_events).toHaveLength(1);
    expect(db.tables.workout_events[0]).toMatchObject({ id: EVENT, date: DATE, user_id: USER });
    expect(db.tables.workout_notes).toHaveLength(1);
    // The unfinished note is the athlete's open session.
    expect(rowsOf(db, 'workout_sessions')).toMatchObject([{ finished_at: null }]);
  });

  it('mints nothing for a blank note with no text', async () => {
    const { db, supabase } = world();
    expect(await save(supabase, '  \n')).toMatchObject({ ok: true, value: { note: null } });
    expect(db.tables.workout_events ?? []).toHaveLength(0);
    expect(db.tables.workout_notes ?? []).toHaveLength(0);
  });

  it('refuses a save that edited an older version, and accepts its own replay', async () => {
    const { db, supabase } = world();
    await save(supabase, 'one');
    await save(supabase, 'two', 1);
    expect(await save(supabase, 'from an old copy', 1)).toMatchObject({ ok: false, status: 409, message: STALE_SAVE });
    expect(await save(supabase, 'two', 1)).toMatchObject({ ok: true, value: { note: { textVersion: 2 } } });
    expect(db.tables.workout_notes[0]).toMatchObject({ raw_text: 'two', text_version: 2 });
  });

  it('removes a note emptied before any Finish, with the workout it minted', async () => {
    const { db, supabase } = world();
    await save(supabase, 'Bench');
    expect(await save(supabase, '', 1)).toMatchObject({ ok: true, value: { note: null, removed: true } });
    expect(db.tables.workout_notes).toHaveLength(0);
    expect(db.tables.workout_events).toHaveLength(0);
    expect(rowsOf(db, 'workout_sessions')).toHaveLength(0);
  });

  it('keeps a planned workout when its note is emptied, and refuses an event that is not the athlete\'s', async () => {
    const { db, supabase } = world({ workout_events: [{ user_id: USER, id: 'planned', title: 'Push day', date: DATE, type: 'weights', exercises: [], is_recurring: false }] });
    await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text: 'Bench', baseVersion: 0 });
    expect(await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text: '', baseVersion: 1 })).toMatchObject({ ok: true, value: { note: { rawText: '' } } });
    expect(db.tables.workout_events).toHaveLength(1);
    expect(await saveNote(supabase, USER, { eventId: 'someone-elses', eventDate: DATE, text: 'x', baseVersion: 0 })).toMatchObject({ ok: false, status: 404 });
  });

  it('refuses a note over the stored limit', async () => {
    const { supabase } = world();
    expect(await save(supabase, 'x'.repeat(20_001))).toMatchObject({ ok: false, status: 400 });
  });
});

describe('POST /api/notes-parse: Finish (R1, R4, R10, R12, R13, R29)', () => {
  it('writes unflagged sets to the logs and flagged sets to no log table', async () => {
    const { db, supabase } = world();
    expect(await finish(supabase, NOTE, LINES)).toEqual({ status: 'parsed' });

    expect(sets(db)).toEqual(['Bench Press 185 lb×5', 'Bench Press 185 lb×5', 'Bench Press 185 lb×5', 'Push-Ups ×20']);
    // Every table a set, a note or a score could land in, read for the held line (R13).
    const everything = JSON.stringify([
      rowsOf(db, 'workout_set_logs'), rowsOf(db, 'workout_cardio_logs'), rowsOf(db, 'workout_exercise_notes'), rowsOf(db, 'workout_sessions'),
    ]);
    expect(everything).not.toMatch(/zercher/i);
    // The rows are the tracker's own shape, so PRs and analytics read them with no new path.
    expect(rowsOf(db, 'workout_set_logs')[0]).toMatchObject({
      user_id: USER, event_date: DATE, section: 'exercise', exercise_id: 'added-1', definition_id: 'bench',
      exercise_name: 'Bench Press', set_number: 1, is_autofilled: false, is_warmup: false,
    });
  });

  it('never changes the raw text (R1)', async () => {
    const { db, supabase } = world();
    const text = '  Bench press 185x5 for 3  \r\nPush ups 20\n';
    await finish(supabase, text, [L(1, 'n:Bench press', 'w:185', 'r:5', 's:3'), L(2, 'n:Push ups', 'r:20')]);
    expect(db.tables.workout_notes[0].raw_text).toBe(text);
  });

  it('records one coach_runs row naming the surface, model and prompt version (R10)', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    expect(db.tables.coach_runs).toHaveLength(1);
    expect(db.tables.coach_runs[0]).toMatchObject({
      user_id: USER, mode: 'note_parse', model: NOTE_PARSE_MODEL, prompt_version: NOTE_PARSE_PROMPT_VERSION, input_tokens: 100, output_tokens: 50,
    });
    expect(db.tables.workout_notes[0]).toMatchObject({ parse_status: 'parsed', parse_model: NOTE_PARSE_MODEL, prompt_version: NOTE_PARSE_PROMPT_VERSION, parse_text_version: 1 });
  });

  it('finishes the session as the tracker does: end, duration, completion (R29)', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    const [session] = rowsOf(db, 'workout_sessions');
    expect(session.finished_at).toEqual(expect.any(String));
    expect(session.total_duration_seconds).toEqual(expect.any(Number));
    expect(db.tables.workout_completions).toMatchObject([{ event_id: EVENT, event_date: DATE, is_completed: true }]);
    expect(db.tables.workout_completion_log).toMatchObject([{ event_id: EVENT, action: 'complete' }]);
  });

  it('does not move the finish time when an edited note is finished again', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    const before = rowsOf(db, 'workout_sessions')[0].finished_at;
    await save(supabase, `${NOTE}\nPull ups 10`, 1);
    await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model([...LINES, L(5, 'n:Pull ups', 'r:10')]).client);
    expect(rowsOf(db, 'workout_sessions')[0].finished_at).toBe(before);
    expect(db.tables.workout_completion_log).toHaveLength(1);
  });

  it('writes a typed result as the session score, and holds it with a flagged line (R9)', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Push ups 20\nTime 12:30', [L(1, 'n:Push ups', 'r:20'), L(2, 't:12:30')]);
    expect(rowsOf(db, 'workout_sessions')[0]).toMatchObject({ score_type: 'for-time', score_time_seconds: 750 });
    const held = world();
    await finish(held.supabase, 'Push ups 20\nTime 12:30 7', [L(1, 'n:Push ups', 'r:20'), L(2, 't:12:30')]);
    expect(rowsOf(held.db, 'workout_sessions')[0]).toMatchObject({ score_type: null, score_time_seconds: null });
  });

  it('keeps leftover text as the exercise note and the session note (R8)', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Felt strong today\n\nPush ups 20 slow', [L(1, 'c:Felt strong today'), L(3, 'n:Push ups', 'r:20', 'c:slow')]);
    expect(rowsOf(db, 'workout_exercise_notes')).toMatchObject([{ exercise_id: 'added-1', note: 'slow' }]);
    expect(rowsOf(db, 'workout_sessions')[0].note).toBe('Felt strong today');
  });

  it('logs under the plan\'s exercise when the workout planned it', async () => {
    const { db, supabase } = world({
      workout_events: [{
        user_id: USER, id: 'planned', title: 'Push day', date: DATE, type: 'weights', is_recurring: false,
        exercises: [{ id: 'ex-bench', name: 'Bench Press', definitionId: 'bench', category: 'strength', sets: 3, reps: '5' }],
      }],
    });
    await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text: 'Bench press 185x5\nPush ups 20', baseVersion: 0 });
    await parseNote(supabase, USER, { eventId: 'planned', eventDate: DATE }, model([L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 'n:Push ups', 'r:20')]).client);
    expect(rowsOf(db, 'workout_set_logs', 'planned').map(r => r.exercise_id).sort()).toEqual(['added-1', 'ex-bench']);
  });

  it('numbers its sets after ones the athlete logged in the tracker, and never overwrites them', async () => {
    const { db, supabase } = world({
      workout_events: [{
        user_id: USER, id: 'planned', title: 'Push day', date: DATE, type: 'weights', is_recurring: false,
        exercises: [{ id: 'ex-bench', name: 'Bench Press', definitionId: 'bench', category: 'strength', sets: 3, reps: '5' }],
      }],
    });
    db.tables.workout_set_logs.push({
      user_id: USER, event_id: 'planned', event_date: DATE, section: 'exercise', exercise_id: 'ex-bench', exercise_name: 'Bench Press',
      definition_id: 'bench', set_number: 1, actual_weight: '135 lb', actual_reps: '10', actual_duration: null, is_autofilled: false, is_warmup: true,
    });
    await saveNote(supabase, USER, { eventId: 'planned', eventDate: DATE, text: 'Bench press 185x5', baseVersion: 0 });
    await parseNote(supabase, USER, { eventId: 'planned', eventDate: DATE }, model([L(1, 'n:Bench press', 'w:185', 'r:5')]).client);
    expect(rowsOf(db, 'workout_set_logs', 'planned').map(r => [r.set_number, r.actual_weight])).toEqual([[1, '135 lb'], [2, '185 lb']]);
  });
});

describe('what the numbers read (R12, R13)', () => {
  // The record computation every stat uses, over all the athlete's set rows.
  const records = (db: ReturnType<typeof world>['db']) => {
    const rows = db.tables.workout_set_logs as unknown as SetLogRow[];
    return JSON.stringify([bestHistoricalOneRM(rows), bestHistoricalReps(rows), bestHistoricalDuration(rows)].map(m => [...m.entries()]));
  };
  const performed = (db: ReturnType<typeof world>['db'], name: string) =>
    (db.tables.workout_set_logs as unknown as SetLogRow[]).filter(r => r.exercise_name === name && isPerformedSet(r));

  it('counts a note\'s unflagged sets as performed sets, with no path of their own (R12)', async () => {
    const { db, supabase } = world();
    expect(performed(db, 'Bench Press')).toHaveLength(1);
    await finish(supabase, NOTE, LINES);
    expect(performed(db, 'Bench Press')).toHaveLength(4);
    // Tonnage over the same rows: 200×5 before, plus 3 × 185×5.
    const tonnage = performed(db, 'Bench Press').reduce((sum, r) => sum + parseFloat(r.actual_weight!) * Number(r.actual_reps), 0);
    expect(tonnage).toBe(200 * 5 + 3 * 185 * 5);
  });

  it('leaves every record as it was after a parse, and moves one only on the athlete\'s confirmation (R13)', async () => {
    const { db, supabase } = world();
    const before = records(db);
    await finish(supabase, 'Bench press 225x5\nPush ups 30\nDeadhang 4:00\nPull ups 10', [
      L(1, 'n:Bench press', 'w:225', 'r:5'), L(2, 'n:Push ups', 'r:30'), L(3, 'n:Deadhang', 'd:4:00'), L(4, 'n:Pull ups', 'r:10'),
    ]);
    // Three would-be records held, one ordinary set written.
    expect(sets(db)).toEqual(['Pull-Ups ×10']);
    expect(records(db)).toBe(before);
    await resolveNote(supabase, USER, { eventId: EVENT, eventDate: DATE, line: 0, action: { kind: 'confirm' } }, null);
    expect(records(db)).not.toBe(before);
    expect(bestHistoricalOneRM(db.tables.workout_set_logs as unknown as SetLogRow[]).get('Bench Press')).toMatchObject({ weight: 225, reps: 5 });
  });
});

describe('a parse that fails (R14)', () => {
  it('keeps the note, writes no log row, and a later Finish parses it', async () => {
    for (const reply of [new Error('timed out'), answer([]) && { ...answer([]), content: [{ type: 'text', text: 'Here you go!' }] }]) {
      const { db, supabase } = world();
      await save(supabase, NOTE);
      const failed = await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model(reply as never).client);
      expect(failed).toMatchObject({ ok: true, value: { status: 'failed' } });
      expect(db.tables.workout_notes[0]).toMatchObject({ raw_text: NOTE, parse_status: 'failed' });
      expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
      // The session exists and is finished: the athlete tapped Finish and left.
      expect(rowsOf(db, 'workout_sessions')[0].finished_at).toEqual(expect.any(String));

      const again = await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model(LINES).client);
      expect(again).toMatchObject({ ok: true, value: { status: 'parsed' } });
      expect(sets(db)).toHaveLength(4);
      // One row per model call, the failed one included (R10).
      expect(db.tables.coach_runs).toHaveLength(2);
    }
  });

  it('treats an answer whose lines are garbage as a note with nothing read', async () => {
    const { db, supabase } = world();
    await save(supabase, NOTE);
    const garbage = [{ line: 'one' }, null, { line: 1, pieces: [{ role: 'weight', text: '9999' }] }, { line: 2, pieces: 'x' }];
    const result = await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model(garbage as never).client);
    expect(result).toMatchObject({ ok: true, value: { status: 'parsed' } });
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    expect(db.tables.workout_notes[0].raw_text).toBe(NOTE);
  });

  it('parses again a note left pending for more than five minutes', async () => {
    const { db, supabase } = world();
    await save(supabase, NOTE);
    Object.assign(db.tables.workout_notes[0], { parse_status: 'pending', parse_claimed_at: new Date(Date.now() - 60_000).toISOString() });
    const held = model(LINES);
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, held.client)).toMatchObject({ value: { status: 'pending' } });
    expect(held.create).not.toHaveBeenCalled();
    db.tables.workout_notes[0].parse_claimed_at = new Date(Date.now() - PENDING_TIMEOUT_MS - 1000).toISOString();
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, held.client)).toMatchObject({ value: { status: 'parsed' } });
  });
});

describe('one parse in flight (R28)', () => {
  it('makes one model call for two concurrent Finish requests', async () => {
    const { db, supabase } = world();
    await save(supabase, NOTE);
    const { client, create } = model(LINES);
    const [a, b] = await Promise.all([
      parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client),
      parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client),
    ]);
    expect([a, b].map(r => r.ok && r.value.status).sort()).toEqual(['parsed', 'pending']);
    expect(create).toHaveBeenCalledTimes(1);
    expect(db.tables.coach_runs).toHaveLength(1);
    // A third, after the first has stored: answered from the stored parse.
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client)).toMatchObject({ value: { status: 'parsed', replayed: true } });
    expect(create).toHaveBeenCalledTimes(1);
    expect(sets(db)).toHaveLength(4);
  });

  it('does not store a parse of text the athlete has since changed', async () => {
    const { db, supabase } = world();
    await save(supabase, NOTE);
    const during = model(async () => {
      await save(supabase, `${NOTE}\nPull ups 10`, 1);
      return answer(LINES);
    });
    expect(await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, during.client)).toMatchObject({ value: { status: 'discarded' } });
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    expect(db.tables.workout_notes[0]).toMatchObject({ text_version: 2, parse_status: 'none', parse_text_version: null });
    expect(stateOf(db.tables.workout_notes[0] as never).view).toBeNull();
  });
});

describe('finishing an edited note (R3)', () => {
  const TWO = 'Bench press 225x5\nBench press 225x5\nPush ups 20';
  const TWO_LINES = [L(1, 'n:Bench press', 'w:225', 'r:5'), L(2, 'n:Bench press', 'w:225', 'r:5'), L(3, 'n:Push ups', 'r:20')];
  const refinish = async (supabase: never, text: string, lines: ReturnType<typeof L>[], base: number) => {
    await save(supabase, text, base);
    return parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model(lines).client);
  };

  it('keeps an unchanged line\'s sets and confirmation, and replaces a changed line\'s sets', async () => {
    const { db, supabase } = world();
    await finish(supabase, TWO, TWO_LINES);
    // Both bench lines are records, held. Confirm the first only.
    expect(sets(db)).toEqual(['Push-Ups ×20']);
    await resolveNote(supabase, USER, { eventId: EVENT, eventDate: DATE, line: 0, action: { kind: 'confirm' } }, null);
    expect(sets(db)).toEqual(['Bench Press 225 lb×5', 'Push-Ups ×20']);

    // Two identical lines keep separate confirmations: the second is still held.
    const review = await buildReview(supabase, USER, EVENT, DATE);
    expect(review.ok && review.value.lines.map(l => l.flags.map(f => f.reason))).toEqual([[], ['record'], []]);

    // Edit the push-up line only.
    await refinish(supabase as never, TWO.replace('Push ups 20', 'Push ups 22'), [...TWO_LINES.slice(0, 2), L(3, 'n:Push ups', 'r:22')], 1);
    expect(sets(db)).toEqual(['Bench Press 225 lb×5', 'Push-Ups ×22']);
  });

  it('removes a deleted line\'s sets from the logs', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    await refinish(supabase as never, 'Bench press 185x5 for 3', [L(1, 'n:Bench press', 'w:185', 'r:5', 's:3')], 1);
    expect(sets(db)).toEqual(['Bench Press 185 lb×5', 'Bench Press 185 lb×5', 'Bench Press 185 lb×5']);
  });

  it('moves lines to a renamed exercise as unconfirmed', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Bench press 225x5', [L(1, 'n:Bench press', 'w:225', 'r:5')]);
    await resolveNote(supabase, USER, { eventId: EVENT, eventDate: DATE, line: 0, action: { kind: 'confirm' } }, null);
    expect(sets(db)).toEqual(['Bench Press 225 lb×5']);
    await refinish(supabase as never, 'Overhead press 225x5', [L(1, 'n:Overhead press', 'w:225', 'r:5')], 1);
    // A record on the new exercise, and the old confirmation does not follow it.
    expect(sets(db)).toEqual([]);
  });
});

describe('the session\'s other paths (R30)', () => {
  it('keeps the text and clears the parse when the tracker cancels the session', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    await clearNoteParse(supabase, USER, EVENT, DATE);
    expect(db.tables.workout_notes[0]).toMatchObject({ raw_text: NOTE, parse_status: 'none', parse_text_version: null, parsed_at: null });
    expect(stateOf(db.tables.workout_notes[0] as never)).toMatchObject({ view: null, minted: true, written: { sets: [] } });
    expect(await listOpenFlags(supabase, USER)).toEqual([]);
  });

  it('deletes the note with its workout, and moves it with a detached occurrence', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    expect(await listOpenFlags(supabase, USER)).not.toEqual([]);
    await relabelTrackedEventId(supabase, USER, [EVENT], 'detached-1', '2026-12-31');
    expect(await loadNote(supabase, USER, 'detached-1', '2026-12-31')).toMatchObject({ raw_text: NOTE });
    expect(rowsOf(db, 'workout_set_logs', 'detached-1')).toHaveLength(4);
    await purgeTrackedEventData(supabase, USER, ['detached-1']);
    expect(db.tables.workout_notes).toHaveLength(0);
    expect(await listOpenFlags(supabase, USER)).toEqual([]);
  });
});
