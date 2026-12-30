import type Anthropic from '@anthropic-ai/sdk';
import { promptFingerprint } from '../coachRuns.js';
import { splitLines, type ModelLine } from '../../../src/lib/notes/index.js';

// The note parse: one model call per Finish (docs/specs/note-logging, R4).
// The model is asked where things are in the note, never for a number. It
// answers with each line's pieces as text quoted from that line, and code
// (src/lib/notes) finds every quote in the note and reads the digits there.
// A piece the model invents is not in the note and rejects its line.
//
// Changing this prompt or the model is a coach change: it ships only when the
// parse eval passes R27.

/** Open question 5: the cheapest model in the coach catalog, fixed, until the eval says otherwise. */
export const NOTE_PARSE_MODEL = 'claude-haiku-4-5-20251001';

export const NOTE_PARSE_TOOL = 'report_lines';

const SYSTEM = `You read a gym workout note that an athlete typed in their own shorthand, and report what each line holds. You never write a number yourself. You only point: for each line, list its pieces in the order they appear, each quoted exactly as typed.

Roles for a piece:
- name: the exercise name typed on the line. Quote the whole name, with every word that tells one variation from another ("Goblet held Bulgarian split squat"). Do not correct spelling.
- weight: a load. Quote the number with its unit if one is typed beside it ("100kg", "45 lb"); otherwise the number alone.
- reps: a count of repetitions. Quote the number alone.
- duration: a length of time for one set ("2:30", "3 min", "45s").
- sets: a count of sets or rounds for the line ("for 3", "3x12": quote the 3).
- score_time, score_rounds, score_reps: a result for the whole workout (a finishing time, rounds completed, extra reps), not for one exercise.
- comment: words that are not a name, a number or notation ("felt heavy", "left side weaker").

Rules:
- Quote each piece character for character from its own line. Never quote text that is not on that line, never join pieces, never reformat a number.
- One piece per number. "185x5, 5, 5" is one weight and three reps pieces. "100/120/120 x 5" is three weight pieces and one reps piece.
- A number's role comes from the line, the athlete's conventions, and how the exercise is normally done. "3x12" is sets then reps. "185x5" is weight then reps. "20 x 3" on a bodyweight exercise is reps then sets.
- When neither the line nor a convention settles what a number means, still give your best reading and set "ambiguous": true. Do the same for a number in brackets or any mark you cannot explain.
- When you read a line with one of the athlete's conventions, put that convention's id in "convention".
- Leave notation out: x, @, "for", "sets", "reps", punctuation. Leave blank lines out.
- A line with no name belongs to the exercise above it; report its numbers with no name piece.
- A line that is only a heading for the lines under it ("Warm up", "Hip Warmup") gets one name piece and nothing else.
- When a typed name is not in the athlete's library but you believe it is one of its entries, put that entry's id in "proposed". It is only a suggestion to the athlete.
- Report every non-blank line, by its number.`;

const TOOL: Anthropic.Tool = {
  name: NOTE_PARSE_TOOL,
  description: 'Report the pieces of each line of the note.',
  input_schema: {
    type: 'object',
    properties: {
      lines: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            line: { type: 'integer', description: 'The line number as given.' },
            pieces: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  role: {
                    type: 'string',
                    enum: ['name', 'weight', 'reps', 'duration', 'sets', 'score_time', 'score_rounds', 'score_reps', 'comment'],
                  },
                  text: { type: 'string', description: 'Quoted exactly from the line.' },
                },
                required: ['role', 'text'],
              },
            },
            ambiguous: { type: 'boolean' },
            convention: { type: 'string', description: 'Id of the convention the line was read with.' },
            proposed: { type: 'string', description: 'Id of a library entry the typed name may be.' },
          },
          required: ['line', 'pieces'],
        },
      },
    },
    required: ['lines'],
  },
};

/** Changes exactly when the prompt, the tool or the model does. */
export const NOTE_PARSE_PROMPT_VERSION = promptFingerprint(SYSTEM, JSON.stringify(TOOL), NOTE_PARSE_MODEL);

export interface PromptConvention {
  id: string;
  body: string;
}

export interface PromptLibraryEntry {
  id: string;
  canonicalName: string;
  aliases: string[];
}

export interface ParseRequestInput {
  note: string;
  conventions: PromptConvention[];
  library: PromptLibraryEntry[];
  /** R33: read only this line (from 1), with the meaning the athlete just stated. */
  only?: { line: number; meaning: string; conventionId: string };
}

function userContent(input: ParseRequestInput): string {
  const conventions = [...input.conventions];
  if (input.only) conventions.push({ id: input.only.conventionId, body: input.only.meaning });
  const parts: string[] = [];
  parts.push('<conventions>');
  parts.push(conventions.length
    ? conventions.map(c => `${c.id}: ${c.body.replace(/\s+/g, ' ').trim()}`).join('\n')
    : '(none)');
  parts.push('</conventions>');
  parts.push('<library>');
  parts.push(input.library.map(e => `${e.id}: ${[e.canonicalName, ...e.aliases].join(' | ')}`).join('\n') || '(empty)');
  parts.push('</library>');
  parts.push('<note>');
  parts.push(splitLines(input.note).map(l => `${l.index + 1}| ${l.text}`).join('\n'));
  parts.push('</note>');
  if (input.only) {
    parts.push(`The athlete has just said what line ${input.only.line} means, as convention ${input.only.conventionId}. Report line ${input.only.line} only, read with it.`);
  }
  return parts.join('\n');
}

export function buildParseRequest(input: ParseRequestInput): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: NOTE_PARSE_MODEL,
    max_tokens: 8000,
    system: SYSTEM,
    tools: [TOOL],
    tool_choice: { type: 'tool', name: NOTE_PARSE_TOOL },
    messages: [{ role: 'user', content: userContent(input) }],
  };
}

/**
 * The model's lines out of its answer, or null when the answer is not one:
 * no tool call, or a tool call with no list. What each entry holds is checked
 * later, piece by piece, against the note (locatePositions).
 */
export function modelLinesFrom(message: { content?: unknown }, conventionIds: ReadonlySet<string>): ModelLine[] | null {
  if (!Array.isArray(message?.content)) return null;
  const block = (message.content as { type?: string; name?: string; input?: unknown }[])
    .find(b => b?.type === 'tool_use' && b.name === NOTE_PARSE_TOOL);
  const lines = (block?.input as { lines?: unknown } | undefined)?.lines;
  if (!Array.isArray(lines)) return null;
  return lines.map(raw => {
    const entry = (raw ?? {}) as Record<string, unknown>;
    return {
      line: entry.line as number,
      pieces: entry.pieces as ModelLine['pieces'],
      ambiguous: entry.ambiguous === true,
      // A convention the athlete does not hold is not one the line was read with.
      conventionId: typeof entry.convention === 'string' && conventionIds.has(entry.convention) ? entry.convention : undefined,
      proposedDefinitionId: typeof entry.proposed === 'string' ? entry.proposed : undefined,
    };
  });
}
