import {
  canonicalDurationText,
  classifySet,
  isPerformedSet,
  parseDurationSeconds,
  parseLeadingNumber,
} from '../tracking/records.js';
import { DEFAULT_WEIGHT_CONTEXT, parseWeight, withExplicitUnit, type WeightContext } from '../tracking/weight.js';
import { findHeadings } from './headings.js';
import { blankLineGroups, splitLines, trimSpan, type NoteLine } from './lines.js';
import { indexLibrary, nearestEntries, resolveName, sameWordsKey, type NameIndex } from './names.js';
import type {
  Flag,
  GroundInput,
  GroundedExercise,
  GroundedLine,
  GroundedNote,
  GroundedScore,
  GroundedSet,
  GroundedSuperset,
  LinePositions,
  NameMatch,
  NoteHistoryRow,
  NoteLibraryEntry,
  NumberRole,
  PartRole,
  Quote,
  Segment,
  SegmentKind,
  SetWrite,
  Span,
} from './types.js';

/** The most sets one line may expand to. Past it the positions are rejected. */
export const MAX_SETS_PER_LINE = 100;

// ─── Reading one line ─────────────────────────────────────────────────────────

/** Marks between numbers that carry no meaning of their own. A closed list (R8). */
const NOTATION_WORDS = new Set(['x', 'for', 'at', 'of', 'by', 'sets', 'set', 'reps', 'rep', 'times']);

const DURATION_UNIT = /^\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|[smh])(?![\p{L}\p{N}])/iu;
/** A duration whole: a colon time, or a number with one unit of time or none (seconds). */
const DURATION = /^(?:\d+:\d{1,2}(?::\d{1,2})?|\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|[smh])?)$/i;
const WEIGHT_UNIT = /^\s*(?:(?:lbs?|pounds?|kgs?|kilos?|kilograms?)(?![\p{L}\p{N}])|#)/iu;
const BARE_NUMBER = /^\d+(?:[.,]\d+)?$/;
const KNOWN_ROLES = new Set<string>(['weight', 'reps', 'duration', 'sets', 'score_time', 'score_rounds', 'score_reps', 'comment']);

function quote(note: string, span: Span): Quote {
  return { text: note.slice(span.start, span.end), span };
}

function validSpan(span: Span | undefined, line: NoteLine): span is Span {
  return !!span &&
    Number.isInteger(span.start) && Number.isInteger(span.end) &&
    span.start >= line.span.start && span.end <= line.span.end && span.start < span.end;
}

/** Why a number's text cannot be read in its role, or null when it can (R5). */
function numberProblem(role: NumberRole, text: string, ctx: WeightContext): string | null {
  switch (role) {
    case 'weight': {
      const parsed = /^\d/.test(text) ? parseWeight(text, ctx) : null;
      return parsed && parsed.lb > 0 ? null : `"${text}" is not a weight`;
    }
    case 'reps':
      return /^\d{1,4}$/.test(text) && Number(text) >= 1 ? null : `"${text}" is not a rep count`;
    case 'sets':
      return /^\d{1,2}$/.test(text) && Number(text) >= 1 ? null : `"${text}" is not a set count`;
    case 'duration':
      return DURATION.test(text) && canonicalDurationText(text) !== null ? null : `"${text}" is not a duration`;
    case 'score_time': {
      const seconds = /[:\p{L}]/u.test(text) && DURATION.test(text) && canonicalDurationText(text) !== null ? parseDurationSeconds(text) : null;
      return seconds !== null && Number.isInteger(seconds) ? null : `"${text}" is not a time`;
    }
    case 'score_rounds':
      return /^\d{1,4}$/.test(text) ? null : `"${text}" is not a round count`;
    case 'score_reps':
      return /^\d{1,5}$/.test(text) ? null : `"${text}" is not a rep count`;
    default:
      return 'a position has no known role';
  }
}

/**
 * Why a number is not whole where it stands, or null when it is. "25" in
 * "BW+25", "70" in "70%", "5" in "5k" or "2.5", and "3" in "3 min" read as
 * anything but a duration are parts of something else (R5).
 */
function gluedProblem(note: string, role: NumberRole, span: Span, line: NoteLine): string | null {
  const text = note.slice(span.start, span.end);
  const before = span.start > line.span.start ? note[span.start - 1] : '';
  const before2 = span.start - 1 > line.span.start ? note[span.start - 2] : '';
  const after = span.end < line.span.end ? note[span.end] : '';
  const after2 = span.end + 1 < line.span.end ? note[span.end + 1] : '';
  const letter = (c: string) => /[\p{L}\p{N}]/u.test(c);
  const beforeOk =
    before === '' || /\s/.test(before) || '(/,[@×*'.includes(before) ||
    (before === ':' && !/\d/.test(before2)) ||
    (/x/i.test(before) && !/\p{L}/u.test(before2));
  const afterOk =
    after === '' || /\s/.test(after) || ')/]@;×*'.includes(after) ||
    (after === ',' ) ||
    ((after === '.' || after === ':') && !/\d/.test(after2)) ||
    (/x/i.test(after) && !/\p{L}/u.test(after2)) ||
    (role === 'weight' && after === 's' && !letter(after2));
  if (!beforeOk || !afterOk) return `"${text}" is part of something longer`;
  const rest = note.slice(span.end, line.span.end);
  const timed = role === 'duration' || role === 'score_time';
  if (!timed && /^\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)(?![\p{L}\p{N}])/iu.test(rest)) return `"${text}" has a unit of time beside it`;
  if (role !== 'weight' && WEIGHT_UNIT.test(rest)) return `"${text}" has a unit of weight beside it`;
  return null;
}

interface Claim {
  role: 'name' | PartRole;
  span: Span;
}

interface ExpandedSets {
  sets: GroundedSet[];
  counts: Quote[];
  error?: string;
}

/** R6 and R34's arithmetic: the numbers of one line, by role, as sets. */
function expandSets(parts: { role: PartRole; quote: Quote }[]): ExpandedSets {
  const of = (role: PartRole) => parts.filter(p => p.role === role).map(p => p.quote);
  const weights = of('weight');
  const reps = of('reps');
  const durations = of('duration');
  const counts = of('sets');
  const n = Math.max(weights.length, reps.length, durations.length);
  if (n === 0) return counts.length ? { sets: [], counts: [], error: 'a set count with nothing to count' } : { sets: [], counts: [] };

  // Each of weight, reps and duration is absent, one for every set, or one per set.
  for (const list of [weights, reps, durations]) {
    if (list.length > 1 && list.length !== n) return { sets: [], counts: [], error: 'the numbers do not pair into sets' };
  }
  const at = (list: Quote[], i: number) => (list.length === 0 ? undefined : list[list.length === 1 ? 0 : i]);
  const listed: GroundedSet[] = [];
  for (let i = 0; i < n; i++) {
    const set: GroundedSet = {};
    const [w, r, d] = [at(weights, i), at(reps, i), at(durations, i)];
    if (w) set.weight = w;
    if (r) set.reps = r;
    if (d) set.duration = d;
    listed.push(set);
  }
  if (counts.length === 0) return { sets: listed, counts };

  const multiplier = counts.reduce((product, c) => product * Number(c.text), 1);
  if (n > 1) {
    // "100/120/120 x 5 for 3": the count restates the sets already listed.
    if (counts.length === 1 && multiplier === n) return { sets: listed, counts };
    return { sets: [], counts: [], error: 'the set count disagrees with the sets listed' };
  }
  if (multiplier > MAX_SETS_PER_LINE) return { sets: [], counts: [], error: `more than ${MAX_SETS_PER_LINE} sets` };
  return { sets: Array.from({ length: multiplier }, () => ({ ...listed[0] })), counts };
}

interface ReadLine {
  name?: Quote;
  sets: GroundedSet[];
  counts: Quote[];
  notes: Quote[];
  orphans: Quote[];
  score: GroundedScore | null;
  rejected?: string;
  /** Where the first number and the first kept word begin, for the unnamed-text rule. */
  firstNumberAt: number | null;
  firstWordAt: number | null;
  paint: { kind: SegmentKind; span: Span }[];
}

function readLine(
  note: string,
  line: NoteLine,
  pos: LinePositions | undefined,
  ctx: WeightContext,
  forceReject?: string,
): ReadLine {
  let rejected = forceReject ?? pos?.rejected;
  const reject = (why: string) => { rejected ??= why; };

  let nameSpan: Span | undefined;
  if (pos?.name) {
    const trimmed = validSpan(pos.name, line) ? trimSpan(note, pos.name) : undefined;
    if (trimmed && trimmed.start < trimmed.end && /\p{L}/u.test(note.slice(trimmed.start, trimmed.end))) nameSpan = trimmed;
    else reject('the name is not text in this line');
  }

  // Bounds, then overlap, then each number's own characters.
  let claims: Claim[] = [];
  for (const part of Array.isArray(pos?.parts) ? pos.parts : []) {
    if (!part || !KNOWN_ROLES.has(part.role)) { reject('a position has no known role'); continue; }
    if (!validSpan(part.span, line)) { reject('a position is outside the line'); continue; }
    const span = trimSpan(note, part.span);
    if (span.start >= span.end) { reject('a position holds no text'); continue; }
    claims.push({ role: part.role, span });
  }
  if (nameSpan) claims.push({ role: 'name', span: nameSpan });
  claims.sort((a, b) => a.span.start - b.span.start);
  for (let i = 1; i < claims.length; i++) {
    if (claims[i].span.start < claims[i - 1].span.end) reject('two positions overlap');
  }
  if (!rejected) {
    claims.forEach((claim, i) => {
      if (claim.role === 'name' || claim.role === 'comment') return;
      // A unit the position left out is still part of the number.
      const limit = claims[i + 1]?.span.start ?? line.span.end;
      const unit = claim.role === 'weight' ? WEIGHT_UNIT : claim.role === 'duration' || claim.role === 'score_time' ? DURATION_UNIT : null;
      if (unit && BARE_NUMBER.test(note.slice(claim.span.start, claim.span.end))) {
        const m = unit.exec(note.slice(claim.span.end, limit));
        if (m) claim.span = { start: claim.span.start, end: claim.span.end + m[0].length };
      }
      const problem =
        numberProblem(claim.role, note.slice(claim.span.start, claim.span.end), ctx) ??
        gluedProblem(note, claim.role, claim.span, line);
      if (problem) reject(problem);
    });
  }

  let sets: GroundedSet[] = [];
  let counts: Quote[] = [];
  let score: GroundedScore | null = null;
  if (!rejected) {
    const parts = claims
      .filter((c): c is Claim & { role: PartRole } => c.role !== 'name')
      .map(c => ({ role: c.role, quote: quote(note, c.span) }));
    const expanded = expandSets(parts);
    if (expanded.error) reject(expanded.error);
    sets = expanded.sets;
    counts = expanded.counts;
    const scored = readScore(parts);
    if (scored.error) reject(scored.error);
    score = scored.score;
  }
  // A rejected line keeps its name and loses every other position: its
  // numbers are then assigned to nothing, and are painted so.
  if (rejected) {
    claims = claims.filter(c => c.role === 'name' && c.span === nameSpan);
    sets = [];
    counts = [];
    score = null;
  }

  const paint: ReadLine['paint'] = [];
  const notes: Quote[] = [];
  const orphans: Quote[] = [];
  let firstWordAt: number | null = null;
  const numberEnds = new Set(claims.filter(c => c.role !== 'name' && c.role !== 'comment').map(c => c.span.end));

  const residue = (start: number, end: number) => {
    const tokens: { span: Span; kind: 'word' | 'orphan' | 'notation'; core: Span }[] = [];
    const re = /\S+/g;
    const text = note.slice(start, end);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const tokenStart = start + m.index;
      const lead = /^[^\p{L}\p{N}%]*/u.exec(m[0])![0].length;
      const trail = /[^\p{L}\p{N}%]*$/u.exec(m[0].slice(lead))![0].length;
      const core = { start: tokenStart + lead, end: tokenStart + m[0].length - trail };
      const coreText = note.slice(core.start, core.end).toLowerCase();
      const kind =
        coreText === '' ? 'notation'
        : /\d/.test(coreText) ? 'orphan'
        : NOTATION_WORDS.has(coreText) || (coreText === 's' && numberEnds.has(tokenStart)) ? 'notation'
        : 'word';
      tokens.push({ span: { start: tokenStart, end: tokenStart + m[0].length }, kind, core });
    }
    const words = tokens.filter(t => t.kind === 'word');
    for (const t of tokens) if (t.kind === 'notation') paint.push({ kind: 'notation', span: t.span });
    if (words.length) {
      // One note from the first kept word to the last, with what lies between.
      const span = { start: words[0].core.start, end: words[words.length - 1].core.end };
      paint.push({ kind: 'notation', span: { start: words[0].span.start, end: words[words.length - 1].span.end } });
      paint.push({ kind: 'note', span });
      notes.push(quote(note, span));
      firstWordAt = firstWordAt === null ? span.start : Math.min(firstWordAt, span.start);
    }
    for (const t of tokens) {
      if (t.kind !== 'orphan') continue;
      if (!words.length || t.span.start < words[0].span.start || t.span.end > words[words.length - 1].span.end) {
        paint.push({ kind: 'notation', span: t.span });
      }
      paint.push({ kind: 'orphan', span: t.core });
      orphans.push(quote(note, t.core));
    }
  };

  let cursor = line.span.start;
  for (const claim of claims) {
    if (claim.span.start > cursor) residue(cursor, claim.span.start);
    cursor = claim.span.end;
    if (claim.role === 'comment') {
      notes.push(quote(note, claim.span));
      firstWordAt = firstWordAt === null ? claim.span.start : Math.min(firstWordAt, claim.span.start);
    }
    paint.push({ kind: claim.role === 'name' ? 'name' : claim.role === 'comment' ? 'note' : 'number', span: claim.span });
  }
  if (cursor < line.span.end) residue(cursor, line.span.end);
  notes.sort((a, b) => a.span.start - b.span.start);

  const numbers = claims.filter(c => c.role !== 'name' && c.role !== 'comment');
  return {
    name: nameSpan ? quote(note, nameSpan) : undefined,
    sets,
    counts,
    notes,
    orphans,
    score,
    rejected,
    firstNumberAt: numbers.length ? numbers[0].span.start : null,
    firstWordAt,
    paint,
  };
}

/** R9: a whole-session result, read from the note's own characters. */
function readScore(parts: { role: PartRole; quote: Quote }[]): { score: GroundedScore | null; error?: string } {
  const times = parts.filter(p => p.role === 'score_time');
  const rounds = parts.filter(p => p.role === 'score_rounds');
  const reps = parts.filter(p => p.role === 'score_reps');
  if (times.length + rounds.length + reps.length === 0) return { score: null };
  if (times.length > 1 || rounds.length > 1 || reps.length > 1 || (times.length && rounds.length + reps.length)) {
    return { score: null, error: 'the score does not read as one result' };
  }
  if (times.length) {
    return { score: { type: 'for-time', timeSeconds: parseDurationSeconds(times[0].quote.text)!, time: times[0].quote } };
  }
  const score: GroundedScore = {
    type: 'amrap',
    rounds: rounds.length ? Number(rounds[0].quote.text) : 0,
    reps: reps.length ? Number(reps[0].quote.text) : 0,
  };
  if (rounds.length) score.roundsQuote = rounds[0].quote;
  if (reps.length) score.repsQuote = reps[0].quote;
  return { score };
}

// ─── History ──────────────────────────────────────────────────────────────────

type LoggedRole = 'weight' | 'reps' | 'duration';
const LOGGED_ROLES: readonly LoggedRole[] = ['weight', 'reps', 'duration'];

interface ExerciseHistory {
  rows: NoteHistoryRow[];
  /** The rows of the latest date. */
  last: NoteHistoryRow[];
  logs: Set<LoggedRole>;
  best: { oneRM?: number; duration?: number; reps?: number };
}

function rowHas(row: NoteHistoryRow, role: LoggedRole, ctx: WeightContext): boolean {
  if (role === 'weight') return (parseWeight(row.actual_weight, ctx)?.lb ?? 0) > 0;
  if (role === 'reps') return (parseLeadingNumber(row.actual_reps) ?? 0) >= 1;
  return parseDurationSeconds(row.actual_duration) !== null;
}

function buildHistory(
  rows: readonly NoteHistoryRow[],
  library: readonly NoteLibraryEntry[],
  index: NameIndex,
  ctx: WeightContext,
): Map<string, ExerciseHistory> {
  const ids = new Set(library.map(e => e.id));
  const byName = new Map<string, string | null>();
  const out = new Map<string, ExerciseHistory>();
  for (const entry of library) {
    out.set(entry.id, { rows: [], last: [], logs: new Set(entry.logFields ?? []), best: {} });
  }
  for (const row of rows) {
    if (!isPerformedSet(row)) continue;
    let id: string | null = row.definition_id && ids.has(row.definition_id) ? row.definition_id : null;
    if (!id) {
      if (!byName.has(row.exercise_name)) {
        const match = resolveName(row.exercise_name, index);
        byName.set(row.exercise_name, match.status === 'resolved' && match.step === 1 ? match.definitionId : null);
      }
      id = byName.get(row.exercise_name) ?? null;
    }
    if (!id) continue;
    const h = out.get(id)!;
    h.rows.push(row);
    for (const role of LOGGED_ROLES) if (rowHas(row, role, ctx)) h.logs.add(role);
    const set = classifySet(row.actual_weight, row.actual_reps, row.actual_duration, ctx);
    if (set?.kind === 'oneRM') h.best.oneRM = Math.max(h.best.oneRM ?? 0, set.oneRM);
    if (set?.kind === 'duration') h.best.duration = Math.max(h.best.duration ?? 0, set.seconds);
    if (set?.kind === 'reps') h.best.reps = Math.max(h.best.reps ?? 0, set.reps);
  }
  for (const h of out.values()) {
    const latest = h.rows.reduce((max, r) => (r.event_date > max ? r.event_date : max), '');
    h.last = h.rows.filter(r => r.event_date === latest);
  }
  return out;
}

/** R11's rules that need the exercise's history. */
function historyFlags(sets: readonly GroundedSet[], history: ExerciseHistory, ctx: WeightContext): Flag[] {
  if (sets.length === 0) return [];
  if (history.rows.length === 0) return [{ reason: 'no-history' }];
  const flags: Flag[] = [];

  for (const role of LOGGED_ROLES) {
    if (sets.some(s => s[role]) && !history.logs.has(role)) {
      flags.push({ reason: 'role-not-logged', detail: role });
    }
  }

  // A set measured in a way no earlier set was is a first, as every set of
  // an exercise with no history is: it would set that measure's baseline.
  let isRecord = false;
  const firsts = new Set<string>();
  for (const s of sets) {
    const set = classifySet(s.weight?.text ?? null, s.reps?.text ?? null, s.duration?.text ?? null, ctx);
    if (!set) continue;
    const [kind, value] = set.kind === 'oneRM' ? ['oneRM', set.oneRM] as const
      : set.kind === 'duration' ? ['duration', set.seconds] as const
      : ['reps', set.reps] as const;
    const best = history.best[kind];
    if (best === undefined) firsts.add(kind === 'oneRM' ? 'weight and reps' : kind);
    else if (value > best) isRecord = true;
  }
  for (const kind of firsts) flags.push({ reason: 'no-history', detail: `first set by ${kind}` });
  if (isRecord) flags.push({ reason: 'record' });

  // Open question 11, as built: a role every set of the last session had and
  // this line has none of; or weight and reps that sit closer to the last
  // session when swapped.
  for (const role of LOGGED_ROLES) {
    if (history.last.every(r => rowHas(r, role, ctx)) && sets.every(s => !s[role])) {
      flags.push({ reason: 'unlike-last-session', detail: `no ${role}` });
    }
  }
  const lastPairs = history.last
    .map(r => ({ w: parseWeight(r.actual_weight, ctx)?.lb ?? 0, r: parseLeadingNumber(r.actual_reps) ?? 0 }))
    .filter(p => p.w > 0 && p.r >= 1);
  if (lastPairs.length) {
    const distance = (w: number, r: number) =>
      Math.min(...lastPairs.map(p => Math.abs(Math.log(w / p.w)) + Math.abs(Math.log(r / p.r))));
    const swapped = sets.some(s => {
      if (!s.weight || !s.reps) return false;
      const w = parseWeight(s.weight.text, ctx)?.lb ?? 0;
      const r = Number(s.reps.text);
      // The other reading: the number typed as reps is the weight, in the
      // athlete's unit, and the number typed as the weight is the reps.
      const otherW = parseWeight(s.reps.text, ctx)?.lb ?? 0;
      const otherR = parseLeadingNumber(s.weight.text) ?? 0;
      return w > 0 && r >= 1 && otherW > 0 && otherR >= 1 && distance(otherW, otherR) < distance(w, r);
    });
    if (swapped) flags.push({ reason: 'unlike-last-session', detail: 'weight and reps read closer swapped' });
  }
  return flags;
}

// ─── The note ─────────────────────────────────────────────────────────────────

function exerciseFlag(typedName: string, match: NameMatch, proposed: string | undefined, index: NameIndex, ids: Set<string>): Flag {
  const suggestions: string[] = [];
  const add = (id: string | undefined) => { if (id && ids.has(id) && !suggestions.includes(id)) suggestions.push(id); };
  if (match.status === 'several') match.candidates.forEach(add);
  if (match.status === 'none') match.variantOf.forEach(add);
  add(proposed);
  nearestEntries(typedName, index).forEach(add);
  const flag: Flag = { reason: 'exercise', suggestions };
  if (match.status === 'several') flag.detail = 'more than one library entry has this name';
  if (match.status === 'none' && match.variantOf.length) flag.newExerciseFirst = true;
  return flag;
}

/**
 * The note and the model's positions, as session writes and flags. Every
 * number in the result is the note's own text at the place it names; the
 * exercise a line belongs to, the headings, the supersets and every flag are
 * decided here.
 */
export function groundNote(input: GroundInput): GroundedNote {
  const { note } = input;
  const ctx = input.weightContext ?? DEFAULT_WEIGHT_CONTEXT;
  const lines = splitLines(note);
  const groups = blankLineGroups(lines);
  const index = indexLibrary(input.library);
  const ids = new Set(input.library.map(e => e.id));
  const byId = new Map(input.library.map(e => [e.id, e]));
  const conventions = new Set(input.conventionIds ?? []);
  const history = buildHistory(input.history ?? [], input.library, index, ctx);
  const headings = findHeadings(groups, index, input.routineNames ?? []);
  const issues: string[] = [];

  const positions = new Map<number, LinePositions>();
  const readTwice = new Set<number>();
  for (const pos of Array.isArray(input.positions) ? input.positions : []) {
    if (!pos || !Number.isInteger(pos.line) || !lines[pos.line] || !Array.isArray(pos.parts)) {
      issues.push('positions for a line that is not in the note');
    } else if (positions.has(pos.line)) {
      issues.push(`line ${pos.line + 1} was read twice; the line is held`);
      readTwice.add(pos.line);
    } else {
      positions.set(pos.line, pos);
    }
  }

  const kinds: SegmentKind[] = new Array(note.length).fill('whitespace');
  const paint = (kind: SegmentKind, span: Span) => {
    for (let i = span.start; i < span.end; i++) if (!/\s/.test(note[i]) || kind === 'name' || kind === 'note' || kind === 'heading') kinds[i] = kind;
  };

  const out: GroundedLine[] = lines.map(line => ({
    index: line.index, span: line.span, kind: 'blank', sets: [], counts: [], notes: [], flags: [], howManySets: false, identity: '',
  }));
  const exercises = new Map<string, GroundedExercise>();
  const statesCount = new Map<number, boolean>();
  let score: GroundedScore | null = null;
  let scoreLine = -1;

  for (const group of groups) {
    let current: { key: string; match: NameMatch; typedName: string; proposed?: string } | null = null;
    for (const line of group) {
      const result = out[line.index];
      if (headings.has(line.index)) {
        result.kind = 'heading';
        paint('heading', trimSpan(note, line.span));
        continue;
      }
      const pos = positions.get(line.index);
      let read = readLine(note, line, pos, ctx);
      // A line with no name sits under the exercise above it. If it has sets
      // and opens with words, those words may be a name the model missed.
      // A comment counts as words: calling a missed name a comment does not hide it.
      if (!read.name && current && read.sets.length && read.firstWordAt !== null && read.firstWordAt < (read.firstNumberAt ?? 0)) {
        read = readLine(note, line, pos, ctx, 'the text before the numbers was not read as a name');
      }
      read.paint.forEach(p => paint(p.kind, p.span));

      if (read.name) {
        const match = resolveName(read.name.text, index);
        const key = match.status === 'resolved' ? `def:${match.definitionId}` : `name:${sameWordsKey(read.name.text)}`;
        current = { key, match, typedName: read.name.text, proposed: pos?.proposedDefinitionId };
        result.name = read.name;
      }
      result.sets = read.sets;
      result.counts = read.counts;
      result.notes = read.notes;
      // R36 asks whether the note states a count, read or not.
      statesCount.set(line.index, Array.isArray(pos?.parts) && pos.parts.some(p => p?.role === 'sets'));

      if (read.rejected) result.flags.push({ reason: 'rejected', detail: read.rejected });
      if (read.orphans.length) result.flags.push({ reason: 'orphan-number', detail: read.orphans.map(o => o.text).join(', ') });
      if (pos?.ambiguous) result.flags.push({ reason: 'ambiguous' });
      if (readTwice.has(line.index)) result.flags.push({ reason: 'ambiguous', detail: 'the line was read twice' });
      if (pos?.conventionId && conventions.has(pos.conventionId) && !read.rejected) result.conventionId = pos.conventionId;
      if (read.counts.length > 1 && !result.conventionId && !pos?.ambiguous) {
        result.flags.push({ reason: 'ambiguous', detail: 'two set counts and no convention' });
      }

      if (read.score) {
        if (score) result.flags.push({ reason: 'rejected', detail: 'the note already has a score' });
        else { score = read.score; scoreLine = line.index; }
      }

      if (!current) {
        result.kind = 'session';
        if (read.sets.length) result.flags.push({ reason: 'exercise', detail: 'no exercise on or above this line', suggestions: [] });
        continue;
      }
      result.kind = 'exercise';
      result.exerciseKey = current.key;
      result.match = current.match;
      let exercise = exercises.get(current.key);
      if (!exercise) {
        exercise = {
          key: current.key,
          definitionId: current.match.status === 'resolved' ? current.match.definitionId : null,
          typedName: current.typedName,
          match: current.match,
          lines: [],
        };
        exercises.set(current.key, exercise);
      }
      exercise.lines.push(line.index);

      if (current.match.status !== 'resolved') {
        if (read.name || read.sets.length) {
          result.flags.push(exerciseFlag(current.typedName, current.match, current.proposed, index, ids));
        }
      } else {
        result.flags.push(...historyFlags(read.sets, history.get(current.match.definitionId)!, ctx));
      }
    }
  }

  // R36: one set of reps, no count, in a note where another exercise states one.
  const countedBy = new Set<string>();
  for (const line of out) if (statesCount.get(line.index)) countedBy.add(line.exerciseKey ?? `line:${line.index}`);
  for (const exercise of exercises.values()) {
    const withSets = exercise.lines.map(i => out[i]).filter(l => l.sets.length > 0);
    if (withSets.length !== 1) continue;
    const [line] = withSets;
    const [set] = line.sets;
    const othersCount = [...countedBy].some(key => key !== exercise.key);
    line.howManySets =
      line.sets.length === 1 && !!set.reps && !set.duration && line.counts.length === 0 && !line.conventionId && othersCount;
  }

  // R3: a line is the same line when its exercise, its text and its place
  // among identical lines of that exercise are unchanged.
  const seen = new Map<string, number>();
  for (const line of out) {
    if (line.kind === 'blank') continue;
    const base = JSON.stringify([line.exerciseKey ?? line.kind, lines[line.index].text.trim()]);
    const nth = seen.get(base) ?? 0;
    seen.set(base, nth + 1);
    line.identity = JSON.stringify([line.exerciseKey ?? line.kind, lines[line.index].text.trim(), nth]);
  }

  // R16: the athlete confirmed the reading. What cannot be confirmed stays
  // held: positions with no reading, and a line with no library entry.
  const confirmed = new Set(input.confirmed ?? []);
  for (const line of out) {
    if (!confirmed.has(line.identity) || !line.flags.length) continue;
    const unreadable = line.flags.some(f => f.reason === 'rejected' || f.reason === 'exercise');
    if (unreadable || line.kind !== 'exercise' || line.match?.status !== 'resolved') continue;
    line.lifted = line.flags;
    line.flags = [];
  }

  // R36, answered: the one set typed, as many times as the athlete says.
  for (const line of out) {
    const count = input.setCounts?.[line.identity];
    if (!line.howManySets || !Number.isInteger(count) || count! < 1 || count! > MAX_SETS_PER_LINE) continue;
    line.sets = Array.from({ length: count! }, () => line.sets[0]);
    line.howManySets = false;
    line.answeredSets = count;
  }

  // R31: exercises on consecutive lines, set off by blank lines. A note with
  // one group has nothing to be set off from.
  const supersets: GroundedSuperset[] = [];
  if (groups.length > 1) {
    for (const group of groups) {
      const members = group.map(l => out[l.index]).filter(l => l.kind === 'exercise');
      const keys = [...new Set(members.map(l => l.exerciseKey!))];
      if (keys.length >= 2) supersets.push({ lines: members.map(l => l.index), exerciseKeys: keys });
    }
  }

  // What Finish may write at once (R12): nothing from a held line (R13).
  const setWrites: SetWrite[] = [];
  const setNumbers = new Map<string, number>();
  const exerciseNotes = new Map<string, string[]>();
  const sessionNotes: string[] = [];
  for (const line of out) {
    if (line.kind === 'session') sessionNotes.push(...line.notes.map(n => n.text));
    if (line.kind !== 'exercise' || line.flags.length || line.match?.status !== 'resolved') continue;
    const definitionId = line.match.definitionId;
    for (const set of line.sets) {
      const setNumber = (setNumbers.get(definitionId) ?? 0) + 1;
      setNumbers.set(definitionId, setNumber);
      setWrites.push({
        line: line.index,
        definitionId,
        exerciseName: byId.get(definitionId)!.canonicalName,
        setNumber,
        actualWeight: set.weight ? withExplicitUnit(set.weight.text, ctx) : null,
        actualReps: set.reps?.text ?? null,
        actualDuration: set.duration?.text ?? null,
        source: set,
      });
    }
    if (line.notes.length) exerciseNotes.set(definitionId, [...(exerciseNotes.get(definitionId) ?? []), ...line.notes.map(n => n.text)]);
  }

  const partition: Segment[] = [];
  for (let i = 0; i < note.length; i++) {
    const last = partition[partition.length - 1];
    if (last && last.kind === kinds[i]) last.span.end = i + 1;
    else partition.push({ kind: kinds[i], span: { start: i, end: i + 1 } });
  }

  return {
    lines: out,
    exercises: [...exercises.values()],
    headings: [...headings.values()],
    supersets,
    score,
    partition,
    writes: {
      sets: setWrites,
      exerciseNotes: [...exerciseNotes].map(([definitionId, pieces]) => ({ definitionId, note: pieces.join('; ') })),
      sessionNote: sessionNotes.length ? sessionNotes.join('\n') : null,
      // A score on a held line waits with the rest of the line (R13).
      score: score && out[scoreLine].flags.length === 0 ? score : null,
    },
    issues,
  };
}
