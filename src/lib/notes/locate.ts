import { splitLines } from './lines.js';
import type { LinePositions, PartRole, PositionPart, Span } from './types.js';

// The model is asked for each line's pieces as quoted text, in the order they
// appear, not for character offsets it would have to count. This finds each
// quote in its line, left to right, and turns it into a position. A quote that
// is not in the line, in that order, rejects the line (R5): the model's text is
// only ever used to find the note's own characters, never in place of them.

const PART_ROLES: readonly PartRole[] = [
  'weight', 'reps', 'duration', 'sets', 'score_time', 'score_rounds', 'score_reps', 'comment',
];

/** One line as the model returns it. `line` counts from 1, as the prompt numbers them. */
export interface ModelLine {
  line: number;
  pieces: { role: 'name' | PartRole; text: string }[];
  ambiguous?: boolean;
  proposedDefinitionId?: string;
  conventionId?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The quote as a pattern: runs of spaces match any run, and the three apostrophes match each other. */
function pattern(text: string): RegExp {
  const source = text.trim().split(/\s+/).map(word => escape(word).replace(/['’‘]/g, "['’‘]")).join('\\s+');
  return new RegExp(source, 'gi');
}

function find(note: string, quote: string, from: number, lineEnd: number, numeric: boolean): Span | null {
  if (!quote.trim()) return null;
  const re = pattern(quote);
  re.lastIndex = from;
  for (let m = re.exec(note); m; m = re.exec(note)) {
    const start = m.index;
    const end = start + m[0].length;
    if (end > lineEnd) return null;
    // A number is found whole: "5" is not the 5 inside "65".
    const inNumber = numeric && (/\d/.test(note[start - 1] ?? '') || /\d/.test(note[end] ?? ''));
    if (!inNumber) return { start, end };
    re.lastIndex = start + 1;
  }
  return null;
}

/**
 * The model's answer, as positions. Takes whatever JSON came back: anything
 * that is not a line of the expected shape is dropped and named in `issues`.
 */
export function locatePositions(note: string, modelLines: unknown): { positions: LinePositions[]; issues: string[] } {
  const lines = splitLines(note);
  const positions: LinePositions[] = [];
  const issues: string[] = [];
  if (!Array.isArray(modelLines)) return { positions, issues: ['the answer is not a list of lines'] };

  for (const raw of modelLines as unknown[]) {
    const entry = raw as Partial<ModelLine> | null;
    if (!entry || typeof entry !== 'object' || !Number.isInteger(entry.line) || !Array.isArray(entry.pieces)) {
      issues.push('an entry is not a line');
      continue;
    }
    const line = lines[(entry.line as number) - 1];
    if (!line) {
      issues.push(`line ${entry.line} is not in the note`);
      continue;
    }
    const out: LinePositions = { line: line.index, parts: [] };
    if (entry.ambiguous === true) out.ambiguous = true;
    if (typeof entry.proposedDefinitionId === 'string') out.proposedDefinitionId = entry.proposedDefinitionId;
    if (typeof entry.conventionId === 'string') out.conventionId = entry.conventionId;

    let cursor = line.span.start;
    const parts: PositionPart[] = [];
    let name: Span | undefined;
    for (const piece of entry.pieces as unknown[]) {
      const p = piece as { role?: unknown; text?: unknown } | null;
      const role = p?.role;
      const isName = role === 'name';
      if (!p || typeof p.text !== 'string' || !(isName || PART_ROLES.includes(role as PartRole))) {
        out.rejected = 'a piece has no known role or no text';
        break;
      }
      if (isName && name) {
        out.rejected = 'two names on one line';
        break;
      }
      const span = find(note, p.text, cursor, line.span.end, !isName && role !== 'comment');
      if (!span) {
        out.rejected = `"${p.text}" is not in the line after what came before it`;
        break;
      }
      cursor = span.end;
      if (isName) name = span;
      else parts.push({ role: role as PartRole, span });
    }
    // A rejected line keeps a name that was found before the failure, so its
    // text is still shown under the exercise the athlete typed.
    if (name) out.name = name;
    if (!out.rejected) out.parts = parts;
    positions.push(out);
  }
  return { positions, issues };
}
