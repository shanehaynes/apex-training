import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import termsHandler from '../_lib/handlers/termsAcceptance';
import profileHandler from '../_lib/handlers/profile';
import { needsAgeConfirmation } from '../_lib/ageConfirmation';
import { getSupabaseAdmin } from '../_lib/supabaseAdmin';

// R16 (docs/specs/google-passkey-signin): an account Google created owes the
// 18+ attestation at its first terms acceptance. POST /api/terms-acceptance
// refuses it 400 `age-confirmation-required` without `ageConfirmed: true`,
// stamps app_metadata.age_confirmed_at before the ledger row with it, and
// records nothing when the account cannot be read or the stamp fails.
// GET /api/profile reports the same verdict as `ageConfirmationRequired`.

vi.mock('../_lib/supabaseAdmin.js', () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock('../_lib/auth.js', () => ({ requireUser: vi.fn(async () => 'user-123') }));
vi.mock('../_lib/rateLimit.js', () => ({ enforceRateLimit: vi.fn(async () => true) }));

const mockedAdmin = vi.mocked(getSupabaseAdmin);

type AuthUser = Record<string, unknown>;

/** A Google-born account: a Google identity, no stamp, no invite. */
const GOOGLE_BORN: AuthUser = {
  id: 'user-123',
  invited_at: null,
  app_metadata: { provider: 'google', providers: ['google'] },
  identities: [{ provider: 'google' }],
};
/** An operator invite (or a pre-stamp /api/signup account): invited_at set. */
const INVITED: AuthUser = {
  id: 'user-123',
  invited_at: '2026-08-01T00:00:00Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  identities: [{ provider: 'email' }],
};
/** A Google account that already attested. */
const STAMPED: AuthUser = { ...GOOGLE_BORN, app_metadata: { ...GOOGLE_BORN.app_metadata as object, age_confirmed_at: '2026-12-01T00:00:00Z' } };

interface State {
  user: AuthUser | null;
  readError?: { message: string } | null;
  readThrows?: boolean;
  stampError?: { message: string } | null;
  inserts: Record<string, unknown>[];
  stamps: [string, Record<string, unknown>][];
  /** Every write, in order, to prove the stamp lands before the ledger row. */
  order: string[];
}

function makeAdmin(state: State) {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit']) builder[m] = () => builder;
      builder.maybeSingle = async () => ({ data: null, error: null });
      builder.insert = (row: Record<string, unknown>) => {
        expect(table).toBe('terms_acceptances');
        state.inserts.push(row);
        state.order.push('insert');
        return builder;
      };
      builder.single = async () => ({
        data: { terms_version: 'terms-x', privacy_version: 'privacy-x', accepted_at: '2026-12-02T10:00:00.000Z' },
        error: null,
      });
      return builder;
    },
    auth: {
      admin: {
        getUserById: async () => {
          if (state.readThrows) throw new Error('network');
          if (state.readError) return { data: { user: null }, error: state.readError };
          return { data: { user: state.user }, error: null };
        },
        updateUserById: async (id: string, attrs: Record<string, unknown>) => {
          state.stamps.push([id, attrs]);
          state.order.push('stamp');
          return { data: null, error: state.stampError ?? null };
        },
      },
    },
  } as unknown as NonNullable<ReturnType<typeof getSupabaseAdmin>>;
}

function makeReq(method: string, body?: unknown): VercelRequest {
  return { method, headers: {}, body, query: {} } as unknown as VercelRequest;
}

function makeRes() {
  const out = { status: 0, body: undefined as unknown };
  const res = {
    status(c: number) { out.status = c; return res; },
    send(b: unknown) { out.body = b; return res; },
    json(b: unknown) { out.body = b; return res; },
    setHeader() { return res; },
  } as unknown as VercelResponse;
  return { res, out };
}

let state: State;

beforeEach(() => {
  state = { user: GOOGLE_BORN, inserts: [], stamps: [], order: [] };
  mockedAdmin.mockReset();
  mockedAdmin.mockReturnValue(makeAdmin(state));
});

describe('needsAgeConfirmation', () => {
  it('is true only for a Google identity with no stamp and no invite', () => {
    expect(needsAgeConfirmation(GOOGLE_BORN as never)).toBe(true);
    expect(needsAgeConfirmation(INVITED as never)).toBe(false);
    expect(needsAgeConfirmation(STAMPED as never)).toBe(false);
    // An admin-created email account (Studio's "Add user", an integration
    // subject): no stamp, no invite, and never asked before this feature.
    expect(needsAgeConfirmation({ invited_at: null, app_metadata: { provider: 'email' }, identities: [{ provider: 'email' }] } as never)).toBe(false);
    // The providers list alone is enough when identities are not returned.
    expect(needsAgeConfirmation({ app_metadata: { providers: ['google'] } } as never)).toBe(true);
    // An email account that linked Google later and was invited: exempt.
    expect(needsAgeConfirmation({ ...INVITED, identities: [{ provider: 'email' }, { provider: 'google' }] } as never)).toBe(false);
  });
});

describe('POST /api/terms-acceptance — the 18+ step (R16)', () => {
  it('lets an invited email account accept with no body, and stamps nothing', async () => {
    state.user = INVITED;
    const { res, out } = makeRes();
    await termsHandler(makeReq('POST'), res);
    expect(out.status).toBe(200);
    expect(state.inserts).toHaveLength(1);
    expect(state.stamps).toHaveLength(0);
  });

  it('refuses a Google-born account without the attestation, with the exact body iOS matches', async () => {
    for (const body of [undefined, {}, { ageConfirmed: false }, { ageConfirmed: 'true' }, { ageConfirmed: 1 }]) {
      const { res, out } = makeRes();
      await termsHandler(makeReq('POST', body), res);
      expect(out.status, JSON.stringify(body)).toBe(400);
      // ios/ (M2, PR #575) matches this body byte for byte: change both or neither.
      expect(JSON.stringify(out.body)).toBe('{"error":"age-confirmation-required"}');
    }
    expect(state.inserts).toHaveLength(0);
    expect(state.stamps).toHaveLength(0);
  });

  it('stamps the attestation, then records the acceptance, when the body carries it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
    const { res, out } = makeRes();
    await termsHandler(makeReq('POST', { ageConfirmed: true }), res);
    vi.useRealTimers();
    expect(out.status).toBe(200);
    expect(state.stamps).toEqual([['user-123', { app_metadata: { age_confirmed_at: '2026-12-02T12:00:00.000Z' } }]]);
    expect(state.order).toEqual(['stamp', 'insert']);
  });

  it('records nothing (500) when the stamp fails', async () => {
    state.stampError = { message: 'db down' };
    const { res, out } = makeRes();
    await termsHandler(makeReq('POST', { ageConfirmed: true }), res);
    expect(out.status).toBe(500);
    expect(state.inserts).toHaveLength(0);
  });

  it('records nothing (500) when the account cannot be read, with or without the body', async () => {
    for (const fail of [{ readError: { message: 'gone' } }, { readThrows: true }]) {
      for (const body of [undefined, { ageConfirmed: true }]) {
        state = { user: INVITED, inserts: [], stamps: [], order: [], ...fail };
        mockedAdmin.mockReturnValue(makeAdmin(state));
        const { res, out } = makeRes();
        await termsHandler(makeReq('POST', body), res);
        expect(out.status).toBe(500);
        expect(state.inserts).toHaveLength(0);
        expect(state.stamps).toHaveLength(0);
      }
    }
  });

  it('lets an already-stamped Google account accept with no body, without stamping again', async () => {
    state.user = STAMPED;
    const { res, out } = makeRes();
    await termsHandler(makeReq('POST'), res);
    expect(out.status).toBe(200);
    expect(state.inserts).toHaveLength(1);
    expect(state.stamps).toHaveLength(0);
  });

  it('ignores the attestation from an account that does not owe it', async () => {
    state.user = INVITED;
    const { res } = makeRes();
    await termsHandler(makeReq('POST', { ageConfirmed: true }), res);
    expect(state.stamps).toHaveLength(0);
    expect(state.inserts).toHaveLength(1);
  });
});

describe('GET /api/profile — ageConfirmationRequired (R16)', () => {
  const get = async () => {
    const { res, out } = makeRes();
    await profileHandler(makeReq('GET'), res);
    expect(out.status).toBe(200);
    return out.body as Record<string, unknown>;
  };

  it('is true for a Google-born account, false for invited and stamped ones', async () => {
    expect((await get()).ageConfirmationRequired).toBe(true);
    state.user = INVITED;
    expect((await get()).ageConfirmationRequired).toBe(false);
    state.user = STAMPED;
    expect((await get()).ageConfirmationRequired).toBe(false);
  });

  it('is left out, not guessed, when the account cannot be read', async () => {
    state.readError = { message: 'gone' };
    expect(await get()).not.toHaveProperty('ageConfirmationRequired');
    state.readError = null;
    state.readThrows = true;
    expect(await get()).not.toHaveProperty('ageConfirmationRequired');
  });
});
