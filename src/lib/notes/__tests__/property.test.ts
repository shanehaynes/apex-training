import { describe, expect, it } from 'vitest';
import { withExplicitUnit, DEFAULT_WEIGHT_CONTEXT } from '../../tracking/weight';
import { groundNote } from '../ground';
import { locatePositions } from '../locate';
import type { GroundedNote, LinePositions, PartRole, Quote } from '../types';
import { LIBRARY, past } from './helpers';

// R5 and R8 as properties: for any note and any positions, every number in the
// output is the note's own text at the position it claims, nothing from a held
// line is written, and every character of the note is accounted for once.
// A seeded generator, so a failure names the seed that reproduces it.

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FRAGMENTS = [
  'Push ups', 'Bench press', 'Ring dips', 'Star jumps', 'Hip Warmup', 'Single leg RDL', 'Deadhang', 'felt heavy', 'é’s',
  '185', '5', '20', '3', '0', '65s', '2:30', '3 min', '70%', '100/120/120', '62,5kg', '1e3', '007', '999999', '12.5 lb',
  ' x ', 'x', ' for ', ', ', ': ', ' (', ') ', ' ', '  ', '\t', '\n', '\n', '\n\n', '\r\n', '🏋️', '-', '@',
];
const ROLES: PartRole[] = ['weight', 'reps', 'duration', 'sets', 'score_time', 'score_rounds', 'score_reps', 'comment'];

function randomNote(next: () => number): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  return Array.from({ length: Math.floor(next() * 40) }, () => pick(FRAGMENTS)).join('');
}

function randomPositions(note: string, next: () => number): LinePositions[] {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const int = (max: number) => Math.floor(next() * (max + 1));
  const lineCount = note.split('\n').length;
  const tokens = [...note.matchAll(/\d+(?::\d+)?|\p{L}[\p{L} ]*/gu)].map(m => ({ start: m.index, end: m.index + m[0].length }));
  const span = () => {
    // Mostly real tokens; sometimes anything at all, in or out of bounds.
    if (tokens.length && next() < 0.8) return { ...pick(tokens) };
    const start = int(note.length + 4) - 2;
    return { start, end: start + int(8) - 1 };
  };
  // Half the time, a reading a model might give: the words that open a line
  // as its name, and its numbers in roles that make sets.
  if (next() < 0.5) {
    let offset = 0;
    return note.split('\n').map((text, line) => {
      const at = offset;
      offset += text.length + 1;
      const positions: LinePositions = { line, parts: [] };
      const name = /^\s*(\p{L}[\p{L} ]*\p{L})/u.exec(text);
      if (name && next() < 0.9) positions.name = { start: at + name[0].length - name[1].length, end: at + name[0].length };
      for (const m of text.slice(name?.[0].length ?? 0).matchAll(/\d+(?::\d+)?/g)) {
        const start = at + (name?.[0].length ?? 0) + m.index;
        positions.parts.push({ role: pick(['weight', 'reps', 'reps', 'sets', 'duration'] as const), span: { start, end: start + m[0].length } });
      }
      return positions;
    });
  }
  return Array.from({ length: int(lineCount + 2) }, () => {
    const positions: LinePositions = {
      line: next() < 0.9 ? int(lineCount - 1) : int(lineCount + 3) - 2,
      parts: Array.from({ length: int(5) }, () => ({ role: pick(ROLES), span: span() })),
    };
    if (next() < 0.6) positions.name = span();
    if (next() < 0.1) positions.ambiguous = true;
    if (next() < 0.2) positions.conventionId = pick(['c1', 'nope']);
    if (next() < 0.1) positions.proposedDefinitionId = pick(['bench', 'nope']);
    return positions;
  });
}

const HISTORY = [
  past('pushups', '2026-12-01', { reps: '500' }),
  past('bench', '2026-12-01', { weight: '900 lb', reps: '5' }),
  past('ring-dips', '2026-12-01', { weight: '900 lb', reps: '500', duration: '10:00:00' }),
  past('sl-rdl', '2026-12-01', { weight: '900 lb', reps: '500' }),
  past('deadhang', '2026-12-01', { duration: '10:00:00' }),
];

function quotes(result: GroundedNote): Quote[] {
  const out: Quote[] = [];
  const set = (s: { weight?: Quote; reps?: Quote; duration?: Quote }) => {
    for (const q of [s.weight, s.reps, s.duration]) if (q) out.push(q);
  };
  for (const line of result.lines) {
    if (line.name) out.push(line.name);
    out.push(...line.counts, ...line.notes);
    line.sets.forEach(set);
  }
  result.writes.sets.forEach(w => set(w.source));
  if (result.score?.type === 'for-time') out.push(result.score.time);
  if (result.score?.type === 'amrap') for (const q of [result.score.roundsQuote, result.score.repsQuote]) if (q) out.push(q);
  return out;
}

function check(note: string, result: GroundedNote) {
  // Every quote is the note at its position.
  for (const q of quotes(result)) {
    expect(q.span.start).toBeGreaterThanOrEqual(0);
    expect(q.span.end).toBeLessThanOrEqual(note.length);
    expect(q.text).toBe(note.slice(q.span.start, q.span.end));
  }
  // Every number is digits the athlete typed, inside the line it is reported on.
  for (const line of result.lines) {
    for (const set of line.sets) {
      for (const q of [set.weight, set.reps, set.duration]) {
        if (!q) continue;
        expect(q.text).toMatch(/^\d/);
        expect(q.span.start).toBeGreaterThanOrEqual(line.span.start);
        expect(q.span.end).toBeLessThanOrEqual(line.span.end);
      }
      if (set.reps) expect(set.reps.text).toMatch(/^\d+$/);
    }
    for (const count of line.counts) expect(count.text).toMatch(/^\d+$/);
    expect(line.sets.length).toBeLessThanOrEqual(100);
  }
  // A written value is the quoted text, a weight with its unit made explicit.
  for (const write of result.writes.sets) {
    const line = result.lines[write.line];
    expect(line.flags).toEqual([]);
    expect(line.match).toMatchObject({ status: 'resolved', definitionId: write.definitionId });
    expect(write.actualReps).toBe(write.source.reps?.text ?? null);
    expect(write.actualDuration).toBe(write.source.duration?.text ?? null);
    expect(write.actualWeight).toBe(write.source.weight ? withExplicitUnit(write.source.weight.text, DEFAULT_WEIGHT_CONTEXT) : null);
    if (write.source.weight) expect(write.actualWeight!.startsWith(write.source.weight.text.trim())).toBe(true);
  }
  if (result.score?.type === 'amrap') {
    expect(result.score.rounds).toBe(Number(result.score.roundsQuote?.text ?? 0));
    expect(result.score.reps).toBe(Number(result.score.repsQuote?.text ?? 0));
  }
  // The partition covers the note once, in order.
  let cursor = 0;
  for (const segment of result.partition) {
    expect(segment.span.start).toBe(cursor);
    expect(segment.span.end).toBeGreaterThan(cursor);
    cursor = segment.span.end;
  }
  expect(cursor).toBe(note.length);
  for (const segment of result.partition) {
    const text = note.slice(segment.span.start, segment.span.end);
    if (segment.kind === 'whitespace') expect(text).toMatch(/^\s+$/);
    if (segment.kind === 'orphan') expect(text).toMatch(/\d/);
  }
  // A heading holds nothing; one line per line of the note.
  expect(result.lines).toHaveLength(note.split('\n').length);
  for (const heading of result.headings) expect(result.lines[heading.line]).toMatchObject({ kind: 'heading', sets: [], flags: [] });
}

describe('grounding, for any note and any positions', () => {
  it('never reports a number the note does not hold at that position', () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const next = rng(seed);
      const note = randomNote(next);
      const positions = randomPositions(note, next);
      let result: GroundedNote;
      try {
        result = groundNote({ note, positions, library: LIBRARY, history: HISTORY, routineNames: ['Hip Warmup'], conventionIds: ['c1'] });
        check(note, result);
      } catch (error) {
        throw new Error(`seed ${seed}, note ${JSON.stringify(note)}: ${(error as Error).message}`, { cause: error });
      }
    }
  });

  it('writes sets for some of them, so the property is not vacuous', () => {
    let written = 0;
    let held = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const next = rng(seed);
      const note = randomNote(next);
      const result = groundNote({ note, positions: randomPositions(note, next), library: LIBRARY, history: HISTORY });
      written += result.writes.sets.length;
      held += result.lines.filter(l => l.flags.length).length;
    }
    expect(written).toBeGreaterThan(20);
    expect(held).toBeGreaterThan(200);
  });

  it('holds for quotes too: whatever the model quotes, located positions are the note’s own text', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const next = rng(seed);
      const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
      const note = randomNote(next);
      const lineCount = note.split('\n').length;
      const model = Array.from({ length: lineCount }, (_, i) => ({
        line: next() < 0.9 ? i + 1 : Math.floor(next() * 50) - 5,
        pieces: Array.from({ length: Math.floor(next() * 5) }, () => ({
          role: pick(['name', ...ROLES, 'mass']),
          text: next() < 0.8 ? pick(FRAGMENTS).trim() : String(Math.floor(next() * 300)),
        })),
      }));
      const { positions } = locatePositions(note, model);
      try {
        check(note, groundNote({ note, positions, library: LIBRARY, history: HISTORY }));
      } catch (error) {
        throw new Error(`seed ${seed}, note ${JSON.stringify(note)}: ${(error as Error).message}`, { cause: error });
      }
    }
  });

  it('takes any JSON as the model’s answer without throwing', () => {
    for (const garbage of [undefined, null, 3, 'x', {}, [[]], [{ line: 1, pieces: 'x' }], [{ line: 1.5, pieces: [] }], [{ line: 1, pieces: [null, { role: 'name' }, { role: 'reps', text: 5 }] }]]) {
      const { positions } = locatePositions('Push ups 20', garbage);
      expect(() => groundNote({ note: 'Push ups 20', positions, library: LIBRARY })).not.toThrow();
    }
  });
});
