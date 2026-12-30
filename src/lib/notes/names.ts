import type { NameMatch, NoteLibraryEntry } from './types.js';

// R7: which library entry a typed name is, decided in code. Three steps, tried
// in order, stopping at the first that reaches any entry.

/** Closed lists; `requirements.md` R7 names them. */
const ABBREVIATIONS: Record<string, readonly string[]> = {
  sl: ['single', 'leg'],
  db: ['dumbbell'],
  bb: ['barbell'],
  w: ['with'],
};
const FILLER = new Set(['with', 'and', 'the', 'of']);

function singular(word: string): string {
  if (word.length < 3 || !word.endsWith('s') || word.endsWith('ss')) return word;
  if (/(?:ss|ch|sh|x)es$/.test(word)) return word.slice(0, -2);
  return word.slice(0, -1);
}

/**
 * A name as the words step 1 compares: lowercased, accents and apostrophes
 * dropped, split on everything that is not a letter or digit in any script,
 * abbreviations expanded, filler dropped, plurals folded.
 */
export function nameWords(name: string): string[] {
  const plain = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’‘]/g, '')
    .toLowerCase();
  const out: string[] = [];
  for (const raw of plain.split(/[^\p{L}\p{N}]+/u)) {
    if (!raw) continue;
    for (const word of ABBREVIATIONS[raw] ?? [raw]) {
      if (!FILLER.has(word)) out.push(singular(word));
    }
  }
  return out;
}

/** Words as written, split on spaces and hyphens (R7 step 3 counts these). */
export function writtenWordCount(name: string): number {
  return name.split(/[\s-]+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length;
}

interface NameKey {
  words: string[];
  /** Word order ignored. */
  sorted: string;
  /** Spacing ignored: "Pushups" and "Push-Ups". */
  joined: string;
  written: number;
}

function keyOf(name: string): NameKey {
  const words = nameWords(name);
  return { words, sorted: [...words].sort().join(' '), joined: words.join(''), written: writtenWordCount(name) };
}

/** The key two names share when step 1 calls them the same name. A name with no words keeps its own text. */
export function sameWordsKey(name: string): string {
  return keyOf(name).sorted || name.trim().toLowerCase();
}

/** Whether two names are the same by R7 step 1. */
export function sameName(a: string, b: string): boolean {
  const ka = keyOf(a);
  const kb = keyOf(b);
  if (ka.words.length === 0 || kb.words.length === 0) return false;
  return ka.sorted === kb.sorted || ka.joined === kb.joined;
}

/** One letter wrong, missing or extra, and not the same word. */
export function oneLetterOff(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.slice(i) === long.slice(i + 1);
}

function stepTwo(typed: NameKey, entry: NameKey): boolean {
  // A name typed as one word against the entry's words run together.
  if (typed.words.length === 1 && typed.joined.length >= 5 && !/\d/.test(typed.joined + entry.joined) && oneLetterOff(typed.joined, entry.joined)) return true;
  if (typed.words.length !== entry.words.length) return false;
  // Pair off the words both hold; exactly one typed word may be left, of five
  // letters or more, one letter from the one entry word left.
  const left = [...entry.words];
  const unmatched: string[] = [];
  for (const word of typed.words) {
    const at = left.indexOf(word);
    if (at >= 0) left.splice(at, 1);
    else unmatched.push(word);
  }
  // A digit is never a mistyped letter: "Row 1000m" is not "Row 2000m".
  return unmatched.length === 1 && unmatched[0].length >= 5 && !/\d/.test(unmatched[0] + left[0]) && oneLetterOff(unmatched[0], left[0]);
}

function stepThree(typed: NameKey, entry: NameKey): boolean {
  // Two words as written, and two different words once filler is dropped:
  // "the ring" and "press w" are one word each.
  const distinct = new Set(typed.words).size;
  if (typed.written < 2 || distinct < 2 || entry.written > typed.written + 1) return false;
  const held = new Set(entry.words);
  return typed.words.every(w => held.has(w)) && distinct < held.size;
}

interface IndexedEntry {
  id: string;
  keys: NameKey[];
}

export interface NameIndex {
  entries: IndexedEntry[];
}

export function indexLibrary(library: readonly NoteLibraryEntry[]): NameIndex {
  return {
    entries: library.map(entry => ({
      id: entry.id,
      keys: [entry.canonicalName, ...entry.aliases].map(keyOf).filter(k => k.words.length > 0),
    })),
  };
}

/** R7. The typed name against the athlete's names and aliases. */
export function resolveName(typedName: string, index: NameIndex): NameMatch {
  const typed = keyOf(typedName);
  if (typed.words.length === 0) return { status: 'none', variantOf: [] };

  const steps: [1 | 2 | 3, (entry: NameKey) => boolean][] = [
    [1, entry => entry.sorted === typed.sorted || entry.joined === typed.joined],
    [2, entry => stepTwo(typed, entry)],
    [3, entry => stepThree(typed, entry)],
  ];
  for (const [step, test] of steps) {
    const hits = index.entries.filter(entry => entry.keys.some(test)).map(entry => entry.id);
    if (hits.length === 1) return { status: 'resolved', definitionId: hits[0], step };
    if (hits.length > 1) return { status: 'several', step, candidates: hits };
  }

  // A typed name that adds words to an entry's name is its own exercise.
  const typedSet = new Set(typed.words);
  const variantOf = index.entries
    .map(entry => ({
      id: entry.id,
      size: Math.max(0, ...entry.keys
        .filter(k => k.words.every(w => typedSet.has(w)) && new Set(k.words).size < typedSet.size)
        .map(k => k.words.length)),
    }))
    .filter(e => e.size > 0)
    .sort((a, b) => b.size - a.size)
    .map(e => e.id);
  return { status: 'none', variantOf };
}

/** Entries sharing the most words with a typed name, for a flagged line's suggestions (R16). */
export function nearestEntries(typedName: string, index: NameIndex, limit = 3): string[] {
  const typed = new Set(nameWords(typedName));
  if (typed.size === 0) return [];
  return index.entries
    .map(entry => ({
      id: entry.id,
      score: Math.max(0, ...entry.keys.map(k => {
        const held = new Set(k.words);
        const shared = [...typed].filter(w => held.has(w)).length;
        return shared / (typed.size + held.size - shared);
      })),
    }))
    .filter(e => e.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(e => e.id);
}
