import type { NoteLine } from './lines.js';
import { resolveName, sameName, type NameIndex } from './names.js';
import type { GroundedHeading } from './types.js';

/**
 * R37: which lines are headings, from the note's text, the library and the
 * athlete's routine names. Nothing the model returned is read here.
 */
export function findHeadings(
  groups: readonly NoteLine[][],
  index: NameIndex,
  routineNames: readonly string[],
): Map<number, GroundedHeading> {
  const headings = new Map<number, GroundedHeading>();
  for (const group of groups) {
    const [first, ...under] = group;
    const text = first.text.trim();
    const body = under.map(line => line.text);

    // A routine's name is a heading before it is anything else.
    const routineName = routineNames.find(name => sameName(text, name));
    if (routineName !== undefined) {
      headings.set(first.index, { line: first.index, text, kind: 'routine', routineName, body });
      continue;
    }

    const inferred =
      /\p{L}/u.test(text) &&
      !/\d/.test(text) &&
      under.length >= 2 &&
      under.every(line => /^\p{L}/u.test(line.text.trimStart())) &&
      isUnknownName(text, index);
    if (inferred) headings.set(first.index, { line: first.index, text, kind: 'inferred', body });
  }
  return headings;
}

/** Reaches no library entry at any step of R7. One that reaches several is flagged, not a heading. */
function isUnknownName(text: string, index: NameIndex): boolean {
  return resolveName(text, index).status === 'none';
}
