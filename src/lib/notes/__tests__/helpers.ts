import { groundNote } from '../ground';
import { locatePositions, type ModelLine } from '../locate';
import type { GroundInput, GroundedNote, GroundedSet, NoteHistoryRow, NoteLibraryEntry, PartRole } from '../types';

const ROLES: Record<string, 'name' | PartRole> = {
  n: 'name', w: 'weight', r: 'reps', d: 'duration', s: 'sets', c: 'comment',
  t: 'score_time', o: 'score_rounds', p: 'score_reps',
};

/** One model line, written short: `L(1, 'n:Push ups', 'r:20', 's:3')`. Lines count from 1. */
export function L(line: number, ...pieces: string[]): ModelLine {
  return {
    line,
    pieces: pieces.map(piece => ({ role: ROLES[piece[0]], text: piece.slice(2) })),
  };
}

export function entry(id: string, canonicalName: string, aliases: string[] = []): NoteLibraryEntry {
  return { id, canonicalName, aliases };
}

/** Shane's library, as far as the two corpus notes touch it (corpus/note-01.md, note-02.md). */
export const LIBRARY: NoteLibraryEntry[] = [
  entry('pushups', 'Push-Ups'),
  entry('pullups', 'Pull-Ups'),
  entry('sl-rdl', 'Single-Leg RDL'),
  entry('sl-romanian', 'Single Leg Romanian Deadlift'),
  entry('offset-ring', 'Offset Ring Pull Ups'),
  entry('landmine', 'Landmine Press + Reach'),
  entry('bulgarian', 'Bulgarian Split Squats'),
  entry('cable-row', 'Seated Cable Row'),
  entry('calf-a', 'Calf Raises (single leg)'),
  entry('calf-b', 'Single Legs Calf Raise'),
  entry('calf-hold', 'Single Leg Calf Raise Hold'),
  entry('deadhang', 'Deadhang'),
  entry('wrist-twist', 'Wrist Twist'),
  entry('wrist-stretch', 'Wrist Extensor Stretch — Palm-Up Prayer'),
  entry('lat-pulldown', 'Lat Pulldown'),
  entry('one-arm-row', 'Standing One Arm Cabel Rows'),
  entry('incline-press', 'One Arm Incline Dumbell Press w Extension'),
  entry('ohp-single', 'Overhead Press Single Arm'),
  entry('ohp', 'Overhead Press'),
  entry('bench', 'Bench Press'),
  entry('ring-dips', 'Ring Dips'),
];

export function past(
  definitionId: string,
  date: string,
  values: { weight?: string; reps?: string; duration?: string },
  extra: Partial<NoteHistoryRow> = {},
): NoteHistoryRow {
  return {
    definition_id: definitionId,
    exercise_name: definitionId,
    event_date: date,
    actual_weight: values.weight ?? null,
    actual_reps: values.reps ?? null,
    actual_duration: values.duration ?? null,
    is_autofilled: false,
    ...extra,
  };
}

/** Ground a note from model lines, as M3 will: locate, then ground. */
export function ground(
  note: string,
  modelLines: (ModelLine & { ambiguous?: boolean; conventionId?: string; proposedDefinitionId?: string })[],
  rest: Partial<Omit<GroundInput, 'note' | 'positions'>> = {},
): GroundedNote {
  const { positions } = locatePositions(note, modelLines);
  return groundNote({ note, positions, library: LIBRARY, ...rest });
}

/** A set as "weight×reps" / "reps" / "duration", for compact expectations. */
export function show(set: GroundedSet): string {
  const parts = [set.weight && `${set.weight.text}@`, set.reps?.text, set.duration && `[${set.duration.text}]`];
  return parts.filter(Boolean).join('');
}

export const reasons = (result: GroundedNote, line: number) => result.lines[line - 1].flags.map(f => f.reason);
