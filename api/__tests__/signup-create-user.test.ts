import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import handler from '../_lib/handlers/signup';
import { getSupabaseAdmin } from '../_lib/supabaseAdmin';
import { sendAccountEmail } from '../_lib/mailer';

// R15 (docs/specs/google-passkey-signin): with GoTrue's Before User Created
// hook on, generate_link can no longer create a user, so /api/signup creates
// a new address itself through the admin API (which the hook does not see),
// with no password and the 18+ stamp set at creation, and only then invites
// it. A pending address keeps its old path. Any createUser failure looks the
// address up again: a racing request that created it means the pending path;
// nothing there means a 500, unless GoTrue said email_exists: then generate_link
// answers, as it did before the create step (the reply stays indistinguishable).

vi.mock('../_lib/supabaseAdmin.js', () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock('../_lib/mailer.js', () => ({ sendAccountEmail: vi.fn(async () => undefined) }));

const mockedAdmin = vi.mocked(getSupabaseAdmin);
const mockedSend = vi.mocked(sendAccountEmail);

type User = { id: string; email: string; email_confirmed_at: string | null };

interface State {
  /** What each successive admin user search returns. */
  lookups: User[][];
  createError?: { code: string; message: string; status?: number } | null;
  generateError?: { code: string; message: string } | null;
  /** What updateUserById (the pending path's 18+ stamp) answers. */
  stampError?: { message: string } | null;
  calls: string[];
  creates: Record<string, unknown>[];
  generates: Record<string, unknown>[];
  stamps: [string, Record<string, unknown>][];
  bumps: string[];
}

function makeAdmin(state: State) {
  return {
    from() {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.gte = async () => ({ data: [], error: null });
      return b;
    },
    rpc: async (_name: string, args: { p_user_id: string }) => {
      state.calls.push('bump');
      state.bumps.push(args.p_user_id);
      return { data: 1, error: null };
    },
    auth: {
      admin: {
        createUser: async (attrs: Record<string, unknown>) => {
          state.calls.push('createUser');
          state.creates.push(attrs);
          if (state.createError) return { data: { user: null }, error: state.createError };
          return { data: { user: { id: 'new-1' } }, error: null };
        },
        generateLink: async (params: Record<string, unknown>) => {
          state.calls.push('generateLink');
          state.generates.push(params);
          if (state.generateError) return { data: null, error: state.generateError };
          const pending = state.lookups.flat().find(u => !u.email_confirmed_at);
          return {
            data: { user: { id: pending?.id ?? 'new-1' }, properties: { action_link: 'https://x.supabase.co/auth/v1/verify?token=t' } },
            error: null,
          };
        },
        updateUserById: async (id: string, attrs: Record<string, unknown>) => {
          state.calls.push('updateUserById');
          state.stamps.push([id, attrs]);
          return { data: null, error: state.stampError ?? null };
        },
      },
    },
  } as unknown as NonNullable<ReturnType<typeof getSupabaseAdmin>>;
}

const req = (body: unknown) => ({
  method: 'POST', body, headers: { host: 'apex.test' }, query: {},
}) as unknown as VercelRequest;

function makeRes() {
  const out = { status: 0, body: undefined as unknown };
  const res = {
    status(c: number) { out.status = c; return res; },
    json(b: unknown) { out.body = b; return res; },
    send(b: unknown) { out.body = b; return res; },
    setHeader() { return res; },
  } as unknown as VercelResponse;
  return { res, out };
}

const GOOD = { email: 'new@example.com', captchaToken: 'tok', ageConfirmed: true };
let state: State;
let searches: number;

beforeEach(() => {
  process.env.TURNSTILE_SECRET_KEY = 'secret';
  process.env.VITE_SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  state = { lookups: [[]], calls: [], creates: [], generates: [], stamps: [], bumps: [] };
  searches = 0;
  mockedAdmin.mockReturnValue(makeAdmin(state));
  mockedSend.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/auth/v1/admin/users')) {
      const users = state.lookups[Math.min(searches, state.lookups.length - 1)];
      searches += 1;
      state.calls.push('lookup');
      return { ok: true, json: async () => ({ users }) };
    }
    return { json: async () => ({ success: true }) };
  }));
});

afterEach(() => {
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.VITE_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('/api/signup — create, then invite (R15)', () => {
  it('creates a new address unconfirmed, passwordless and stamped, before generating its invite', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ status: 'pending' });
    expect(state.creates).toEqual([{
      email: 'new@example.com',
      email_confirm: false,
      app_metadata: { age_confirmed_at: '2026-12-02T12:00:00.000Z' },
    }]);
    expect(state.calls).toEqual(['lookup', 'createUser', 'bump', 'generateLink']);
    expect(state.generates[0]).toMatchObject({ type: 'invite', email: 'new@example.com' });
    expect(state.bumps).toEqual(['new-1']);
    // Stamped at creation: no second write.
    expect(state.stamps).toHaveLength(0);
    expect(mockedSend).toHaveBeenCalledOnce();
  });

  it('never creates a pending address again: generate_link and the stamp, as before', async () => {
    state.lookups = [[{ id: 'pending-1', email: 'new@example.com', email_confirmed_at: null }]];
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(200);
    expect(state.creates).toHaveLength(0);
    expect(state.calls).toEqual(['lookup', 'bump', 'generateLink', 'updateUserById']);
    expect(state.stamps[0][0]).toBe('pending-1');
    expect(mockedSend).toHaveBeenCalledOnce();
  });

  it('answers 500, and mails nothing, when a pending address cannot be stamped', async () => {
    // The create carries a new address's stamp; a pending one is stamped by
    // updateUserById after generate_link, and no record means no link.
    state.lookups = [[{ id: 'pending-1', email: 'new@example.com', email_confirmed_at: null }]];
    state.stampError = { message: 'db down' };
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(500);
    expect(state.calls).toEqual(['lookup', 'bump', 'generateLink', 'updateUserById']);
    expect(state.stamps[0][0]).toBe('pending-1');
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('takes the pending path when a racing request created the address first (422)', async () => {
    state.createError = { code: 'email_exists', message: 'A user with this email address has already been registered', status: 422 };
    state.lookups = [[], [{ id: 'raced-1', email: 'new@example.com', email_confirmed_at: null }]];
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(200);
    expect(state.calls).toEqual(['lookup', 'createUser', 'lookup', 'bump', 'generateLink', 'updateUserById']);
    expect(state.bumps).toEqual(['raced-1']);
    expect(state.stamps[0][0]).toBe('raced-1');
    expect(mockedSend).toHaveBeenCalledOnce();
  });

  it('mails nothing when the racing request already confirmed the address', async () => {
    state.createError = { code: 'email_exists', message: 'exists', status: 422 };
    state.lookups = [[], [{ id: 'raced-1', email: 'new@example.com', email_confirmed_at: '2026-12-02T00:00:00Z' }]];
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ status: 'pending' });
    expect(state.generates).toHaveLength(0);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('a 422 the search cannot find falls through to generate_link, and mails nothing when it says the address exists', async () => {
    // GoTrue knows the address, but the admin search (a substring match, the
    // first 50) misses it: the reply must match every other existing address.
    state.createError = { code: 'email_exists', message: 'exists', status: 422 };
    state.generateError = { code: 'email_exists', message: 'A user with this email address has already been registered' };
    state.lookups = [[], []];
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ status: 'pending' });
    expect(state.calls).toEqual(['lookup', 'createUser', 'lookup', 'generateLink']);
    expect(state.stamps).toHaveLength(0);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('a 422 the search cannot find, whose invite generate_link does make, is metered and stamped as before', async () => {
    state.createError = { code: 'email_exists', message: 'exists', status: 422 };
    state.lookups = [[], []];
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(200);
    expect(state.calls).toEqual(['lookup', 'createUser', 'lookup', 'generateLink', 'bump', 'updateUserById']);
    expect(state.bumps).toEqual(['new-1']);
    expect(mockedSend).toHaveBeenCalledOnce();
  });

  it('answers 500, and invites nobody, when the create fails and the address is still not there', async () => {
    state.createError = { code: 'unexpected_failure', message: 'Database error creating new user', status: 500 };
    const { res, out } = makeRes();
    await handler(req(GOOD), res);
    expect(out.status).toBe(500);
    expect(state.calls).toEqual(['lookup', 'createUser', 'lookup']);
    expect(state.generates).toHaveLength(0);
    expect(mockedSend).not.toHaveBeenCalled();
  });
});
