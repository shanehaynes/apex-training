import { describe, it, expect, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { mergeDefinitions } from '../_lib/services/definitions.js';
import { MCP_WRITE_TOOLS } from '../_lib/mcp/connectorRegistry';
import { buildAliasIndex, canonicalNameOf } from '../../src/lib/schedule/definitions.js';

// An in-memory admin client: just enough of the query builder for the merge
// (select / update / delete / insert, filtered by eq, in and jsonb contains),
// over tables the test owns, so every assertion reads the rows that are left.

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

function fakeAdmin(tables: Tables, opts: { failUpdateOn?: string; failInsertOn?: string } = {}) {
  const writes: { table: string; kind: string }[] = [];
  let failing = opts.failUpdateOn;

  function builder(table: string) {
    const rows = () => (tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let action: { kind: 'select' | 'update' | 'delete'; patch?: Row } = { kind: 'select' };
    let limit = Infinity;

    const run = () => {
      const matched = rows().filter(r => filters.every(f => f(r)));
      if (action.kind === 'select') return { data: matched.slice(0, limit).map(r => ({ ...r })), error: null };
      writes.push({ table, kind: action.kind });
      if (action.kind === 'update') {
        if (failing === table) {
          failing = undefined;
          return { data: null, error: { message: 'boom' } };
        }
        for (const r of matched) Object.assign(r, action.patch);
        return { data: matched.map(r => ({ ...r })), count: matched.length, error: null };
      }
      tables[table] = rows().filter(r => !matched.includes(r));
      return { data: null, error: null };
    };

    const api = {
      select: () => api,
      update: (patch: Row) => { action = { kind: 'update', patch }; return api; },
      delete: () => { action = { kind: 'delete' }; return api; },
      insert: async (row: Row) => {
        writes.push({ table, kind: 'insert' });
        if (opts.failInsertOn === table) return { error: { message: 'boom' } };
        rows().push({ ...row });
        return { error: null };
      },
      eq: (key: string, value: unknown) => { filters.push(r => r[key] === value); return api; },
      in: (key: string, values: unknown[]) => { filters.push(r => values.includes(r[key])); return api; },
      contains: (key: string, json: string) => {
        // The service must send JSON text (see the request-shape test below).
        const wanted = (JSON.parse(json) as { definitionId: string }[])[0].definitionId;
        filters.push(r => Array.isArray(r[key]) &&
          (r[key] as { definitionId?: string }[]).some(e => e?.definitionId === wanted));
        return api;
      },
      order: () => api,
      range: () => api,
      limit: (n: number) => { limit = n; return api; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return api;
  }

  return { client: { from: builder } as never, tables, writes };
}

const U = 'u1';

function library(): Tables {
  return {
    exercise_definitions: [
      { user_id: U, id: 'calf-raises-single-leg', canonical_name: 'Calf Raises (single leg)', aliases: ['SL Calf Raise'], category: 'strength', log_fields: [], technique_notes: 'Full range.', archived_at: null },
      { user_id: U, id: 'single-legs-calf-raise', canonical_name: 'Single Legs Calf Raise', aliases: ['One Leg Calf Raise', 'calf raises (single leg)'], category: 'strength', log_fields: [], technique_notes: 'old cue', archived_at: null },
      { user_id: U, id: 'calf-hold', canonical_name: 'Single Leg Calf Raise Hold', aliases: [], category: 'strength', log_fields: ['duration'], archived_at: null },
      { user_id: U, id: 'calf-reps', canonical_name: 'Calf Raises', aliases: [], category: 'strength', log_fields: ['reps', 'weight'], archived_at: null },
      { user_id: U, id: 'boulder', canonical_name: 'Bouldering', aliases: [], category: 'climbing', log_fields: [], archived_at: null },
      { user_id: 'someone-else', id: 'single-legs-calf-raise', canonical_name: 'Single Legs Calf Raise', aliases: [], category: 'strength', log_fields: [], archived_at: null },
    ],
    workout_set_logs: [
      { id: 's1', user_id: U, definition_id: 'single-legs-calf-raise', exercise_name: 'Single Legs Calf Raise', event_date: '2026-10-10', actual_weight: null, actual_reps: '8', actual_duration: null },
      { id: 's2', user_id: U, definition_id: 'single-legs-calf-raise', exercise_name: 'Single Legs Calf Raise', event_date: '2026-10-10', actual_weight: '25', actual_reps: '10', actual_duration: null },
      { id: 's3', user_id: U, definition_id: 'calf-raises-single-leg', exercise_name: 'Calf Raises (single leg)', event_date: '2026-11-17', actual_weight: null, actual_reps: '15', actual_duration: null },
      { id: 's4', user_id: 'someone-else', definition_id: 'single-legs-calf-raise', exercise_name: 'Single Legs Calf Raise', event_date: '2026-10-10', actual_weight: null, actual_reps: '5', actual_duration: null },
    ],
    workout_cardio_logs: [
      { id: 'c1', user_id: U, definition_id: 'single-legs-calf-raise', exercise_name: 'Single Legs Calf Raise', event_date: '2026-10-11', duration_minutes: 4 },
    ],
    workout_events: [
      { id: 'e1', user_id: U, warmup: [{ id: 'w', definitionId: 'single-legs-calf-raise', name: 'Single Legs Calf Raise' }], exercises: [{ id: 'a', definitionId: 'single-legs-calf-raise', sets: 3 }, { id: 'b', definitionId: 'calf-hold' }], cooldown: [], updated_at: 'old' },
      { id: 'e2', user_id: U, warmup: [], exercises: [{ id: 'a', definitionId: 'calf-hold' }], cooldown: [{ id: 'z', definitionId: 'single-legs-calf-raise' }], updated_at: 'old' },
      { id: 'e3', user_id: U, warmup: [], exercises: [{ id: 'a', name: 'ad hoc, no reference' }], cooldown: [], updated_at: 'old' },
      { id: 'e4', user_id: 'someone-else', warmup: [], exercises: [{ id: 'a', definitionId: 'single-legs-calf-raise' }], cooldown: [], updated_at: 'old' },
    ],
    workout_templates: [
      { id: 't1', user_id: U, warmup: [], exercises: [{ id: 'a', definitionId: 'single-legs-calf-raise' }], cooldown: [], updated_at: 'old' },
    ],
    definition_mutations_log: [],
  };
}

const DUP = 'single-legs-calf-raise';
const KEPT = 'calf-raises-single-leg';
const mine = (rows: Row[]) => rows.filter(r => r.user_id === U);
const refs = (row: Row) =>
  ['warmup', 'exercises', 'cooldown'].flatMap(s => (row[s] as { definitionId?: string }[]).map(e => e.definitionId));

describe('mergeDefinitions', () => {
  it('adds the duplicate\'s names as aliases', async () => {
    const { client, tables } = fakeAdmin(library());
    const result = await mergeDefinitions(client, U, DUP, KEPT, 'user');
    expect(result.ok).toBe(true);
    const kept = tables.exercise_definitions.find(d => d.user_id === U && d.id === KEPT)!;
    // A casing variant of the kept name is kept too: history fetches match spellings exactly.
    expect(kept.aliases).toEqual(['SL Calf Raise', 'Single Legs Calf Raise', 'One Leg Calf Raise', 'calf raises (single leg)']);
    if (result.ok) expect(result.value.aliases_added).toEqual(['Single Legs Calf Raise', 'One Leg Calf Raise', 'calf raises (single leg)']);
  });

  it('history reads as one', async () => {
    const { client, tables } = fakeAdmin(library());
    await mergeDefinitions(client, U, DUP, KEPT, 'user');
    const index = buildAliasIndex(mine(tables.exercise_definitions).map(d => ({
      canonicalName: d.canonical_name as string, aliases: d.aliases as string[],
    })));
    for (const spelling of ['Single Legs Calf Raise', 'one leg calf raise', 'SL Calf Raise']) {
      expect(canonicalNameOf(spelling, index)).toBe('Calf Raises (single leg)');
    }
    // Every row logged under the duplicate's name now groups with the kept entry.
    const names = new Set(mine(tables.workout_set_logs).map(r => canonicalNameOf(r.exercise_name as string, index)));
    expect([...names]).toEqual(['Calf Raises (single leg)']);
  });

  it('re-points logs and planned entries', async () => {
    const { client, tables } = fakeAdmin(library());
    const result = await mergeDefinitions(client, U, DUP, KEPT, 'user');
    expect(mine(tables.workout_set_logs).map(r => r.definition_id)).toEqual([KEPT, KEPT, KEPT]);
    expect(mine(tables.workout_cardio_logs).map(r => r.definition_id)).toEqual([KEPT]);
    const [e1, e2, e3] = mine(tables.workout_events);
    expect(refs(e1)).toEqual([KEPT, KEPT, 'calf-hold']);
    expect(refs(e2)).toEqual(['calf-hold', KEPT]);
    expect(refs(e3)).toEqual([undefined]);
    expect(e1.updated_at).not.toBe('old');
    expect(e3.updated_at).toBe('old');
    // The rest of each entry is carried over untouched.
    expect((e1.exercises as Row[])[0]).toEqual({ id: 'a', definitionId: KEPT, sets: 3 });
    expect(refs(mine(tables.workout_templates)[0])).toEqual([KEPT]);
    if (result.ok) expect(result.value.moved).toEqual({ set_logs: 2, cardio_logs: 1, events: 2, templates: 1 });
  });

  it('leaves another athlete\'s rows alone', async () => {
    const { client, tables } = fakeAdmin(library());
    await mergeDefinitions(client, U, DUP, KEPT, 'user');
    expect(tables.exercise_definitions.some(d => d.user_id === 'someone-else' && d.id === DUP)).toBe(true);
    expect(tables.workout_set_logs.find(r => r.id === 's4')!.definition_id).toBe(DUP);
    expect(refs(tables.workout_events.find(r => r.id === 'e4')!)).toEqual([DUP]);
  });

  it('removes the duplicate and logs it', async () => {
    const { client, tables } = fakeAdmin(library());
    await mergeDefinitions(client, U, DUP, KEPT, 'ai');
    expect(mine(tables.exercise_definitions).map(d => d.id)).not.toContain(DUP);
    const [removed, updated] = tables.definition_mutations_log;
    expect(tables.definition_mutations_log).toHaveLength(2);
    expect(removed).toMatchObject({ operation: 'delete', definition_id: DUP, definition_name: 'Single Legs Calf Raise', triggered_by: 'ai' });
    expect(removed.diff).toMatchObject({
      merged_into: KEPT,
      before: { canonical_name: 'Single Legs Calf Raise', technique_notes: 'old cue' },
      moved: { set_logs: 2, cardio_logs: 1, events: 2, templates: 1 },
    });
    expect(updated).toMatchObject({ operation: 'update', definition_id: KEPT });
  });

  it('leaves logged values alone', async () => {
    const start = library();
    const { client, tables } = fakeAdmin(library());
    await mergeDefinitions(client, U, DUP, KEPT, 'user');
    const strip = (rows: Row[]) => rows.map(({ definition_id: _ref, ...rest }) => rest);
    expect(strip(tables.workout_set_logs)).toEqual(strip(start.workout_set_logs));
    expect(strip(tables.workout_cardio_logs)).toEqual(strip(start.workout_cardio_logs));
  });

  describe('refuses, writing nothing', () => {
    const cases: [string, string, string, number][] = [
      ['a duplicate that does not exist', 'no-such-entry', KEPT, 404],
      ['a kept entry that does not exist', DUP, 'no-such-entry', 404],
      ['the same entry twice', KEPT, KEPT, 400],
      ['entries that log different things', 'calf-hold', 'calf-reps', 409],
      ['entries in different categories', DUP, 'boulder', 409],
    ];
    for (const [name, duplicate, kept, status] of cases) {
      it(name, async () => {
        const { client, tables, writes } = fakeAdmin(library());
        const result = await mergeDefinitions(client, U, duplicate, kept, 'user');
        expect(result).toMatchObject({ ok: false, status });
        expect(writes).toEqual([]);
        expect(tables).toEqual(library());
      });
    }

    it('but merges when only one side declares what it logs', async () => {
      const { client } = fakeAdmin(library());
      expect((await mergeDefinitions(client, U, DUP, 'calf-reps', 'user')).ok).toBe(true);
    });
  });

  it('finishes when run again after stopping partway', async () => {
    // The first run adds the aliases and moves the set logs, then fails on the events.
    const { client, tables } = fakeAdmin(library(), { failUpdateOn: 'workout_events' });
    const first = await mergeDefinitions(client, U, DUP, KEPT, 'user');
    expect(first).toMatchObject({ ok: false, status: 500 });
    expect(mine(tables.exercise_definitions).map(d => d.id)).toContain(DUP);
    expect(tables.definition_mutations_log).toEqual([]);

    const second = await mergeDefinitions(client, U, DUP, KEPT, 'user');
    expect(second.ok).toBe(true);
    // Nothing is added or moved twice: the aliases and logs were done by the first run.
    if (second.ok) {
      expect(second.value.aliases_added).toEqual([]);
      expect(second.value.moved).toEqual({ set_logs: 0, cardio_logs: 0, events: 2, templates: 1 });
    }
    const kept = tables.exercise_definitions.find(d => d.user_id === U && d.id === KEPT)!;
    expect(kept.aliases).toEqual(['SL Calf Raise', 'Single Legs Calf Raise', 'One Leg Calf Raise', 'calf raises (single leg)']);
    expect(mine(tables.exercise_definitions).map(d => d.id)).not.toContain(DUP);
    expect(mine(tables.workout_events).flatMap(refs)).not.toContain(DUP);
  });

  it('keeps the duplicate when its record cannot be written', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, tables } = fakeAdmin(library(), { failInsertOn: 'definition_mutations_log' });
    const result = await mergeDefinitions(client, U, DUP, KEPT, 'user');
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(mine(tables.exercise_definitions).map(d => d.id)).toContain(DUP);
    spy.mockRestore();
  });

  it('asks PostgREST for jsonb containment, not an array literal', async () => {
    const urls: string[] = [];
    const fetchStub = async (input: unknown) => {
      urls.push(decodeURIComponent(String(input)));
      const body = String(input).includes('exercise_definitions')
        ? library().exercise_definitions.filter(d => d.user_id === U && (d.id === DUP || d.id === KEPT))
        : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'content-range': '*/0' } });
    };
    const real = createClient('http://stack.test', 'key', { global: { fetch: fetchStub as never } });
    await mergeDefinitions(real as never, U, DUP, KEPT, 'user');
    const reads = urls.filter(u => u.includes('=cs.'));
    expect(reads).toHaveLength(6);
    for (const url of reads) expect(url).toContain(`=cs.[{"definitionId":"${DUP}"}]`);
  });
});

describe('merge_exercises tool', () => {
  const tool = MCP_WRITE_TOOLS.find(t => t.name === 'merge_exercises')!;

  it('is a write tool marked destructive', () => {
    expect(tool.access).toBe('write');
    expect(tool.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
  });

  it('resolves both exercises by name or alias and reports what moved', async () => {
    const { client, tables } = fakeAdmin(library());
    const result = await tool.run(client, U, { duplicate: 'one leg calf raise', keep: 'SL Calf Raise' }) as Row;
    expect(result).toMatchObject({ ok: true, kept_name: 'Calf Raises (single leg)', merged_name: 'Single Legs Calf Raise' });
    expect(result.message).toContain('2 logged sets');
    expect(mine(tables.exercise_definitions).map(d => d.id)).not.toContain(DUP);
    expect(tables.definition_mutations_log[0]).toMatchObject({ triggered_by: 'ai' });
  });

  it('finds the duplicate by name again after a run that stopped partway', async () => {
    const { client, tables } = fakeAdmin(library(), { failUpdateOn: 'workout_events' });
    const names = { duplicate: 'Single Legs Calf Raise', keep: 'Calf Raises (single leg)' };
    await expect(tool.run(client, U, names)).rejects.toThrow(/run it again/);
    // The kept entry now carries the duplicate's name as an alias, and sorts first.
    const result = await tool.run(client, U, names) as Row;
    expect(result).toMatchObject({ ok: true, merged_name: 'Single Legs Calf Raise' });
    expect(mine(tables.exercise_definitions).map(d => d.id)).not.toContain(DUP);
  });

  it('refuses a name the library does not have, and a pair that logs different things', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, writes } = fakeAdmin(library());
    await expect(tool.run(client, U, { duplicate: 'Zercher Bulgarian', keep: 'Calf Raises' })).rejects.toThrow(/No library exercise named "Zercher Bulgarian"/);
    await expect(tool.run(client, U, { duplicate: 'Single Leg Calf Raise Hold', keep: 'Calf Raises' })).rejects.toThrow(/log different things/);
    await expect(tool.run(client, U, { duplicate: 'Calf Raises', keep: 'calf raises' })).rejects.toThrow(/same library entry/);
    expect(writes).toEqual([]);
    spy.mockRestore();
  });
});
