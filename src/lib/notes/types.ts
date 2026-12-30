import type { LogField } from '../../types/workout';
import type { WeightContext } from '../tracking/weight.js';

// Note logging, the grounding library (docs/specs/note-logging). Pure: no I/O,
// no model. The model says where things are in the note; everything here reads
// the note's own characters at those places.

/** A half-open range of UTF-16 offsets into the note's text. */
export interface Span {
  start: number;
  end: number;
}

/** A piece of the note, quoted: `text` is always `note.slice(span.start, span.end)`. */
export interface Quote {
  text: string;
  span: Span;
}

export type NumberRole =
  | 'weight'
  | 'reps'
  | 'duration'
  | 'sets'
  | 'score_time'
  | 'score_rounds'
  | 'score_reps';

export type PartRole = NumberRole | 'comment';

export interface PositionPart {
  role: PartRole;
  span: Span;
}

/** What the model said about one line, as positions (R5). */
export interface LinePositions {
  /** Index of the line in `note.split('\n')`, from 0. */
  line: number;
  /** The exercise name typed on this line, if it has one. */
  name?: Span;
  parts: PositionPart[];
  /** The model could not settle what a number means (R6). */
  ambiguous?: boolean;
  /** A library entry the model suggests. Only ever a suggestion (R7). */
  proposedDefinitionId?: string;
  /** The athlete's convention the model read this line with (R34). */
  conventionId?: string;
  /** Set by `locatePositions` when a quoted piece was not in the line. */
  rejected?: string;
}

/** The athlete's library, as much of it as matching needs. `ExerciseDefinition` fits. */
export interface NoteLibraryEntry {
  id: string;
  canonicalName: string;
  aliases: string[];
  logFields?: LogField[];
}

/** One earlier performed set. `SetLogRow` fits. The caller leaves out this session's own rows. */
export interface NoteHistoryRow {
  definition_id?: string | null;
  exercise_name: string;
  event_date: string;
  actual_weight: string | null;
  actual_reps: string | null;
  actual_duration: string | null;
  is_autofilled: boolean;
  is_warmup?: boolean | null;
}

export interface GroundInput {
  note: string;
  positions: LinePositions[];
  /** Entries a name may resolve to. The caller leaves out archived ones. */
  library: NoteLibraryEntry[];
  /** The athlete's routine names (R37). */
  routineNames?: string[];
  /** Ids of the conventions the model was given (R34). */
  conventionIds?: string[];
  history?: NoteHistoryRow[];
  weightContext?: WeightContext;
  /**
   * Identities of lines whose reading the athlete confirmed (R16). Their
   * flags are lifted and their sets written. A line with no reading (rejected
   * positions) or no library entry cannot be confirmed: there is nothing to
   * write, or nowhere to write it.
   */
  confirmed?: string[];
  /** The athlete's answer to "How many sets?" (R36), by line identity: 1 to 100. */
  setCounts?: Record<string, number>;
}

// ─── Names (R7) ───────────────────────────────────────────────────────────────

export type NameMatch =
  | { status: 'resolved'; definitionId: string; step: 1 | 2 | 3 }
  /** More than one entry at the first step that reached any. */
  | { status: 'several'; step: 1 | 2 | 3; candidates: string[] }
  /** No entry. `variantOf` holds entries whose whole name is inside the typed one. */
  | { status: 'none'; variantOf: string[] };

// ─── Flags (R11) ──────────────────────────────────────────────────────────────

export type FlagReason =
  /** The exercise did not resolve to one library entry (R7). */
  | 'exercise'
  /** A number on the line was assigned to nothing. */
  | 'orphan-number'
  /** The positions were rejected (R5), or describe no reading (R6). */
  | 'rejected'
  /** The model marked the line ambiguous, or two set counts came with no convention (R34). */
  | 'ambiguous'
  /** A number was given a role this exercise has never logged. */
  | 'role-not-logged'
  /** A set would be a new record. */
  | 'record'
  /** The exercise has no history, so every set would be a first. */
  | 'no-history'
  /** The reading is unlike the exercise's last session (open question 11). */
  | 'unlike-last-session';

export interface Flag {
  reason: FlagReason;
  detail?: string;
  /** For `exercise`: library entries to offer, closest first. */
  suggestions?: string[];
  /** For `exercise`: offer "New exercise" before the suggestions (a variant, R7). */
  newExerciseFirst?: boolean;
}

// ─── Output ───────────────────────────────────────────────────────────────────

export interface GroundedSet {
  weight?: Quote;
  reps?: Quote;
  duration?: Quote;
}

export type LineKind = 'blank' | 'heading' | 'exercise' | 'session';

export interface GroundedLine {
  index: number;
  /** The line's range in the note, without its newline. */
  span: Span;
  kind: LineKind;
  /** Which exercise the line belongs to: `def:<id>` or `name:<typed words>`. */
  exerciseKey?: string;
  name?: Quote;
  match?: NameMatch;
  /** Every set the line reads as, flagged or not. Empty when the positions were rejected. */
  sets: GroundedSet[];
  /** The set counts the sets were multiplied by, as typed. */
  counts: Quote[];
  /** Text kept as a note (R8). */
  notes: Quote[];
  /** R11. A line with any flag is held: its sets reach no log table (R13). */
  flags: Flag[];
  /** The flags the athlete's confirmation lifted. The line is written. */
  lifted?: Flag[];
  /** R36's question. Not a hold. */
  howManySets: boolean;
  /** The athlete's answer to it: the one set typed, this many times. */
  answeredSets?: number;
  conventionId?: string;
  /** Same string, same line (R3). Empty for a blank line. */
  identity: string;
}

export interface GroundedExercise {
  key: string;
  definitionId: string | null;
  /** The name as first typed. */
  typedName: string;
  match: NameMatch;
  lines: number[];
}

export interface GroundedHeading {
  line: number;
  text: string;
  /** `routine` when the line is one of the athlete's routine names, by R7 step 1. */
  kind: 'routine' | 'inferred';
  /** The routine's name as the athlete saved it. */
  routineName?: string;
  /** The lines under it in its blank-line group, as typed. */
  body: string[];
}

export interface GroundedSuperset {
  lines: number[];
  exerciseKeys: string[];
}

export type GroundedScore =
  | { type: 'for-time'; timeSeconds: number; time: Quote }
  | { type: 'amrap'; rounds: number; reps: number; roundsQuote?: Quote; repsQuote?: Quote };

export type SegmentKind = 'name' | 'heading' | 'number' | 'note' | 'notation' | 'orphan' | 'whitespace';

/** R8: every character of the note is in exactly one segment. */
export interface Segment {
  kind: SegmentKind;
  span: Span;
}

export interface SetWrite {
  line: number;
  definitionId: string;
  /** The library's name for the entry. */
  exerciseName: string;
  /** From 1, per exercise, over its unheld lines in note order. */
  setNumber: number;
  actualWeight: string | null;
  actualReps: string | null;
  actualDuration: string | null;
  /** Where each value was read. */
  source: GroundedSet;
}

/** What Finish may write at once (R12): unheld sets of resolved exercises, and the kept text. */
export interface NoteWrites {
  sets: SetWrite[];
  exerciseNotes: { definitionId: string; note: string }[];
  sessionNote: string | null;
  score: GroundedScore | null;
}

export interface GroundedNote {
  /** One per line of the note, blank lines included. */
  lines: GroundedLine[];
  /** In order of first appearance. */
  exercises: GroundedExercise[];
  headings: GroundedHeading[];
  supersets: GroundedSuperset[];
  score: GroundedScore | null;
  partition: Segment[];
  writes: NoteWrites;
  /** Positions that named no line of the note, or a line twice. */
  issues: string[];
}
