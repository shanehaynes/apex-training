import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GroundedNote } from '../types';
import { L, ground, past, show } from './helpers';

// Shane's two real notes (docs/specs/note-logging/corpus), read from the files
// so the test and the corpus cannot drift, with positions written by hand as a
// careful model would give them, grounded to the readings he labelled.

function corpusNote(file: string): string {
  const text = readFileSync(fileURLToPath(new URL(`../../../../docs/specs/note-logging/corpus/${file}`, import.meta.url)), 'utf8');
  const match = /## The note\n\n```\n([\s\S]*?)\n```/.exec(text);
  if (!match) throw new Error(`no note in ${file}`);
  return match[1];
}

// Enough history that a resolved exercise is held only by what the note says.
const HISTORY = [
  past('pushups', '2026-12-01', { reps: '25' }),
  past('pullups', '2026-12-01', { reps: '8' }),
  past('sl-rdl', '2026-09-11', { weight: '20 lb', reps: '10' }),
  past('landmine', '2026-12-01', { weight: '60 lb', reps: '5' }),
  past('wrist-twist', '2026-12-01', { weight: '20 lb', reps: '5' }),
];

const line = (result: GroundedNote, n: number) => result.lines.filter(l => l.kind !== 'blank')[n - 1];
const flags = (result: GroundedNote, n: number) => line(result, n).flags.map(f => f.reason);

describe('corpus/note-01.md', () => {
  const note = corpusNote('note-01.md');
  const model = [
    L(1, 'n:Offset ring', 'r:4', 'c:lower is others upper', 's:3'),
    L(2, 'n:Star jumps', 'r:5', 's:3'),
    L(4, 'n:Push ups', 'r:20', 's:3'),
    L(5, 'n:Zercher Bulgarian', 'w:65', 'r:5', 's:3'),
    L(7, 'n:Cable horizontal pull', 'w:100', 'w:120', 'w:120', 'r:5', 's:3'),
    L(8, 'n:Single Leg RDL', 'w:15', 'r:10', 's:3'),
    L(10, 'n:SL Calf Raise Pinch', 'w:10', 'r:10', 's:3'),
    L(11, 'n:Landline press w Reach', 'w:55', 'r:5', 's:3'),
    L(13, 'n:Pull ups', 'r:5', 's:2', 'c:till I felt I couldn’t get another set of 5'),
    L(15, 'n:Tabatha hangs', 'd:3 min', 'c:full weight', 'd:5 minutes', 'c:70%'),
  ];
  const result = ground(note, model, { history: HISTORY });

  it('reads every line as the expected-reading table says', () => {
    expect(result.lines.filter(l => l.kind !== 'blank').map(l => l.sets.map(show).join(' '))).toEqual([
      '4 4 4',
      '5 5 5',
      '20 20 20',
      '65@5 65@5 65@5',
      '100@5 120@5 120@5',
      '15@10 15@10 15@10',
      '10@10 10@10 10@10', // line 7, held: the bracketed 3 has no role without a convention
      '55@5 55@5 55@5',
      '5 5',
      '[3 min] [5 minutes]',
    ]);
    expect(line(result, 1).notes.map(n => n.text)).toEqual(['lower is others upper']);
    expect(line(result, 9).notes.map(n => n.text)).toEqual(['till I felt I couldn’t get another set of 5']);
    expect(line(result, 10).notes.map(n => n.text)).toEqual(['full weight', '70%']);
  });

  it('resolves the names its table says, and flags the other six', () => {
    expect(result.lines.filter(l => l.kind !== 'blank').map(l => l.match)).toMatchObject([
      { status: 'none' },
      { status: 'none' },
      { status: 'resolved', definitionId: 'pushups', step: 1 },
      { status: 'none' },
      { status: 'none' },
      { status: 'resolved', definitionId: 'sl-rdl', step: 1 },
      { status: 'none', variantOf: ['calf-a', 'calf-b'] },
      { status: 'resolved', definitionId: 'landmine', step: 2 },
      { status: 'resolved', definitionId: 'pullups', step: 1 },
      { status: 'none' },
    ]);
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => flags(result, n))).toEqual([
      ['exercise'], ['exercise'], [], ['exercise'], ['exercise'], [], ['orphan-number', 'exercise'], [], [], ['exercise'],
    ]);
    expect(line(result, 4).flags[0].suggestions).toEqual(['bulgarian']);
    expect(line(result, 5).flags[0].suggestions).toContain('cable-row');
  });

  it('writes the unflagged sets and nothing else', () => {
    expect(result.writes.sets.map(s => [s.exerciseName, s.setNumber, s.actualWeight, s.actualReps])).toEqual([
      ['Push-Ups', 1, null, '20'], ['Push-Ups', 2, null, '20'], ['Push-Ups', 3, null, '20'],
      ['Single-Leg RDL', 1, '15 lb', '10'], ['Single-Leg RDL', 2, '15 lb', '10'], ['Single-Leg RDL', 3, '15 lb', '10'],
      ['Landmine Press + Reach', 1, '55 lb', '5'], ['Landmine Press + Reach', 2, '55 lb', '5'], ['Landmine Press + Reach', 3, '55 lb', '5'],
      ['Pull-Ups', 1, null, '5'], ['Pull-Ups', 2, null, '5'],
    ]);
    expect(result.writes.exerciseNotes).toEqual([{ definitionId: 'pullups', note: 'till I felt I couldn’t get another set of 5' }]);
    expect(result.score).toBeNull();
    expect(result.issues).toEqual([]);
  });

  it('finds four supersets of two and two single exercises (R31)', () => {
    expect(result.supersets.map(s => s.lines)).toEqual([[0, 1], [3, 4], [6, 7], [9, 10]]);
    expect(result.exercises).toHaveLength(10);
    expect(result.headings).toEqual([]);
  });

  it('reads line 7 as nine sets of 10 at 10 under his convention (R34)', () => {
    const withConvention = model.map(l => (l.line === 10 ? { ...L(10, 'n:SL Calf Raise Pinch', 'w:10', 'r:10', 's:3', 's:3'), conventionId: 'brackets' } : l));
    const read = ground(note, withConvention, { history: HISTORY, conventionIds: ['brackets'] });
    expect(line(read, 7).sets.map(show)).toEqual(Array(9).fill('10@10'));
    expect(flags(read, 7)).toEqual(['exercise']);
    expect(line(read, 7).conventionId).toBe('brackets');
  });

  it('asks "How many sets?" of no line: every exercise states a count or is a hold (R36)', () => {
    expect(result.lines.filter(l => l.howManySets)).toEqual([]);
  });

  it('accounts for every character (R8)', () => {
    expect(result.partition.map(s => note.slice(s.span.start, s.span.end)).join('')).toBe(note);
    expect(result.partition.filter(s => s.kind === 'orphan').map(s => note.slice(s.span.start, s.span.end))).toEqual(['3']);
  });
});

describe('corpus/note-02.md', () => {
  const note = corpusNote('note-02.md');
  const model = [
    L(1, 'n:Pushups', 'r:20', 's:3'),
    { ...L(2, 'n:Single leg calf raise', 'r:15', 's:3', 's:3'), conventionId: 'brackets' },
    L(4, 'n:Pullups', 'r:6', 's:2'),
    L(6, 'n:Sing Arm Seated Cable Pulldown', 'w:100', 'w:130', 'w:130', 'r:5'),
    L(7, 'n:Goblet held Bulgarian split squat', 'w:50', 'r:5', 's:3'),
    L(9, 'n:Horizontal single arm cable row', 'w:100', 'r:5', 's:2'),
    L(10, 'n:Seated incline single arm dumbbell press with reach', 'w:35', 'r:5', 's:3'),
    L(12, 'n:Tabatha hang', 'd:2:30', 'c:full body weight', 'd:5:30', 'c:70%'),
    L(14, 'n:Singe leg RDL', 'w:15', 'r:5'),
    L(15, 'n:Wrist twist', 'w:15', 'r:5'),
    L(16, 'n:Wrist extensor', 'w:15', 'r:5'),
    L(17, 'n:Arm reaches with cable', 'w:20', 'r:5'),
  ];
  const result = ground(note, model, { history: HISTORY, conventionIds: ['brackets'] });

  it('reads every line as Shane labelled it', () => {
    expect(result.lines.filter(l => l.kind !== 'blank').map(l => l.sets.map(show).join(' '))).toEqual([
      '20 20 20',
      Array(9).fill('15').join(' '),
      '6 6',
      '100@5 130@5 130@5',
      '50@5 50@5 50@5',
      '100@5 100@5',
      '35@5 35@5 35@5',
      '[2:30] [5:30]',
      '15@5',
      '15@5',
      '15@5',
      '20@5',
    ]);
    expect(line(result, 3).notes.map(n => n.text)).toEqual(['extra controlled on descent']);
    expect(line(result, 8).notes.map(n => n.text)).toEqual(['full body weight', '70%']);
  });

  it('resolves four names and flags eight, as its table says', () => {
    expect(result.lines.filter(l => l.kind !== 'blank').map(l => l.match)).toMatchObject([
      { status: 'resolved', definitionId: 'pushups', step: 1 },
      { status: 'several', step: 1, candidates: ['calf-a', 'calf-b'] },
      { status: 'resolved', definitionId: 'pullups', step: 1 },
      { status: 'none' },
      { status: 'none', variantOf: ['bulgarian'] },
      { status: 'none' },
      { status: 'none' },
      { status: 'none' },
      { status: 'resolved', definitionId: 'sl-rdl', step: 2 },
      { status: 'resolved', definitionId: 'wrist-twist', step: 1 },
      { status: 'none' },
      { status: 'none' },
    ]);
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => flags(result, n))).toEqual([
      [], ['exercise'], [], ['exercise'], ['exercise'], ['exercise'], ['exercise'], ['exercise'], [], [], ['exercise'], ['exercise'],
    ]);
    expect(line(result, 5).flags[0]).toMatchObject({ newExerciseFirst: true, suggestions: ['bulgarian'] });
  });

  it('marks "How many sets?" on lines 9 to 12 and no other (R36)', () => {
    expect(result.lines.filter(l => l.kind !== 'blank').map(l => l.howManySets)).toEqual([
      false, false, false, false, false, false, false, false, true, true, true, true,
    ]);
    // The typed set is written where the exercise resolved.
    expect(result.writes.sets.filter(s => s.definitionId === 'sl-rdl').map(s => [s.actualWeight, s.actualReps])).toEqual([['15 lb', '5']]);
    expect(result.writes.sets.filter(s => s.definitionId === 'wrist-twist')).toHaveLength(1);
  });

  it('finds three supersets of two, one of four and two singles (R31)', () => {
    expect(result.supersets.map(s => s.lines)).toEqual([[0, 1], [5, 6], [8, 9], [13, 14, 15, 16]]);
    expect(result.exercises).toHaveLength(12);
  });

  it('accounts for every character, with no number left over (R8)', () => {
    expect(result.partition.map(s => note.slice(s.span.start, s.span.end)).join('')).toBe(note);
    expect(result.partition.filter(s => s.kind === 'orphan')).toEqual([]);
    expect(result.issues).toEqual([]);
  });
});
