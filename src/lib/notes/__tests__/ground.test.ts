import { describe, expect, it } from 'vitest';
import { groundNote } from '../ground';
import { locatePositions } from '../locate';
import type { GroundedNote, LinePositions } from '../types';
import { L, LIBRARY, ground, past, reasons, show } from './helpers';

// The grounding library: docs/specs/note-logging/requirements.md R5, R6, R8,
// R9, R11, R21, R31, R34, R36 and the line identity R3 stands on.

const BENCH = [past('bench', '2026-12-01', { weight: '200 lb', reps: '5' })];
const PUSHUPS = [past('pushups', '2026-12-01', { reps: '25' })];
const RDL = [past('sl-rdl', '2026-12-01', { weight: '20 lb', reps: '10' })];
const HANG = [past('deadhang', '2026-12-01', { duration: '3:00' })];
const sets = (result: GroundedNote, line = 1) => result.lines[line - 1].sets.map(show);

describe('R5: code reads every number from the note', () => {
  const note = 'Bench Press 185x5';
  const at = (text: string, from = 0) => ({ start: note.indexOf(text, from), end: note.indexOf(text, from) + text.length });
  const run = (positions: LinePositions[]) => groundNote({ note, positions, library: LIBRARY, history: BENCH });
  const name = at('Bench Press');

  it('reads the digits at the positions given', () => {
    const result = run([{ line: 0, name, parts: [{ role: 'weight', span: at('185') }, { role: 'reps', span: at('5', 15) }] }]);
    expect(sets(result)).toEqual(['185@5']);
    expect(result.lines[0].flags).toEqual([]);
    expect(result.writes.sets).toMatchObject([{ definitionId: 'bench', exerciseName: 'Bench Press', setNumber: 1, actualWeight: '185 lb', actualReps: '5', actualDuration: null }]);
  });

  it('rejects a position outside the note or the line', () => {
    for (const span of [{ start: 12, end: 99 }, { start: -1, end: 3 }, { start: 14, end: 14 }, { start: 1.5, end: 3 }]) {
      const result = run([{ line: 0, name, parts: [{ role: 'weight', span }] }]);
      expect(reasons(result, 1)).toContain('rejected');
      expect(result.lines[0].sets).toEqual([]);
      expect(result.writes.sets).toEqual([]);
    }
  });

  it('rejects overlapping positions', () => {
    const result = run([{ line: 0, name, parts: [{ role: 'weight', span: at('185') }, { role: 'reps', span: at('85') }] }]);
    expect(reasons(result, 1)).toContain('rejected');
    expect(result.writes.sets).toEqual([]);
  });

  it('rejects text that is not a number where one is required', () => {
    for (const [role, text] of [['reps', 'Press'], ['weight', 'x'], ['sets', '185'], ['reps', '185x5'], ['duration', 'Bench']] as const) {
      const result = run([{ line: 0, name: role === 'reps' && text === 'Press' ? undefined : name, parts: [{ role, span: at(text) }] }]);
      expect(reasons(result, 1), `${role} "${text}"`).toContain('rejected');
      expect(result.writes.sets).toEqual([]);
    }
  });

  it('rejects one line and reads the others', () => {
    const two = 'Bench Press 185x5\nPush ups 20';
    const { positions } = locatePositions(two, [L(1, 'n:Bench Press', 'w:999', 'r:5'), L(2, 'n:Push ups', 'r:20')]);
    const result = groundNote({ note: two, positions, library: LIBRARY, history: [...BENCH, ...PUSHUPS] });
    expect(reasons(result, 1)).toEqual(['rejected', 'orphan-number']);
    expect(result.lines[0].name?.text).toBe('Bench Press');
    expect(result.writes.sets.map(s => s.exerciseName)).toEqual(['Push-Ups']);
  });

  it('names positions for a line that does not exist, or a line read twice', () => {
    const result = run([
      { line: 4, parts: [] },
      { line: 0, name, parts: [{ role: 'weight', span: at('185') }, { role: 'reps', span: at('5', 15) }] },
      { line: 0, name, parts: [{ role: 'reps', span: at('185') }] },
    ]);
    expect(result.issues).toHaveLength(2);
    expect(sets(result)).toEqual(['185@5']);
    expect(reasons(result, 1)).toEqual(['ambiguous']);
  });

  it('rejects a number that is part of something longer', () => {
    const history = [...BENCH, ...PUSHUPS, past('pullups', '2026-12-01', { weight: 'BW+45', reps: '8' })];
    const cases: [string, string[]][] = [
      ['Pull ups BW+25 x 5', ['n:Pull ups', 'w:25', 'r:5']],
      ['Pull ups BW+25 x 5', ['n:Pull ups', 'w:BW+25', 'r:5']],
      ['Bench press 70% x 5', ['n:Bench press', 'w:70', 'r:5']],
      ['Bench press 182.5 x 5', ['n:Bench press', 'w:182', 'r:5']],
      ['Push ups 5k', ['n:Push ups', 'r:5']],
      ['Push ups V5', ['n:Push ups', 'r:5']],
      ['Push ups 20m', ['n:Push ups', 'r:20']],
      ['Push ups 3 min', ['n:Push ups', 'r:3']],
      ['Push ups 8-10', ['n:Push ups', 'r:8']],
      ['Push ups 20 lb', ['n:Push ups', 'r:20']],
      ['Deadhang 3 minimum', ['n:Deadhang', 'd:3 minimum']],
      ['Deadhang 2:30', ['n:Deadhang', 'r:30']],
    ];
    for (const [note, pieces] of cases) {
      const result = ground(note, [L(1, ...pieces)], { history, weightContext: { unit: 'lb', bodyWeightLb: 180 } });
      expect(reasons(result, 1), `${note} as ${pieces.join(' ')}`).toContain('rejected');
      expect(result.writes.sets).toEqual([]);
    }
  });

  it('rejects a position with no known role, and survives a malformed one', () => {
    const odd = [{ line: 0, name, parts: [{ role: 'mass', span: at('185') }, { role: 'reps', span: at('5', 15) }] }] as unknown as LinePositions[];
    expect(reasons(run(odd), 1)).toContain('rejected');
    const broken = [{ line: 0, name, parts: [null] }] as unknown as LinePositions[];
    expect(reasons(run(broken), 1)).toContain('rejected');
    expect(() => groundNote({ note, positions: null as unknown as LinePositions[], library: LIBRARY })).not.toThrow();
  });
});

describe('locatePositions: the model quotes, code finds', () => {
  it('finds pieces left to right, a number whole', () => {
    const note = 'Squat 65x5, 5';
    const { positions } = locatePositions(note, [L(1, 'n:Squat', 'r:5', 'r:5')]);
    // "5" is not the 5 inside "65".
    expect(positions[0].parts.map(p => p.span)).toEqual([{ start: 9, end: 10 }, { start: 12, end: 13 }]);
  });

  it('rejects a quote that is not in the line, in order', () => {
    const note = 'Squat 65x5\nBench 100x3';
    expect(locatePositions(note, [L(1, 'n:Squat', 'w:56', 'r:5')]).positions[0].rejected).toMatch(/56/);
    expect(locatePositions(note, [L(1, 'n:Squat', 'r:5', 'w:65')]).positions[0].rejected).toMatch(/65/);
    expect(locatePositions(note, [L(1, 'n:Squat', 'w:100')]).positions[0].rejected).toMatch(/100/);
    expect(locatePositions(note, [L(1, 'n:Squat', 'n:Squat')]).positions[0].rejected).toMatch(/two names/);
  });

  it('matches a name through doubled spaces, case and curly apostrophes', () => {
    const note = 'Sing Arm Seated  Cable Pulldown 100\nFarmer’s carry 50';
    const { positions } = locatePositions(note, [L(1, 'n:sing arm seated cable pulldown', 'w:100'), L(2, "n:Farmer's carry", 'w:50')]);
    expect(positions.map(p => p.rejected)).toEqual([undefined, undefined]);
    expect(note.slice(positions[0].name!.start, positions[0].name!.end)).toBe('Sing Arm Seated  Cable Pulldown');
  });

  it('drops anything that is not a line, and says so', () => {
    expect(locatePositions('a', 'nonsense')).toEqual({ positions: [], issues: ['the answer is not a list of lines'] });
    const { positions, issues } = locatePositions('Squat 5', [null, 7, { line: 9, pieces: [] }, { line: 1, pieces: [{ role: 'mass', text: '5' }] }, { line: 1 }]);
    expect(issues).toHaveLength(4);
    expect(positions).toHaveLength(1);
    expect(positions[0].rejected).toBeDefined();
  });
});

describe('R6: shorthand, expanded in code', () => {
  const cases: [string, string[], string[]][] = [
    ['Bench Press 40 3x12', ['n:Bench Press', 'w:40', 's:3', 'r:12'], ['40@12', '40@12', '40@12']],
    ['Bench Press 185x5, 5, 5', ['n:Bench Press', 'w:185', 'r:5', 'r:5', 'r:5'], ['185@5', '185@5', '185@5']],
    ['Bench Press 65s x 8 8 6', ['n:Bench Press', 'w:65', 'r:8', 'r:8', 'r:6'], ['65@8', '65@8', '65@6']],
    ['Zercher Bulgarian 65x5 for 3', ['n:Zercher Bulgarian', 'w:65', 'r:5', 's:3'], ['65@5', '65@5', '65@5']],
    ['Push ups 20 for 3', ['n:Push ups', 'r:20', 's:3'], ['20', '20', '20']],
    ['Offset ring x4 for 3', ['n:Offset ring', 'r:4', 's:3'], ['4', '4', '4']],
    ['Cable horizontal pull 100/120/120 x 5 for 3', ['n:Cable horizontal pull', 'w:100', 'w:120', 'w:120', 'r:5', 's:3'], ['100@5', '120@5', '120@5']],
    ['Sing Arm Seated  Cable Pulldown 100/130/130 x 5', ['n:Sing Arm Seated Cable Pulldown', 'w:100', 'w:130', 'w:130', 'r:5'], ['100@5', '130@5', '130@5']],
    ['Goblet held Bulgarian split squat 50 x 5 x 3 ', ['n:Goblet held Bulgarian split squat', 'w:50', 'r:5', 's:3'], ['50@5', '50@5', '50@5']],
    ['Horizontal single arm cable row 100 x 5 x 2', ['n:Horizontal single arm cable row', 'w:100', 'r:5', 's:2'], ['100@5', '100@5']],
    ['Tabatha hang 2:30 full body weight 5:30 70%', ['n:Tabatha hang', 'd:2:30', 'c:full body weight', 'd:5:30', 'c:70%'], ['[2:30]', '[5:30]']],
    ['Tabatha hangs: 3 min full weight, 5 minutes 70%', ['n:Tabatha hangs', 'd:3 min', 'c:full weight', 'd:5 minutes', 'c:70%'], ['[3 min]', '[5 minutes]']],
    ['Bench Press 185 lbs x 5', ['n:Bench Press', 'w:185 lbs', 'r:5'], ['185 lbs@5']],
  ];
  it.each(cases)('%s', (note, pieces, expected) => {
    const result = ground(note, [L(1, ...pieces)], { history: BENCH });
    expect(sets(result)).toEqual(expected);
    expect(reasons(result, 1)).not.toContain('rejected');
    expect(reasons(result, 1)).not.toContain('orphan-number');
  });

  it('keeps a unit the position left out with its number', () => {
    const result = ground('Deadhang 3 min, 90s, 2 minutes, 1 m', [L(1, 'n:Deadhang', 'd:3', 'd:90', 'd:2', 'd:1')], { history: HANG });
    expect(sets(result)).toEqual(['[3 min]', '[90s]', '[2 minutes]', '[1 m]']);
    const weighted = ground('Bench Press 100kg x 5', [L(1, 'n:Bench Press', 'w:100', 'r:5')], { history: BENCH });
    expect(sets(weighted)).toEqual(['100kg@5']);
  });

  it('assumes no order: the same shape reads either way, as the model assigns it', () => {
    const repsThenSets = ground('Pushups: 20 x 3', [L(1, 'n:Pushups', 'r:20', 's:3')], { history: PUSHUPS });
    expect(sets(repsThenSets)).toEqual(['20', '20', '20']);
    expect(repsThenSets.lines[0].flags).toEqual([]);
    const weightThenReps = ground('Singe leg RDL 15 x 5', [L(1, 'n:Singe leg RDL', 'w:15', 'r:5')], { history: RDL });
    expect(sets(weightThenReps)).toEqual(['15@5']);
    expect(weightThenReps.lines[0].flags).toEqual([]);
  });

  it('rejects numbers that do not pair into sets', () => {
    const uneven = ground('Bench Press 100/120 x 5, 5, 5', [L(1, 'n:Bench Press', 'w:100', 'w:120', 'r:5', 'r:5', 'r:5')], { history: BENCH });
    expect(reasons(uneven, 1)).toContain('rejected');
    const disagree = ground('Bench Press 185x5, 5, 5 for 2', [L(1, 'n:Bench Press', 'w:185', 'r:5', 'r:5', 'r:5', 's:2')], { history: BENCH });
    expect(reasons(disagree, 1)).toContain('rejected');
    const countOnly = ground('Bench Press for 3', [L(1, 'n:Bench Press', 's:3')], { history: BENCH });
    expect(reasons(countOnly, 1)).toContain('rejected');
    const tooMany = ground('Push ups 5 x 60 x 60', [L(1, 'n:Push ups', 'r:5', 's:60', 's:60')], { history: PUSHUPS });
    expect(reasons(tooMany, 1)).toContain('rejected');
  });
});

describe('R34: two set counts multiply', () => {
  const note = 'Push ups 10 (3) for 3';
  const line = L(1, 'n:Push ups', 'r:10', 's:3', 's:3');

  it('reads nine sets under a convention the athlete holds, unflagged', () => {
    const result = ground(note, [{ ...line, conventionId: 'c1' }], { history: PUSHUPS, conventionIds: ['c1'] });
    expect(sets(result)).toEqual(Array(9).fill('10'));
    expect(result.lines[0].flags).toEqual([]);
    expect(result.lines[0].conventionId).toBe('c1');
    expect(result.lines[0].counts.map(c => c.text)).toEqual(['3', '3']);
    expect(result.writes.sets).toHaveLength(9);
  });

  it('holds the line when no convention the athlete holds explains the second count', () => {
    for (const conventionId of [undefined, 'not-theirs']) {
      const result = ground(note, [{ ...line, conventionId }], { history: PUSHUPS, conventionIds: ['c1'] });
      expect(sets(result)).toEqual(Array(9).fill('10'));
      expect(reasons(result, 1)).toEqual(['ambiguous']);
      expect(result.lines[0].conventionId).toBeUndefined();
      expect(result.writes.sets).toEqual([]);
    }
  });

  it('reads "10x10 (3) for 3" as nine sets of 10 at 10', () => {
    const result = ground('SL Calf Raise Pinch 10x10 (3) for 3', [{ ...L(1, 'n:SL Calf Raise Pinch', 'w:10', 'r:10', 's:3', 's:3'), conventionId: 'c1' }], { conventionIds: ['c1'] });
    expect(sets(result)).toEqual(Array(9).fill('10@10'));
  });
});

describe('R8: text that is not a set is kept', () => {
  it('keeps a comment and leftover words as the exercise note', () => {
    const note = 'Pull ups 5 for 2 (till I felt I couldn’t get another set of 5) \nPullups 6 x 2 extra controlled on descent ';
    const result = ground(note, [L(1, 'n:Pull ups', 'r:5', 's:2', 'c:till I felt I couldn’t get another set of 5'), L(2, 'n:Pullups', 'r:6', 's:2')], {
      history: [past('pullups', '2026-12-01', { reps: '8' })],
    });
    expect(result.lines[0].notes.map(n => n.text)).toEqual(['till I felt I couldn’t get another set of 5']);
    expect(result.lines[1].notes.map(n => n.text)).toEqual(['extra controlled on descent']);
    expect(result.lines.flatMap(l => l.flags)).toEqual([]);
    expect(result.writes.exerciseNotes).toEqual([{ definitionId: 'pullups', note: 'till I felt I couldn’t get another set of 5; extra controlled on descent' }]);
    expect(result.writes.sets.map(s => s.setNumber)).toEqual([1, 2, 3, 4]);
  });

  it('keeps a line under an exercise as its note, and a line under none as the session note', () => {
    const note = 'Felt strong today\n\nBench Press 185x5\nleft shoulder tight';
    const result = ground(note, [L(3, 'n:Bench Press', 'w:185', 'r:5')], { history: BENCH });
    expect(result.lines.map(l => l.kind)).toEqual(['session', 'blank', 'exercise', 'exercise']);
    expect(result.writes.sessionNote).toBe('Felt strong today');
    expect(result.writes.exerciseNotes).toEqual([{ definitionId: 'bench', note: 'left shoulder tight' }]);
  });

  it('accounts for every character', () => {
    const note = 'Pull ups 5 for 2 (slow)\n\n  Bench Press: 65s x 8 8 (7)';
    const result = ground(note, [L(1, 'n:Pull ups', 'r:5', 's:2', 'c:slow'), L(3, 'n:Bench Press', 'w:65', 'r:8', 'r:8')]);
    const by = (kind: string) => result.partition.filter(s => s.kind === kind).map(s => note.slice(s.span.start, s.span.end));
    expect(by('name')).toEqual(['Pull ups', 'Bench Press']);
    expect(by('number')).toEqual(['5', '2', '65', '8', '8']);
    expect(by('note')).toEqual(['slow']);
    expect(by('orphan')).toEqual(['7']);
    expect(by('notation')).toEqual(['for', '(', ')', ':', 's', 'x', '(', ')']);
    expect(result.partition.map(s => note.slice(s.span.start, s.span.end)).join('')).toBe(note);
  });
});

describe('R9: a whole-session result', () => {
  it('reads a time as a for-time score', () => {
    const result = ground('Fran 4:32', [L(1, 't:4:32')]);
    expect(result.score).toMatchObject({ type: 'for-time', timeSeconds: 272, time: { text: '4:32' } });
    expect(result.writes.score).toBe(result.score);
    expect(result.writes.sessionNote).toBe('Fran');
    expect(result.lines[0].flags).toEqual([]);
  });

  it('reads rounds and reps as an AMRAP score', () => {
    const result = ground('Cindy\n14 rounds + 7', [L(2, 'o:14', 'p:7')]);
    expect(result.score).toMatchObject({ type: 'amrap', rounds: 14, reps: 7, roundsQuote: { text: '14' }, repsQuote: { text: '7' } });
    expect(ground('12 rounds', [L(1, 'o:12')]).score).toMatchObject({ type: 'amrap', rounds: 12, reps: 0 });
  });

  it('rejects a time with no unit, a mixed result, and a second score', () => {
    expect(ground('Fran 272', [L(1, 't:272')]).score).toBeNull();
    expect(ground('4:32 and 5 rounds', [L(1, 't:4:32', 'o:5')]).score).toBeNull();
    const twice = ground('Fran 4:32\nGrace 3:10', [L(1, 't:4:32'), L(2, 't:3:10')]);
    expect(twice.score).toMatchObject({ timeSeconds: 272 });
    expect(reasons(twice, 2)).toEqual(['rejected']);
  });
});

describe('R11: each flag rule, tripped and not', () => {
  it('an exercise that does not resolve', () => {
    const tripped = ground('Star jumps x5 for 3', [L(1, 'n:Star jumps', 'r:5', 's:3')]);
    expect(reasons(tripped, 1)).toEqual(['exercise']);
    expect(tripped.writes.sets).toEqual([]);
    const clear = ground('Push ups 20 for 3', [L(1, 'n:Push ups', 'r:20', 's:3')], { history: PUSHUPS });
    expect(clear.lines[0].flags).toEqual([]);
    expect(clear.writes.sets).toHaveLength(3);
  });

  it('an exercise flag carries what to offer', () => {
    const variant = ground('Goblet held Bulgarian split squat 50 x 5', [L(1, 'n:Goblet held Bulgarian split squat', 'w:50', 'r:5')]);
    expect(variant.lines[0].flags).toEqual([{ reason: 'exercise', suggestions: ['bulgarian'], newExerciseFirst: true }]);
    const several = ground('Single leg calf raise: 15', [L(1, 'n:Single leg calf raise', 'r:15')]);
    expect(several.lines[0].flags[0]).toMatchObject({ reason: 'exercise', suggestions: ['calf-a', 'calf-b', 'calf-hold'] });
    expect(several.lines[0].flags[0].newExerciseFirst).toBeUndefined();
  });

  it('a model proposal is a suggestion, never a resolution', () => {
    const result = ground('press 135x5', [{ ...L(1, 'n:press', 'w:135', 'r:5'), proposedDefinitionId: 'ohp' }], {
      history: [past('ohp', '2026-12-01', { weight: '100 lb', reps: '5' })],
    });
    expect(result.lines[0].match).toEqual({ status: 'none', variantOf: [] });
    expect(result.lines[0].flags[0]).toMatchObject({ reason: 'exercise' });
    expect(result.lines[0].flags[0].suggestions?.[0]).toBe('ohp');
    expect(result.writes.sets).toEqual([]);
    const unknown = ground('press 135x5', [{ ...L(1, 'n:press', 'w:135', 'r:5'), proposedDefinitionId: 'not-in-library' }]);
    expect(unknown.lines[0].flags[0].suggestions).not.toContain('not-in-library');
  });

  it('a number assigned to nothing', () => {
    const tripped = ground('Push ups 20 for 3 (2)', [L(1, 'n:Push ups', 'r:20', 's:3')], { history: PUSHUPS });
    expect(tripped.lines[0].flags).toEqual([{ reason: 'orphan-number', detail: '2' }]);
    expect(tripped.writes.sets).toEqual([]);
    const clear = ground('Push ups 20 for 3 (2 slow)', [L(1, 'n:Push ups', 'r:20', 's:3', 'c:2 slow')], { history: PUSHUPS });
    expect(clear.lines[0].flags).toEqual([]);
  });

  it('a line the model marked ambiguous', () => {
    const line = L(1, 'n:Push ups', 'r:20', 's:3');
    expect(reasons(ground('Push ups 20 x 3', [{ ...line, ambiguous: true }], { history: PUSHUPS }), 1)).toEqual(['ambiguous']);
    expect(reasons(ground('Push ups 20 x 3', [line], { history: PUSHUPS }), 1)).toEqual([]);
  });

  it('a weight on an exercise logged by reps alone', () => {
    const tripped = ground('Pushups: 20 x 3', [L(1, 'n:Pushups', 'w:20', 'r:3')], { history: PUSHUPS });
    expect(tripped.lines[0].flags).toEqual([{ reason: 'role-not-logged', detail: 'weight' }, { reason: 'no-history', detail: 'first set by weight and reps' }]);
    expect(tripped.writes.sets).toEqual([]);
    const clear = ground('Pushups: 20 x 3', [L(1, 'n:Pushups', 'r:20', 's:3')], { history: PUSHUPS });
    expect(clear.lines[0].flags).toEqual([]);
    // The library says the entry takes a weight, though no set has yet.
    const library = LIBRARY.map(e => (e.id === 'pushups' ? { ...e, logFields: ['weight' as const] } : e));
    const declared = ground('Pushups: 20 x 3', [L(1, 'n:Pushups', 'w:20', 'r:3')], { history: PUSHUPS, library });
    // Still held: it would be the first weighted set, and set that measure's baseline.
    expect(declared.lines[0].flags).toEqual([{ reason: 'no-history', detail: 'first set by weight and reps' }]);
    expect(declared.writes.sets).toEqual([]);
  });

  it('the first set by a measure the exercise has never been logged in', () => {
    const library = LIBRARY.map(e => (e.id === 'pullups' ? { ...e, logFields: ['weight' as const, 'reps' as const, 'duration' as const] } : e));
    const history = [past('pullups', '2026-12-01', { reps: '8' })];
    const weighted = ground('Pull ups 100 x 5', [L(1, 'n:Pull ups', 'w:100', 'r:5')], { history, library });
    expect(reasons(weighted, 1)).toEqual(['no-history']);
    const timed = ground('Pull ups 0:30', [L(1, 'n:Pull ups', 'd:0:30')], { history, library });
    expect(reasons(timed, 1)).toEqual(['no-history', 'unlike-last-session']);
    expect(reasons(ground('Pull ups 7', [L(1, 'n:Pull ups', 'r:7')], { history, library }), 1)).toEqual([]);
  });

  it('a score on a held line is held with it', () => {
    const orphan = ground('Bench press 185x5\nTime 12:30 7', [L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 't:12:30')], { history: BENCH });
    expect(reasons(orphan, 2)).toEqual(['orphan-number']);
    expect(orphan.score).toMatchObject({ timeSeconds: 750 });
    expect(orphan.writes.score).toBeNull();
    const unsure = ground('Time 12:30', [{ ...L(1, 't:12:30'), ambiguous: true }]);
    expect(unsure.writes.score).toBeNull();
    expect(ground('Time 12:30', [L(1, 't:12:30')]).writes.score).toMatchObject({ timeSeconds: 750 });
  });

  it('a line the model read twice', () => {
    const { positions } = locatePositions('Bench press 185x5', [L(1, 'n:Bench press', 'w:185', 'r:5'), L(1, 'n:Bench press', 'r:185', 's:5')]);
    const result = groundNote({ note: 'Bench press 185x5', positions, library: LIBRARY, history: BENCH });
    expect(result.lines[0].flags).toEqual([{ reason: 'ambiguous', detail: 'the line was read twice' }]);
    expect(result.writes.sets).toEqual([]);
  });

  it('a set that would be a record', () => {
    expect(reasons(ground('Bench press 205x5', [L(1, 'n:Bench press', 'w:205', 'r:5')], { history: BENCH }), 1)).toEqual(['record']);
    expect(reasons(ground('Bench press 200x5', [L(1, 'n:Bench press', 'w:200', 'r:5')], { history: BENCH }), 1)).toEqual([]);
    expect(reasons(ground('Push ups 26', [L(1, 'n:Push ups', 'r:26')], { history: PUSHUPS }), 1)).toEqual(['record']);
    expect(reasons(ground('Deadhang 3:01', [L(1, 'n:Deadhang', 'd:3:01')], { history: HANG }), 1)).toEqual(['record']);
    expect(reasons(ground('Deadhang 2:59', [L(1, 'n:Deadhang', 'd:2:59')], { history: HANG }), 1)).toEqual([]);
    // One record among a line's sets holds the whole line.
    const ladder = ground('Bench press 185/195/205 x 5', [L(1, 'n:Bench press', 'w:185', 'w:195', 'w:205', 'r:5')], { history: BENCH });
    expect(reasons(ladder, 1)).toEqual(['record']);
    expect(ladder.writes.sets).toEqual([]);
  });

  it('an exercise with no history', () => {
    const line = L(1, 'n:Ring dips', 'r:10', 's:3');
    expect(reasons(ground('Ring dips 10 for 3', [line]), 1)).toEqual(['no-history']);
    const skipped = [past('ring-dips', '2026-12-01', { reps: '0' }, { is_autofilled: true }), past('ring-dips', '2026-12-01', { reps: '30' }, { is_warmup: true })];
    expect(reasons(ground('Ring dips 10 for 3', [line], { history: skipped }), 1)).toEqual(['no-history']);
    expect(reasons(ground('Ring dips 10 for 3', [line], { history: [past('ring-dips', '2026-12-01', { reps: '12' })] }), 1)).toEqual([]);
  });

  it('finds history logged under an alias, with no definition id', () => {
    const byName = [{ ...past('x', '2026-12-01', { reps: '12' }), definition_id: null, exercise_name: 'ring dip' }];
    expect(reasons(ground('Ring dips 10 for 3', [L(1, 'n:Ring dips', 'r:10', 's:3')], { history: byName }), 1)).toEqual([]);
  });

  it('a reading unlike the last session (open question 11)', () => {
    // "15 x 5" read as 15 reps for 5 sets, on an exercise last logged with a weight.
    const noWeight = ground('Single leg RDL 15 x 5', [L(1, 'n:Single leg RDL', 'r:15', 's:5')], { history: RDL });
    expect(noWeight.lines[0].flags).toEqual([{ reason: 'no-history', detail: 'first set by reps' }, { reason: 'unlike-last-session', detail: 'no weight' }]);
    expect(reasons(ground('Single leg RDL 15 x 5', [L(1, 'n:Single leg RDL', 'w:15', 'r:5')], { history: RDL }), 1)).toEqual([]);
    // Weight and reps the wrong way round.
    const swapped = ground('Bench press 5 x 185', [L(1, 'n:Bench press', 'w:5', 'r:185')], { history: BENCH });
    expect(swapped.lines[0].flags).toEqual([{ reason: 'unlike-last-session', detail: 'weight and reps read closer swapped' }]);
    // The same in kilograms: both readings are compared in the athlete's unit.
    const kg = { unit: 'kg' as const, bodyWeightLb: null };
    const kgHistory = [past('bench', '2026-10-01', { weight: '60 kg', reps: '5' }), past('bench', '2026-12-01', { weight: '10 kg', reps: '20' })];
    expect(reasons(ground('Bench press 20 x 10', [L(1, 'n:Bench press', 'w:20', 'r:10')], { history: kgHistory, weightContext: kg }), 1)).toEqual(['unlike-last-session']);
    expect(reasons(ground('Bench press 10 x 20', [L(1, 'n:Bench press', 'w:10', 'r:20')], { history: kgHistory, weightContext: kg }), 1)).toEqual([]);
    // A last-session row with no reps does not switch the rule off.
    const partial = [...BENCH, past('bench', '2026-12-01', { weight: '200 lb' })];
    expect(reasons(ground('Bench press 5 x 200', [L(1, 'n:Bench press', 'w:5', 'r:200')], { history: partial }), 1)).toEqual(['unlike-last-session']);
    // Only the latest session is compared: an older bodyweight day does not excuse a missing weight.
    const mixed = [...RDL, past('sl-rdl', '2026-11-01', { reps: '12' })];
    expect(reasons(ground('Single leg RDL 15 x 5', [L(1, 'n:Single leg RDL', 'r:15', 's:5')], { history: mixed }), 1)).toEqual(['record', 'unlike-last-session']);
  });

  it('sets on a line with no exercise on or above it', () => {
    const result = ground('3 x 10 at 50', [L(1, 's:3', 'r:10', 'w:50')]);
    expect(result.lines[0].kind).toBe('session');
    expect(reasons(result, 1)).toEqual(['exercise']);
  });

  it('a nameless line whose words before the numbers may be a missed name', () => {
    const note = 'Push ups 20 for 3\nStar jumps x5 for 3';
    const missed = ground(note, [L(1, 'n:Push ups', 'r:20', 's:3'), L(2, 'r:5', 's:3')], { history: PUSHUPS });
    expect(reasons(missed, 2)).toEqual(['rejected', 'orphan-number']);
    expect(missed.writes.sets.map(s => s.line)).toEqual([0, 0, 0]);
    // Calling the missed name a comment does not hide it.
    const hidden = ground('Bench press 185x5\nPush ups 185x5', [L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 'c:Push ups', 'w:185', 'r:5')], { history: BENCH });
    expect(reasons(hidden, 2)).toContain('rejected');
    expect(hidden.writes.sets).toHaveLength(1);
    // Numbers first, words after: a set line under the exercise above.
    const under = ground('Push ups\n20 for 3 easy', [L(1, 'n:Push ups'), L(2, 'r:20', 's:3')], { history: PUSHUPS });
    expect(under.lines[1].flags).toEqual([]);
    expect(under.writes.sets).toHaveLength(3);
  });

  it('holds only the flagged line (R13)', () => {
    const note = 'Bench press 185x5\nBench press 205x5';
    const result = ground(note, [L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 'n:Bench press', 'w:205', 'r:5')], { history: BENCH });
    expect(result.lines.map(l => l.flags.map(f => f.reason))).toEqual([[], ['record']]);
    expect(result.writes.sets.map(s => s.actualWeight)).toEqual(['185 lb']);
    expect(result.lines[1].sets.map(show)).toEqual(['205@5']);
  });
});

describe('R21: an exercise the plan did not name', () => {
  it('becomes its own exercise with no marker', () => {
    const note = 'Bench Press\n185x5\n\nRing dips 10 for 2';
    const result = ground(note, [L(1, 'n:Bench Press'), L(2, 'w:185', 'r:5'), L(4, 'n:Ring dips', 'r:10', 's:2')], {
      history: [...BENCH, past('ring-dips', '2026-12-01', { reps: '12' })],
    });
    expect(result.exercises.map(e => [e.definitionId, e.lines])).toEqual([['bench', [0, 1]], ['ring-dips', [3]]]);
    expect(result.writes.sets.map(s => s.exerciseName)).toEqual(['Bench Press', 'Ring Dips', 'Ring Dips']);
    expect(result.supersets).toEqual([]);
  });
});

describe('R31: supersets from blank lines', () => {
  it('groups exercises on consecutive lines set off by blank lines', () => {
    const note = 'Push ups 20\nRing dips 10\n\nBench press 185x5';
    const result = ground(note, [L(1, 'n:Push ups', 'r:20'), L(2, 'n:Ring dips', 'r:10'), L(4, 'n:Bench press', 'w:185', 'r:5')]);
    expect(result.supersets).toEqual([{ lines: [0, 1], exerciseKeys: ['def:pushups', 'def:ring-dips'] }]);
  });

  it('finds none in a note with no blank lines', () => {
    const note = 'Push ups 20\nRing dips 10\nBench press 185x5';
    const result = ground(note, [L(1, 'n:Push ups', 'r:20'), L(2, 'n:Ring dips', 'r:10'), L(3, 'n:Bench press', 'w:185', 'r:5')]);
    expect(result.supersets).toEqual([]);
  });

  it('does not call one exercise over several lines a superset', () => {
    const note = 'Bench press 185x5\nBench press 195x3\n\nPush ups 20';
    const result = ground(note, [L(1, 'n:Bench press', 'w:185', 'r:5'), L(2, 'n:Bench press', 'w:195', 'r:3'), L(4, 'n:Push ups', 'r:20')]);
    expect(result.supersets).toEqual([]);
  });
});

describe('R36: how many sets?', () => {
  const marked = (result: GroundedNote) => result.lines.filter(l => l.howManySets).map(l => l.index + 1);
  const history = [...BENCH, ...PUSHUPS, ...RDL, ...HANG];

  it('marks one set of reps with no count when another exercise states one', () => {
    const note = 'Push ups 20 for 3\nSingle leg RDL 15 x 5';
    const result = ground(note, [L(1, 'n:Push ups', 'r:20', 's:3'), L(2, 'n:Single leg RDL', 'w:15', 'r:5')], { history });
    expect(marked(result)).toEqual([2]);
    // A question, not a hold: the typed set is written.
    expect(result.lines[1].flags).toEqual([]);
    expect(result.writes.sets.filter(s => s.definitionId === 'sl-rdl')).toHaveLength(1);
  });

  it('marks none in a note that states no set count anywhere', () => {
    const note = 'Push ups 20\nSingle leg RDL 15 x 5';
    expect(marked(ground(note, [L(1, 'n:Push ups', 'r:20'), L(2, 'n:Single leg RDL', 'w:15', 'r:5')], { history }))).toEqual([]);
  });

  it('does not count the exercise’s own set count as another’s', () => {
    expect(marked(ground('Push ups 20 for 3', [L(1, 'n:Push ups', 'r:20', 's:3')], { history }))).toEqual([]);
  });

  it('is not asked of several sets, two lines, a duration or a score', () => {
    const note = [
      'Push ups 20 for 3',
      'Bench press 185x5, 5, 5',
      'Single leg RDL 15/20 x 5',
      'Deadhang 2:30',
      'Ring dips 10',
      'Ring dips 8',
      'Finished in 31:10',
    ].join('\n');
    const result = ground(note, [
      L(1, 'n:Push ups', 'r:20', 's:3'),
      L(2, 'n:Bench press', 'w:185', 'r:5', 'r:5', 'r:5'),
      L(3, 'n:Single leg RDL', 'w:15', 'w:20', 'r:5'),
      L(4, 'n:Deadhang', 'd:2:30'),
      L(5, 'n:Ring dips', 'r:10'),
      L(6, 'n:Ring dips', 'r:8'),
      L(7, 't:31:10'),
    ], { history });
    expect(marked(result)).toEqual([]);
  });

  it('counts a set count the note states on a line that was not read', () => {
    const rejected = ground('Bench press 185x5, 5 for 3\n\nPush ups 20', [L(1, 'n:Bench press', 'w:185', 'r:5', 'r:5', 's:3'), L(3, 'n:Push ups', 'r:20')], { history });
    expect(reasons(rejected, 1)).toContain('rejected');
    expect(marked(rejected)).toEqual([3]);
    expect(marked(ground('20 for 3\n\nPush ups 20', [L(1, 'r:20', 's:3'), L(3, 'n:Push ups', 'r:20')], { history }))).toEqual([3]);
  });

  it('is ended by a convention the line was read with', () => {
    const note = 'Push ups 20 for 3\nSingle leg RDL 15 x 5';
    const lines = [L(1, 'n:Push ups', 'r:20', 's:3'), { ...L(2, 'n:Single leg RDL', 'w:15', 'r:5'), conventionId: 'one-set' }];
    expect(marked(ground(note, lines, { history, conventionIds: ['one-set'] }))).toEqual([]);
    expect(marked(ground(note, lines, { history }))).toEqual([2]);
  });
});

describe('R3: line identity', () => {
  const read = (note: string) => {
    const model = note.split('\n').map((text, i) => {
      const m = /^([A-Za-z ]+?)(?: (\d+)x(\d+))?$/.exec(text);
      if (!m) return null;
      return m[2] ? L(i + 1, `n:${m[1]}`, `w:${m[2]}`, `r:${m[3]}`) : L(i + 1, `n:${m[1]}`);
    }).filter(l => l !== null);
    return ground(note, model, { history: BENCH }).lines.map(l => l.identity);
  };

  it('leaves the other lines unchanged when one is edited', () => {
    const before = read('Bench press 185x5\nPush ups 20x1\nRing dips 10x1');
    const after = read('Bench press 185x5\nPush ups 25x1\nRing dips 10x1');
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
    expect(after[1]).not.toBe(before[1]);
  });

  it('survives a line moving, and a line added above it', () => {
    const before = read('Bench press 185x5\nRing dips 10x1');
    const after = read('Push ups 20x1\nRing dips 10x1\nBench press 185x5');
    expect(after[2]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });

  it('changes for every line under a header that was renamed', () => {
    const lines = (header: string) => {
      const note = `${header}\n185x5\n195x3`;
      return ground(note, [L(1, `n:${header}`), L(2, 'w:185', 'r:5'), L(3, 'w:195', 'r:3')], { history: BENCH }).lines;
    };
    const before = lines('Bench press');
    const after = lines('Overhead press');
    expect(after.map(l => l.exerciseKey)).toEqual(['def:ohp', 'def:ohp', 'def:ohp']);
    for (const i of [0, 1, 2]) expect(after[i].identity).not.toBe(before[i].identity);
    // The same exercise under another of its names keeps them.
    const respelled = lines('bench presses');
    for (const i of [1, 2]) expect(respelled[i].identity).toBe(before[i].identity);
  });

  it('tells two identical lines of one exercise apart', () => {
    const ids = read('Bench press 185x5\nBench press 185x5\nPush ups 20x1');
    expect(ids[0]).not.toBe(ids[1]);
    expect(new Set(ids).size).toBe(3);
    // Deleting the second leaves the first as it was.
    expect(read('Bench press 185x5\nPush ups 20x1')[0]).toBe(ids[0]);
  });
});

describe('R16: a line the athlete confirmed', () => {
  const note = 'Bench press 225x5\nZercher thing 5x5\nPush ups 20 30';
  const lines = [L(1, 'n:Bench press', 'w:225', 'r:5'), L(2, 'n:Zercher thing', 'r:5', 's:5'), L(3, 'n:Push ups', 'r:20')];
  const rest = { history: [...BENCH, ...PUSHUPS] };

  it('lifts the flags and writes the sets', () => {
    const held = ground(note, lines, rest);
    expect(reasons(held, 1)).toEqual(['record']);
    expect(held.writes.sets).toEqual([]);
    const result = ground(note, lines, { ...rest, confirmed: [held.lines[0].identity] });
    expect(result.lines[0].flags).toEqual([]);
    expect(result.lines[0].lifted?.map(f => f.reason)).toEqual(['record']);
    expect(result.writes.sets).toMatchObject([{ definitionId: 'bench', actualWeight: '225 lb', actualReps: '5' }]);
  });

  it('cannot confirm a line with no library entry or no reading', () => {
    const held = ground(note, lines, rest);
    const result = ground(note, lines, { ...rest, confirmed: held.lines.map(l => l.identity) });
    expect(reasons(result, 2)).toEqual(['exercise']);
    // Line 3 has a number assigned to nothing; confirming it accepts the reading without it.
    expect(result.lines[2].lifted?.map(f => f.reason)).toEqual(['orphan-number']);
    const rejected = ground('Bench press 185x5', [L(1, 'n:Bench press', 'w:185', 'r:9')], rest);
    const again = ground('Bench press 185x5', [L(1, 'n:Bench press', 'w:185', 'r:9')], { ...rest, confirmed: [rejected.lines[0].identity] });
    expect(reasons(again, 1)).toContain('rejected');
    expect(again.writes.sets).toEqual([]);
  });

  it('does not carry to a line whose text changed', () => {
    const held = ground(note, lines, rest);
    const edited = note.replace('225x5', '230x5');
    const result = ground(edited, [L(1, 'n:Bench press', 'w:230', 'r:5'), ...lines.slice(1)], { ...rest, confirmed: [held.lines[0].identity] });
    expect(reasons(result, 1)).toEqual(['record']);
  });
});

describe('R36: the answer to "How many sets?"', () => {
  const note = 'Bench press 185x5 for 3\n\nPush ups 20';
  const lines = [L(1, 'n:Bench press', 'w:185', 'r:5', 's:3'), L(2), L(3, 'n:Push ups', 'r:20')];
  const rest = { history: [...BENCH, ...PUSHUPS] };

  it('writes the typed set as many times as the athlete says', () => {
    const asked = ground(note, lines, rest);
    expect(asked.lines[2].howManySets).toBe(true);
    expect(asked.writes.sets.filter(s => s.definitionId === 'pushups')).toHaveLength(1);
    const result = ground(note, lines, { ...rest, setCounts: { [asked.lines[2].identity]: 3 } });
    expect(result.lines[2].howManySets).toBe(false);
    expect(result.lines[2].answeredSets).toBe(3);
    expect(result.writes.sets.filter(s => s.definitionId === 'pushups').map(s => [s.setNumber, s.actualReps])).toEqual([[1, '20'], [2, '20'], [3, '20']]);
  });

  it('ignores an answer that is not 1 to 100, or for a line that was not asked', () => {
    const asked = ground(note, lines, rest);
    for (const n of [0, 101, 2.5]) {
      expect(ground(note, lines, { ...rest, setCounts: { [asked.lines[2].identity]: n } }).lines[2].howManySets).toBe(true);
    }
    expect(ground(note, lines, { ...rest, setCounts: { [asked.lines[0].identity]: 5 } }).lines[0].sets).toHaveLength(3);
  });
});
