import { randomUUID } from 'node:crypto';

// An in-memory stand-in for the service-role client, for service tests that
// read their own writes back: tables are arrays of rows, and a query runs
// against them when it is awaited, in one synchronous step. That one step is
// what a conditional update's atomicity needs (two requests racing for one
// row: exactly one's filter matches). It does not model Postgres's CHECKs or
// types; the integration suite covers those against the real stack.
//
// Only the builder methods the notes service and the services it calls use.

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

/** The key that makes a row unique, per table. A table not listed has none. */
const KEYS: Record<string, string[]> = {
  workout_notes: ['user_id', 'event_id', 'event_date'],
  workout_sessions: ['user_id', 'event_id', 'event_date'],
  workout_set_logs: ['user_id', 'event_id', 'event_date', 'section', 'exercise_id', 'set_number'],
  workout_cardio_logs: ['user_id', 'event_id', 'event_date', 'section', 'exercise_id'],
  workout_exercise_notes: ['user_id', 'event_id', 'event_date', 'section', 'exercise_id'],
  workout_events: ['user_id', 'id'],
  workout_completions: ['user_id', 'event_id'],
  exercise_definitions: ['user_id', 'id'],
  note_conventions: ['user_id', 'id'],
  note_routines: ['user_id', 'id'],
  profiles: ['id'],
};

/** Column defaults the service relies on the database for. */
const DEFAULTS: Record<string, () => Row> = {
  workout_notes: () => ({
    text_version: 1, parse: null, parse_text_version: null, parse_status: 'none', parse_claimed_at: null,
    parsed_at: null, parse_model: null, prompt_version: null,
  }),
  workout_sessions: () => ({
    finished_at: null, total_duration_seconds: null, note: null, template_id: null, score_type: null,
    score_time_seconds: null, score_rounds: null, score_reps: null, exercise_order: null, coach_summary: null,
  }),
  note_conventions: () => ({ id: randomUUID(), example_line: null }),
  note_routines: () => ({ id: randomUUID() }),
  exercise_definitions: () => ({ aliases: [], archived_at: null, log_fields: [], is_unilateral: false }),
};

export interface FakeDb {
  tables: Record<string, Row[]>;
  /** Every write, in order, for tests that assert what was or was not touched. */
  writes: { table: string; op: 'insert' | 'upsert' | 'update' | 'delete'; rows: Row[] }[];
  /** Advance the clock stamped into created_at / updated_at defaults. */
  now: () => string;
  /** Fail the next write to this table with this error. */
  failNext: Record<string, { message: string; code?: string } | undefined>;
}

const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

class Query implements PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> {
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private filters: Filter[] = [];
  private payload: Row[] = [];
  private patch: Row = {};
  private returning = false;
  private orders: { column: string; ascending: boolean }[] = [];
  private window: [number, number] | null = null;
  private one: 'maybe' | 'single' | null = null;
  private conflict: string[] | null = null;
  private ignoreDuplicates = false;

  constructor(private db: FakeDb, private table: string) {}

  select() { if (this.op !== 'select') this.returning = true; return this; }
  insert(rows: Row | Row[]) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  upsert(rows: Row | Row[], options: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.op = 'upsert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.conflict = options.onConflict ? options.onConflict.split(',').map(c => c.trim()) : KEYS[this.table] ?? null;
    this.ignoreDuplicates = !!options.ignoreDuplicates;
    return this;
  }
  update(patch: Row) { this.op = 'update'; this.patch = patch; return this; }
  delete() { this.op = 'delete'; return this; }

  eq(column: string, value: unknown) { this.filters.push(r => r[column] === value); return this; }
  neq(column: string, value: unknown) { this.filters.push(r => r[column] !== value); return this; }
  in(column: string, values: unknown[]) { this.filters.push(r => values.includes(r[column])); return this; }
  is(column: string, value: unknown) { this.filters.push(r => (r[column] ?? null) === value); return this; }
  lt(column: string, value: string | number) { this.filters.push(r => r[column] != null && (r[column] as string | number) < value); return this; }
  gt(column: string, value: string | number) { this.filters.push(r => r[column] != null && (r[column] as string | number) > value); return this; }
  gte(column: string, value: string | number) { this.filters.push(r => r[column] != null && (r[column] as string | number) >= value); return this; }
  lte(column: string, value: string | number) { this.filters.push(r => r[column] != null && (r[column] as string | number) <= value); return this; }
  order(column: string, options: { ascending?: boolean } = {}) { this.orders.push({ column, ascending: options.ascending !== false }); return this; }
  range(from: number, to: number) { this.window = [from, to]; return this; }
  limit(count: number) { this.window = [0, count - 1]; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }
  single() { this.one = 'single'; return this; }

  private rows(): Row[] {
    return (this.db.tables[this.table] ??= []);
  }

  private matches(row: Row): boolean {
    return this.filters.every(f => f(row));
  }

  private sameKey(a: Row, b: Row, columns: string[] | null | undefined): boolean {
    return !!columns?.length && columns.every(c => a[c] === b[c]);
  }

  private run(): { data: unknown; error: { message: string; code?: string } | null } {
    const rows = this.rows();
    if (this.op !== 'select') {
      const scripted = this.db.failNext[this.table];
      if (scripted) {
        this.db.failNext[this.table] = undefined;
        return { data: null, error: scripted };
      }
    }
    let touched: Row[] = [];
    if (this.op === 'insert' || this.op === 'upsert') {
      const key = this.op === 'upsert' ? this.conflict : KEYS[this.table];
      const stamp = this.db.now();
      for (const raw of this.payload) {
        const row: Row = { ...(DEFAULTS[this.table]?.() ?? {}), created_at: stamp, updated_at: stamp, ...clone(raw) };
        const existing = rows.find(r => this.sameKey(r, row, key ?? KEYS[this.table]));
        if (existing && this.op === 'insert') {
          return { data: null, error: { message: `duplicate key value violates unique constraint on ${this.table}`, code: '23505' } };
        }
        if (existing) {
          if (this.ignoreDuplicates) continue;
          Object.assign(existing, clone(raw));
          touched.push(existing);
        } else {
          rows.push(row);
          touched.push(row);
        }
      }
      this.db.writes.push({ table: this.table, op: this.op, rows: clone(touched) });
    } else if (this.op === 'update') {
      touched = rows.filter(r => this.matches(r));
      for (const row of touched) Object.assign(row, clone(this.patch));
      this.db.writes.push({ table: this.table, op: 'update', rows: clone(touched) });
    } else if (this.op === 'delete') {
      touched = rows.filter(r => this.matches(r));
      this.db.tables[this.table] = rows.filter(r => !this.matches(r));
      this.db.writes.push({ table: this.table, op: 'delete', rows: clone(touched) });
    } else {
      touched = rows.filter(r => this.matches(r));
    }

    if (this.op !== 'select' && !this.returning) return { data: null, error: null };
    let out = [...touched];
    for (const { column, ascending } of [...this.orders].reverse()) {
      out.sort((a, b) => {
        const [x, y] = [a[column] as string | number, b[column] as string | number];
        return (x < y ? -1 : x > y ? 1 : 0) * (ascending ? 1 : -1);
      });
    }
    if (this.window) out = out.slice(this.window[0], this.window[1] + 1);
    if (this.one === 'single' && out.length !== 1) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } };
    if (this.one) return { data: clone(out[0] ?? null), error: null };
    return { data: clone(out), error: null };
  }

  then<A, B = never>(
    onfulfilled?: ((value: { data: unknown; error: { message: string; code?: string } | null }) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return new Promise<{ data: unknown; error: { message: string; code?: string } | null }>(resolve => resolve(this.run()))
      .then(onfulfilled, onrejected);
  }
}

export function fakeSupabase(seed: Record<string, Row[]> = {}) {
  let tick = Date.parse('2026-12-30T12:00:00Z');
  const db: FakeDb = {
    tables: clone(seed),
    writes: [],
    now: () => new Date(tick += 1000).toISOString(),
    failNext: {},
  };
  const client = {
    from: (table: string) => new Query(db, table),
    rpc: async () => ({ data: true, error: null }),
  };
  return { db, client };
}
