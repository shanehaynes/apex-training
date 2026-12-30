import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseNote, resolveNote, MAX_CONVENTIONS, PARSE_NOT_CURRENT, TOO_MANY_CONVENTIONS } from '../_lib/services/notes';
import {
  buildReview, changeRoutine, deleteConvention, deleteRoutine, editConvention, listConventions, listOpenFlags, listRoutines,
  saveRoutine, ROUTINE_NAME_IS_EXERCISE, ROUTINE_NAME_TAKEN, TOO_MANY_ROUTINES,
} from '../_lib/services/noteLists';
import { L } from '../../src/lib/notes/__tests__/helpers';
import { DATE, EVENT, USER, finish, model, rowsOf, save, sets, world, type Admin } from './helpers/notesWorld';

vi.mock('../_lib/services/liveActivity.js', () => ({ endLiveActivities: vi.fn(async () => 0) }));

// docs/specs/note-logging: the athlete's answers on a parsed note (R16, R31,
// R33, R34, R36), their conventions (R35) and routines (R38, R40 to R43).

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

const resolve = (supabase: Admin, line: number | undefined, action: Parameters<typeof resolveNote>[2]['action'], client: Parameters<typeof resolveNote>[3] = null, eventId = EVENT) =>
  resolveNote(supabase, USER, { eventId, eventDate: DATE, line, action }, client);
const review = async (supabase: Admin, eventId = EVENT) => {
  const result = await buildReview(supabase, USER, eventId, DATE);
  if (!result.ok) throw new Error(result.message);
  return result.value;
};
const reasons = async (supabase: Admin, eventId = EVENT) => (await review(supabase, eventId)).lines.map(l => l.flags.map(f => f.reason));

describe('an unknown exercise (R16)', () => {
  const NOTE = 'Zercher thing 5x5\nPush ups 20';
  const LINES = [L(1, 'n:Zercher thing', 'r:5', 's:5'), L(2, 'n:Push ups', 'r:20')];

  it('resolved to a library entry: writes the sets and saves the typed name as an alias', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    expect(sets(db)).toEqual(['Push-Ups ×20']);
    expect(await resolve(supabase, 0, { kind: 'exercise', definitionId: 'pullups' })).toMatchObject({ ok: true });
    expect(sets(db).filter(s => s.startsWith('Pull-Ups'))).toHaveLength(5);
    expect(db.tables.exercise_definitions.find(d => d.id === 'pullups')!.aliases).toEqual(['Zercher thing']);
    expect(await reasons(supabase)).toEqual([[], []]);

    // The same name in a later note resolves with no flag.
    await finish(supabase, 'Zercher thing 5x5', [L(1, 'n:Zercher thing', 'r:5', 's:5')], 'note-2');
    expect(await reasons(supabase, 'note-2')).toEqual([[]]);
    expect(sets(db, 'note-2')).toHaveLength(5);
  });

  it('resolved as a new exercise: creates it and writes the sets', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    expect(await resolve(supabase, 0, { kind: 'new-exercise' })).toMatchObject({ ok: true });
    expect(db.tables.exercise_definitions.find(d => d.id === 'zercher-thing')).toMatchObject({ canonical_name: 'Zercher thing', user_id: USER });
    expect(sets(db).filter(s => s.startsWith('Zercher thing'))).toHaveLength(5);
    await finish(supabase, 'zercher thing 5x5', [L(1, 'n:zercher thing', 'r:5', 's:5')], 'note-2');
    expect(await reasons(supabase, 'note-2')).toEqual([[]]);
  });

  it('refuses an entry that is not the athlete\'s, an archived one, and a line with a known exercise', async () => {
    const { supabase } = world();
    await finish(supabase, NOTE, LINES);
    expect(await resolve(supabase, 0, { kind: 'exercise', definitionId: 'nope' })).toMatchObject({ ok: false, status: 404 });
    expect(await resolve(supabase, 0, { kind: 'exercise', definitionId: 'old-lift' })).toMatchObject({ ok: false, status: 404 });
    expect(await resolve(supabase, 1, { kind: 'new-exercise' })).toMatchObject({ ok: false, status: 409 });
  });
});

describe('a held reading (R13, R16)', () => {
  it('writes a would-be record only once the athlete confirms it', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Bench press 225x5', [L(1, 'n:Bench press', 'w:225', 'r:5')]);
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    expect(await listOpenFlags(supabase, USER)).toMatchObject([{ eventId: EVENT, line: 0, text: 'Bench press 225x5', reasons: ['record'] }]);
    await resolve(supabase, 0, { kind: 'confirm' });
    expect(sets(db)).toEqual(['Bench Press 225 lb×5']);
    expect(await listOpenFlags(supabase, USER)).toEqual([]);
    expect((await review(supabase)).lines[0].lifted?.map(f => f.reason)).toEqual(['record']);
  });

  it('cannot confirm a line with no reading, and can discard it', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Bench press 185x5', [L(1, 'n:Bench press', 'w:185', 'r:9')]);
    expect(await resolve(supabase, 0, { kind: 'confirm' })).toMatchObject({ ok: false, status: 409 });
    expect(await resolve(supabase, 0, { kind: 'discard' })).toMatchObject({ ok: true });
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    expect(await listOpenFlags(supabase, USER)).toEqual([]);
    expect((await review(supabase)).lines[0]).toMatchObject({ discarded: true });
  });

  it('reads weight and reps the other way round on a tap, from the note\'s own digits', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Overhead press 8 x 100', [L(1, 'n:Overhead press', 'w:8', 'r:100')]);
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    expect(await resolve(supabase, 0, { kind: 'swap' })).toMatchObject({ ok: true });
    expect(sets(db)).toEqual(['Overhead Press 100 lb×8']);
  });

  it('refuses an answer once the note has been edited since its parse', async () => {
    const { supabase } = world();
    await finish(supabase, 'Bench press 225x5', [L(1, 'n:Bench press', 'w:225', 'r:5')]);
    await save(supabase, 'Bench press 230x5', 1);
    expect(await resolve(supabase, 0, { kind: 'confirm' })).toMatchObject({ ok: false, status: 409, message: PARSE_NOT_CURRENT });
  });
});

describe('"How many sets?" (R36)', () => {
  const NOTE = 'Bench press 185x5 for 3\n\nPush ups 20';
  const LINES = [L(1, 'n:Bench press', 'w:185', 'r:5', 's:3'), L(3, 'n:Push ups', 'r:20')];

  it('saves the typed set before any answer, lists the mark, and writes the answer', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, LINES);
    expect(sets(db).filter(s => s.startsWith('Push-Ups'))).toEqual(['Push-Ups ×20']);
    expect(await listOpenFlags(supabase, USER)).toMatchObject([{ line: 2, reasons: [], howManySets: true }]);
    expect(await resolve(supabase, 2, { kind: 'sets', count: 3 })).toMatchObject({ ok: true });
    expect(sets(db).filter(s => s.startsWith('Push-Ups'))).toEqual(['Push-Ups ×20', 'Push-Ups ×20', 'Push-Ups ×20']);
    expect(await listOpenFlags(supabase, USER)).toEqual([]);
    // A line that states its count is not asked, and takes no answer.
    expect(await resolve(supabase, 0, { kind: 'sets', count: 2 })).toMatchObject({ ok: false, status: 409 });
  });

  it('refuses a count outside 1 to 100', async () => {
    const { supabase } = world();
    await finish(supabase, NOTE, LINES);
    for (const count of [0, 101, 1.5]) {
      expect(await resolve(supabase, 2, { kind: 'sets', count })).toMatchObject({ ok: false, status: 400 });
    }
  });
});

describe('supersets (R31)', () => {
  it('ungroups without changing a set row', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Bench press 185x5\nPush ups 20\n\nPull ups 10', [L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 'n:Push ups', 'r:20'), L(4, 'n:Pull ups', 'r:10')]);
    expect((await review(supabase)).supersets).toMatchObject([{ lines: [0, 1] }]);
    const before = JSON.stringify(rowsOf(db, 'workout_set_logs'));
    expect(await resolve(supabase, 1, { kind: 'ungroup' })).toMatchObject({ ok: true });
    expect((await review(supabase)).supersets).toEqual([]);
    expect(JSON.stringify(rowsOf(db, 'workout_set_logs'))).toBe(before);
    expect(await resolve(supabase, 3, { kind: 'ungroup' })).toMatchObject({ ok: false, status: 409 });
  });
});

describe('"What does this mean?" (R33, R34)', () => {
  const NOTE = 'Calf raise 10x10 (3) for 3';
  const FIRST = [{ ...L(1, 'n:Calf raise', 'w:10', 'r:10', 's:3'), ambiguous: true }];
  const REREAD = [L(1, 'n:Calf raise', 'w:10', 'r:10', 's:3', 's:3')];
  const MEANING = 'a number in brackets is sets done back to back each round';

  it('re-reads the one line, writes nothing until confirmed, then writes the sets and the convention', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, FIRST);
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);

    const { client, create } = model(REREAD);
    const stated = await resolve(supabase, 0, { kind: 'meaning', meaning: MEANING }, client);
    expect(stated).toMatchObject({ ok: true, value: { preview: { line: 0, meaning: MEANING } } });
    const preview = stated.ok && 'preview' in stated.value ? stated.value.preview.reading : null;
    expect(preview?.sets).toHaveLength(9);
    expect(create).toHaveBeenCalledTimes(1);
    // The request carries the stated meaning, and asks for that line only.
    expect(JSON.stringify(create.mock.calls[0][0])).toContain(MEANING);
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    expect(db.tables.note_conventions ?? []).toEqual([]);
    // One coach_runs row for the parse, one for the re-read (R10).
    expect(db.tables.coach_runs).toHaveLength(2);

    expect(await resolve(supabase, 0, { kind: 'confirm-meaning' })).toMatchObject({ ok: true });
    expect(sets(db)).toHaveLength(9);
    expect(db.tables.note_conventions).toMatchObject([{ user_id: USER, body: MEANING, example_line: NOTE }]);
    const line = (await review(supabase)).lines[0];
    expect(line).toMatchObject({ convention: MEANING, flags: [] });
  });

  it('stores no convention for a plain confirmation, and has nothing to confirm without a re-read', async () => {
    const { db, supabase } = world();
    await finish(supabase, NOTE, FIRST);
    expect(await resolve(supabase, 0, { kind: 'confirm-meaning' })).toMatchObject({ ok: false, status: 409 });
    await resolve(supabase, 0, { kind: 'confirm' });
    expect(sets(db)).toHaveLength(3);
    expect(db.tables.note_conventions ?? []).toEqual([]);
  });

  it('refuses the 21st convention, a meaning over 200 characters, and a line that does not ask', async () => {
    const { db, supabase } = world();
    await finish(supabase, `${NOTE}\nPull ups 10`, [...FIRST, L(2, 'n:Pull ups', 'r:10')]);
    expect(await resolve(supabase, 0, { kind: 'meaning', meaning: 'x'.repeat(201) }, model(REREAD).client)).toMatchObject({ ok: false, status: 400 });
    expect(await resolve(supabase, 1, { kind: 'meaning', meaning: MEANING }, model(REREAD).client)).toMatchObject({ ok: false, status: 409 });
    await resolve(supabase, 0, { kind: 'meaning', meaning: MEANING }, model(REREAD).client);
    db.tables.note_conventions = Array.from({ length: MAX_CONVENTIONS }, (_, i) => ({ user_id: USER, id: `c${i}`, body: `rule ${i}`, example_line: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }));
    expect(await resolve(supabase, 0, { kind: 'confirm-meaning' })).toMatchObject({ ok: false, status: 409, message: TOO_MANY_CONVENTIONS });
    expect(db.tables.note_conventions).toHaveLength(MAX_CONVENTIONS);
    expect(rowsOf(db, 'workout_set_logs').filter(r => r.definition_id === 'calf')).toEqual([]);
  });

  it('shows no reading when the re-read is not in the line', async () => {
    const { supabase } = world();
    await finish(supabase, NOTE, FIRST);
    const stated = await resolve(supabase, 0, { kind: 'meaning', meaning: MEANING }, model([L(1, 'n:Calf raise', 'r:99')]).client);
    expect(stated).toMatchObject({ ok: true, value: { preview: { reading: null } } });
    expect(await resolve(supabase, 0, { kind: 'confirm-meaning' })).toMatchObject({ ok: false, status: 409 });
  });

  it('gives every later parse the athlete\'s conventions, and records which it was given (R34)', async () => {
    const { db, supabase } = world({ note_conventions: [{ user_id: USER, id: 'conv-1', body: MEANING, example_line: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }] });
    await save(supabase, NOTE);
    const { client, create } = model([{ ...REREAD[0], convention: 'conv-1' }]);
    await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client);
    const request = JSON.stringify(create.mock.calls[0][0]);
    expect(request).toContain(`conv-1: ${MEANING}`);
    expect((db.tables.workout_notes[0].parse as { conventionIds: string[] }).conventionIds).toEqual(['conv-1']);
    // Nine sets, unflagged, the convention named on the line.
    expect(sets(db)).toHaveLength(9);
    expect((await review(supabase)).lines[0]).toMatchObject({ conventionId: 'conv-1', convention: MEANING });
  });

  it('does not read a line with a convention the athlete does not hold', async () => {
    const { db, supabase } = world();
    await save(supabase, NOTE);
    await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, model([{ ...REREAD[0], convention: 'made-up' }]).client);
    expect(rowsOf(db, 'workout_set_logs')).toEqual([]);
    expect(await reasons(supabase)).toEqual([['ambiguous']]);
  });
});

describe('conventions (R35)', () => {
  const seed = () => world({ note_conventions: [{ user_id: USER, id: 'conv-1', body: 'parens are rounds', example_line: '10 (3)', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }] });

  it('edits and deletes change the list and no set row', async () => {
    const { db, supabase } = seed();
    await finish(supabase, 'Push ups 20', [L(1, 'n:Push ups', 'r:20')]);
    const before = JSON.stringify(db.tables.workout_set_logs);
    expect(await editConvention(supabase, USER, 'conv-1', ' parens are sets ')).toMatchObject({ ok: true, value: { body: 'parens are sets', exampleLine: '10 (3)' } });
    expect(await editConvention(supabase, USER, 'conv-1', 'x'.repeat(201))).toMatchObject({ ok: false, status: 400 });
    expect(await editConvention(supabase, USER, 'conv-1', '  ')).toMatchObject({ ok: false, status: 400 });
    expect(await editConvention(supabase, USER, 'missing', 'x')).toMatchObject({ ok: false, status: 404 });
    expect(await deleteConvention(supabase, USER, 'conv-1')).toMatchObject({ ok: true });
    expect(await deleteConvention(supabase, USER, 'conv-1')).toMatchObject({ ok: false, status: 404 });
    expect(await listConventions(supabase, USER)).toEqual([]);
    expect(JSON.stringify(db.tables.workout_set_logs)).toBe(before);
  });

  it('a parse after a delete is not given it', async () => {
    const { supabase } = seed();
    await deleteConvention(supabase, USER, 'conv-1');
    await save(supabase, 'Push ups 20');
    const { client, create } = model([L(1, 'n:Push ups', 'r:20')]);
    await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client);
    expect(JSON.stringify(create.mock.calls[0][0])).not.toContain('parens');
  });
});

describe('routines (R38, R42)', () => {
  const BODY = 'Leg swings 10\nHip circles 10';

  it('saves the heading and the lines as typed', async () => {
    const { supabase } = world();
    const saved = await saveRoutine(supabase, USER, { name: ' Hip Warmup ', body: '  Leg swings 10\nHip circles 10  ' });
    expect(saved).toMatchObject({ ok: true, value: { name: 'Hip Warmup', body: '  Leg swings 10\nHip circles 10  ' } });
    expect(await listRoutines(supabase, USER)).toHaveLength(1);
  });

  it('refuses a name that is another routine\'s or a library entry\'s, by the same words', async () => {
    const { db, supabase } = world();
    await saveRoutine(supabase, USER, { name: 'Hip Warmup', body: BODY });
    expect(await saveRoutine(supabase, USER, { name: 'hip warm-up', body: BODY })).toMatchObject({ ok: false, status: 409, message: ROUTINE_NAME_TAKEN });
    expect(await saveRoutine(supabase, USER, { name: 'bench press', body: BODY })).toMatchObject({ ok: false, status: 409, message: ROUTINE_NAME_IS_EXERCISE });
    db.tables.exercise_definitions.find(d => d.id === 'pushups')!.aliases = ['Press ups'];
    expect(await saveRoutine(supabase, USER, { name: 'Press Ups', body: BODY })).toMatchObject({ ok: false, status: 409, message: ROUTINE_NAME_IS_EXERCISE });
    expect(db.tables.note_routines).toHaveLength(1);
  });

  it('refuses the 51st routine, a 21st line, a blank line, 1,001 characters, and names of 2 and 61', async () => {
    const { db, supabase } = world();
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `Move ${i}`).join('\n');
    expect(await saveRoutine(supabase, USER, { name: 'Twenty', body: lines(20) })).toMatchObject({ ok: true });
    expect(await saveRoutine(supabase, USER, { name: 'Twenty one', body: lines(21) })).toMatchObject({ ok: false, status: 400 });
    expect(await saveRoutine(supabase, USER, { name: 'Gap', body: 'a\n\nb' })).toMatchObject({ ok: false, status: 400 });
    expect(await saveRoutine(supabase, USER, { name: 'Trailing', body: 'a\nb\n' })).toMatchObject({ ok: false, status: 400 });
    expect(await saveRoutine(supabase, USER, { name: 'Empty', body: ' ' })).toMatchObject({ ok: false, status: 400 });
    expect(await saveRoutine(supabase, USER, { name: 'Long', body: 'x'.repeat(1001) })).toMatchObject({ ok: false, status: 400 });
    // Counted as Postgres counts: 1,000 characters, 4,000 bytes and 2,000 UTF-16 units.
    expect(await saveRoutine(supabase, USER, { name: 'Multi-byte', body: '💪'.repeat(1000) })).toMatchObject({ ok: true });
    expect(await saveRoutine(supabase, USER, { name: 'ab', body: BODY })).toMatchObject({ ok: false, status: 400 });
    expect(await saveRoutine(supabase, USER, { name: 'n'.repeat(61), body: BODY })).toMatchObject({ ok: false, status: 400 });
    expect(await saveRoutine(supabase, USER, { name: 'n'.repeat(60), body: BODY })).toMatchObject({ ok: true });
    db.tables.note_routines = Array.from({ length: 50 }, (_, i) => ({ user_id: USER, id: `r${i}`, name: `Routine number ${i}`, body: BODY, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }));
    expect(await saveRoutine(supabase, USER, { name: 'One too many', body: BODY })).toMatchObject({ ok: false, status: 409, message: TOO_MANY_ROUTINES });
  });

  it('rename, edit and delete change the routine and no note or set row', async () => {
    const { db, supabase } = world();
    await finish(supabase, 'Hip Warmup\nLeg swings 10\nHip circles 10\n\nPush ups 20', [L(2, 'n:Leg swings', 'r:10'), L(3, 'n:Hip circles', 'r:10'), L(5, 'n:Push ups', 'r:20')]);
    const saved = await saveRoutine(supabase, USER, { name: 'Hip Warmup', body: BODY });
    const other = await saveRoutine(supabase, USER, { name: 'Finisher', body: 'Plank 60s' });
    const id = saved.ok ? saved.value.id : '';
    const before = JSON.stringify([db.tables.workout_notes, db.tables.workout_set_logs]);

    expect(await changeRoutine(supabase, USER, id, { name: 'Hip Opener' })).toMatchObject({ ok: true, value: { name: 'Hip Opener', body: BODY } });
    expect(await changeRoutine(supabase, USER, id, { body: 'Leg swings 12' })).toMatchObject({ ok: true, value: { name: 'Hip Opener', body: 'Leg swings 12' } });
    expect(await changeRoutine(supabase, USER, id, { name: 'finisher' })).toMatchObject({ ok: false, status: 409, message: ROUTINE_NAME_TAKEN });
    expect(await changeRoutine(supabase, USER, id, { name: 'ab' })).toMatchObject({ ok: false, status: 400 });
    expect(await changeRoutine(supabase, USER, id, { body: 'a\n\nb' })).toMatchObject({ ok: false, status: 400 });
    expect(await changeRoutine(supabase, USER, id, {})).toMatchObject({ ok: false, status: 400 });
    expect(await changeRoutine(supabase, USER, 'missing', { name: 'Whatever' })).toMatchObject({ ok: false, status: 404 });
    // A rename may take a library entry's name: only a save is refused that (plan.md, API).
    expect(await changeRoutine(supabase, USER, id, { name: 'Hip Opener ' })).toMatchObject({ ok: true });
    expect(await deleteRoutine(supabase, USER, other.ok ? other.value.id : '')).toMatchObject({ ok: true });
    expect(await deleteRoutine(supabase, USER, 'missing')).toMatchObject({ ok: false, status: 404 });
    expect(JSON.stringify([db.tables.workout_notes, db.tables.workout_set_logs])).toBe(before);
  });
});

describe('what a heading offers (R37, R40, R41, R43)', () => {
  const HEADED = 'Hip Warmup\nLeg swings 10\nHip circles 10\n\nPush ups 20';
  const HEADED_LINES = [L(1, 'n:Hip Warmup'), L(2, 'n:Leg swings', 'r:10'), L(3, 'n:Hip circles', 'r:10'), L(5, 'n:Push ups', 'r:20')];
  const offers = async (supabase: Admin, eventId = EVENT) => (await review(supabase, eventId)).headings.map(h => [h.text, h.offer]);
  const routine = (db: ReturnType<typeof world>['db'], body: string, updatedAt: string, name = 'Hip Warmup') => {
    (db.tables.note_routines ??= []).push({ user_id: USER, id: `r-${name}`, name, body, created_at: updatedAt, updated_at: updatedAt });
  };

  it('offers "Save as" on an unsaved headed group, and a parse writes no routine', async () => {
    const { db, supabase } = world();
    await finish(supabase, HEADED, HEADED_LINES);
    expect(await offers(supabase)).toEqual([['Hip Warmup', 'save']]);
    expect(db.tables.note_routines ?? []).toEqual([]);
    // The heading is not an exercise: not flagged, nothing logged under it (R37).
    expect((await review(supabase)).lines[0]).toMatchObject({ kind: 'heading', flags: [] });
  });

  it('stops offering "Save as" on an older note once the routine exists', async () => {
    const { supabase } = world();
    await finish(supabase, HEADED, HEADED_LINES, 'note-a');
    await finish(supabase, HEADED, HEADED_LINES, 'note-b');
    const body = (await review(supabase, 'note-b')).headings[0].body.join('\n');
    await saveRoutine(supabase, USER, { name: 'Hip Warmup', body });
    expect(await offers(supabase, 'note-a')).toEqual([['Hip Warmup', null]]);
    expect(await offers(supabase, 'note-b')).toEqual([['Hip Warmup', null]]);
  });

  it('offers "Fill" for a routine\'s name standing alone, logs nothing, and lists no flag for it (R40)', async () => {
    const { db, supabase } = world();
    routine(db, 'Leg swings 10\nHip circles 10', '2026-12-01T00:00:00Z');
    await save(supabase, 'Hip Warmup\n\nPush ups 20');
    const { client, create } = model([L(1, 'n:Hip Warmup'), L(3, 'n:Push ups', 'r:20')]);
    await parseNote(supabase, USER, { eventId: EVENT, eventDate: DATE }, client);
    expect(await offers(supabase)).toEqual([['Hip Warmup', 'fill']]);
    expect(sets(db)).toEqual(['Push-Ups ×20']);
    expect(db.tables.workout_notes[0].raw_text).toBe('Hip Warmup\n\nPush ups 20');
    expect(await listOpenFlags(supabase, USER)).toEqual([]);
    // The model is given the note and no routine that is not in it.
    expect(JSON.stringify(create.mock.calls[0][0])).not.toContain('Leg swings');
  });

  it('offers "Update" only on a note finished after the routine last changed, with differing lines', async () => {
    const { db, supabase } = world();
    routine(db, 'Leg swings 10\nHip circles 10', '2026-12-01T00:00:00Z');
    await finish(supabase, HEADED.replace('Leg swings 10', 'Leg swings 15'), [L(1, 'n:Hip Warmup'), L(2, 'n:Leg swings', 'r:15'), L(3, 'n:Hip circles', 'r:10'), L(5, 'n:Push ups', 'r:20')]);
    expect(await offers(supabase)).toEqual([['Hip Warmup', 'update']]);
    expect(db.tables.note_routines[0].body).toBe('Leg swings 10\nHip circles 10');

    // "Not now": the routine is as it was and this note does not ask again.
    await resolve(supabase, undefined, { kind: 'not-now', routineId: 'r-Hip Warmup' });
    expect(await offers(supabase)).toEqual([['Hip Warmup', null]]);
    expect(db.tables.note_routines[0].body).toBe('Leg swings 10\nHip circles 10');
  });

  it('offers no "Update" for trailing spaces, or on a note finished before the routine last changed', async () => {
    const same = world();
    routine(same.db, 'Leg swings 10\nHip circles 10', '2026-12-01T00:00:00Z');
    await finish(same.supabase, 'Hip Warmup\nLeg swings 10  \n  Hip circles 10\n\nPush ups 20', HEADED_LINES);
    expect(await offers(same.supabase)).toEqual([['Hip Warmup', null]]);

    const older = world();
    await finish(older.supabase, HEADED.replace('Leg swings 10', 'Leg swings 15'), [L(1, 'n:Hip Warmup'), L(2, 'n:Leg swings', 'r:15'), L(3, 'n:Hip circles', 'r:10'), L(5, 'n:Push ups', 'r:20')]);
    routine(older.db, 'Leg swings 10\nHip circles 10', '2099-01-01T00:00:00Z');
    expect(await offers(older.supabase)).toEqual([['Hip Warmup', null]]);
  });

  it('accepting "Update" replaces the routine\'s lines and changes no earlier note or set', async () => {
    const { db, supabase } = world();
    routine(db, 'Leg swings 10\nHip circles 10', '2026-12-01T00:00:00Z');
    await finish(supabase, HEADED, HEADED_LINES, 'note-a');
    await finish(supabase, HEADED.replace('Leg swings 10', 'Leg swings 15'), [L(1, 'n:Hip Warmup'), L(2, 'n:Leg swings', 'r:15'), L(3, 'n:Hip circles', 'r:10'), L(5, 'n:Push ups', 'r:20')], 'note-b');
    const before = JSON.stringify([db.tables.workout_notes.find(n => n.event_id === 'note-a'), rowsOf(db, 'workout_set_logs', 'note-a')]);
    const heading = (await review(supabase, 'note-b')).headings[0];
    expect(heading.offer).toBe('update');
    await changeRoutine(supabase, USER, heading.routine!.id, { body: heading.body.join('\n') });
    expect(db.tables.note_routines[0].body).toBe('Leg swings 15\nHip circles 10');
    expect(JSON.stringify([db.tables.workout_notes.find(n => n.event_id === 'note-a'), rowsOf(db, 'workout_set_logs', 'note-a')])).toBe(before);
    expect(await offers(supabase, 'note-b')).toEqual([['Hip Warmup', null]]);
  });

  it('leaves nothing behind a deleted or renamed routine, and offers nothing on a group over a limit', async () => {
    const { db, supabase } = world();
    routine(db, 'Leg swings 10\nHip circles 10', '2026-12-01T00:00:00Z');
    await finish(supabase, HEADED.replace('Leg swings 10', 'Leg swings 15'), [L(1, 'n:Hip Warmup'), L(2, 'n:Leg swings', 'r:15'), L(3, 'n:Hip circles', 'r:10'), L(5, 'n:Push ups', 'r:20')]);
    await changeRoutine(supabase, USER, 'r-Hip Warmup', { name: 'Hip Opener' });
    // Renamed: the old name is no routine now, so the old note offers to save it under that name only.
    expect(await offers(supabase)).toEqual([['Hip Warmup', 'save']]);
    await deleteRoutine(supabase, USER, 'r-Hip Warmup');
    expect(await offers(supabase)).toEqual([['Hip Warmup', 'save']]);

    const big = world();
    const many = Array.from({ length: 21 }, (_, i) => `Move ${String.fromCharCode(97 + i)} 10`);
    await finish(big.supabase, ['Long Warmup', ...many].join('\n'), [L(1, 'n:Long Warmup'), ...many.map((m, i) => L(i + 2, `n:${m.slice(0, -3)}`, 'r:10'))]);
    expect(await offers(big.supabase)).toEqual([['Long Warmup', null]]);
  });
});
