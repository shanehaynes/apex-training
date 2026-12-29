import type { Span } from './types.js';

export interface NoteLine {
  index: number;
  /** Without the newline. */
  span: Span;
  text: string;
  blank: boolean;
}

/** The note's lines, split on "\n". A "\r" before it stays in the line and reads as whitespace. */
export function splitLines(note: string): NoteLine[] {
  const lines: NoteLine[] = [];
  let start = 0;
  for (let index = 0; ; index++) {
    const nl = note.indexOf('\n', start);
    const end = nl < 0 ? note.length : nl;
    const text = note.slice(start, end);
    lines.push({ index, span: { start, end }, text, blank: text.trim() === '' });
    if (nl < 0) return lines;
    start = nl + 1;
  }
}

/** Runs of lines with text, set off by blank lines (R31, R37). */
export function blankLineGroups(lines: readonly NoteLine[]): NoteLine[][] {
  const groups: NoteLine[][] = [];
  let current: NoteLine[] = [];
  for (const line of lines) {
    if (line.blank) {
      if (current.length) groups.push(current);
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

/** A span with the whitespace at either end left out. */
export function trimSpan(note: string, span: Span): Span {
  let { start, end } = span;
  while (start < end && /\s/.test(note[start])) start++;
  while (end > start && /\s/.test(note[end - 1])) end--;
  return { start, end };
}
