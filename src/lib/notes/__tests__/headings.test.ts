import { describe, expect, it } from 'vitest';
import { groundNote } from '../ground';
import type { GroundedNote } from '../types';
import { L, LIBRARY, entry, ground } from './helpers';

// R37 and the unit half of R40: headings, from the note's text, the library
// and the athlete's routine names. No positions are given unless a case says so.

const read = (note: string, routineNames: string[] = [], library = LIBRARY): GroundedNote =>
  groundNote({ note, positions: [], library, routineNames });
const headingLines = (result: GroundedNote) => result.headings.map(h => h.line + 1);

describe('R37: an inferred heading', () => {
  it('is an unknown, digitless line over two lines that open a group', () => {
    const result = read('Hip Warmup\nLeg swings\nHip circles\n\nBench press 185x5');
    expect(result.headings).toEqual([{ line: 0, text: 'Hip Warmup', kind: 'inferred', body: ['Leg swings', 'Hip circles'] }]);
    expect(result.lines[0]).toMatchObject({ kind: 'heading', flags: [], sets: [] });
    expect(result.lines[0].exerciseKey).toBeUndefined();
    expect(result.exercises).toEqual([]);
  });

  it('is not flagged and logs nothing, whatever the model said of it', () => {
    const note = 'Hip Warmup\nPush ups 20\nRing dips 10';
    const result = ground(note, [
      { ...L(1, 'n:Hip Warmup'), ambiguous: true },
      L(2, 'n:Push ups', 'r:20'),
      L(3, 'n:Ring dips', 'r:10'),
    ]);
    expect(result.lines[0]).toMatchObject({ kind: 'heading', flags: [], sets: [] });
    expect(result.exercises.map(e => e.definitionId)).toEqual(['pushups', 'ring-dips']);
    expect(result.partition[0]).toEqual({ kind: 'heading', span: { start: 0, end: 10 } });
  });

  it('is defeated by a digit on the line', () => {
    expect(headingLines(read('Warmup 2\nLeg swings\nHip circles'))).toEqual([]);
  });

  it('is defeated by a library match at any step', () => {
    expect(headingLines(read('Push ups\nLeg swings\nHip circles'))).toEqual([]); // step 1
    expect(headingLines(read('Landline press reach\nLeg swings\nHip circles'))).toEqual([]); // step 2
    expect(headingLines(read('Single overhead press\nLeg swings\nHip circles'))).toEqual([]); // step 3
  });

  it('is defeated by a match on two entries, which is flagged instead', () => {
    const note = 'Single leg calf raise\nLeg swings\nHip circles';
    expect(headingLines(read(note))).toEqual([]);
    const result = ground(note, [L(1, 'n:Single leg calf raise')]);
    expect(result.lines[0].flags.map(f => f.reason)).toEqual(['exercise']);
  });

  it('is defeated by one line under it', () => {
    expect(headingLines(read('Hip Warmup\nLeg swings\n\nBench press'))).toEqual([]);
  });

  it('is defeated by a number-only line under it', () => {
    expect(headingLines(read('Hip Warmup\nLeg swings\n3x10\nHip circles'))).toEqual([]);
  });

  it('is defeated when it is not first in its group', () => {
    expect(headingLines(read('Bench press 185x5\nHip Warmup\nLeg swings\nHip circles'))).toEqual([]);
  });

  it('makes the lines under it a superset when blank lines set them off', () => {
    const note = 'Hip Warmup\nPush ups 20\nRing dips 10\n\nBench press 185x5';
    const result = ground(note, [L(2, 'n:Push ups', 'r:20'), L(3, 'n:Ring dips', 'r:10'), L(5, 'n:Bench press', 'w:185', 'r:5')]);
    expect(result.supersets).toEqual([{ lines: [1, 2], exerciseKeys: ['def:pushups', 'def:ring-dips'] }]);
  });
});

describe('R37, R40: a routine’s name', () => {
  const routines = ['Hip Warmup'];

  it('is a heading with nothing under it (R40: a lone name)', () => {
    const result = read('Bench press 185x5\n\nhip warm-up\n\nPush ups 20', routines);
    expect(result.headings).toEqual([{ line: 2, text: 'hip warm-up', kind: 'routine', routineName: 'Hip Warmup', body: [] }]);
    expect(result.lines[2]).toMatchObject({ kind: 'heading', flags: [], sets: [] });
    expect(result.writes.sets).toEqual([]);
  });

  it('is a heading with one line, and with many', () => {
    expect(read('Hip Warmup\nLeg swings', routines).headings[0]).toMatchObject({ kind: 'routine', body: ['Leg swings'] });
    expect(read('Hip Warmup:\nLeg swings\nHip circles\nCouch stretch', routines).headings[0]).toMatchObject({ kind: 'routine', body: ['Leg swings', 'Hip circles', 'Couch stretch'] });
  });

  it('is a heading with a comment or a number-only line among them', () => {
    expect(headingLines(read('Hip Warmup\n(short today)\n3x10\nLeg swings', routines))).toEqual([1]);
  });

  it('is a heading when the library holds a longer name, or the same name', () => {
    const withFlow = [...LIBRARY, entry('flow', 'Hip Warmup Flow')];
    expect(read('Hip Warmup\nLeg swings', routines, withFlow).headings[0]).toMatchObject({ kind: 'routine' });
    const withSame = [...LIBRARY, entry('same', 'Hip Warmup')];
    expect(read('Hip Warmup\nLeg swings', routines, withSame).headings[0]).toMatchObject({ kind: 'routine' });
  });

  it('is never flagged, even with a number in its name', () => {
    const result = ground('EMOM 10\nPush ups 5', [L(1, 'n:EMOM', 'r:10'), L(2, 'n:Push ups', 'r:5')], { routineNames: ['EMOM 10'] });
    expect(result.lines[0]).toMatchObject({ kind: 'heading', flags: [], sets: [] });
    expect(result.partition[0]).toEqual({ kind: 'heading', span: { start: 0, end: 7 } });
  });

  it('is not a heading in the middle of a group', () => {
    expect(headingLines(read('Push ups 20\nHip Warmup\nLeg swings', routines))).toEqual([]);
  });

  it('is found by step 1 only: a misspelling is not the routine', () => {
    expect(read('Hip Warmupp\nLeg swings', routines).headings).toEqual([]);
  });
});
