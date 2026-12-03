import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import handler from '../_lib/handlers/account';
import { getSupabaseAdmin } from '../_lib/supabaseAdmin';

// R6: the export lists the athlete's passkeys — named fields, no key material
// — and says so when it cannot read them instead of claiming there are none.
// The table export itself is account.test.ts's; every table here is empty.

vi.mock('../_lib/supabaseAdmin.js', () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock('../_lib/auth.js', () => ({ requireUser: vi.fn(async () => USER_ID) }));
vi.mock('../_lib/rateLimit.js', () => ({ enforceRateLimit: vi.fn(async () => true) }));

const USER_ID = '6f1d3a2e-0000-4000-8000-00000000c0de';
const mockedAdmin = vi.mocked(getSupabaseAdmin);

/** What GoTrue's admin list answers: more than the export may carry. */
const GOTRUE_ROWS = [
  {
    id: 'a1b2c3d4-0000-4000-8000-000000000001', friendly_name: 'iCloud Keychain',
    created_at: '2026-12-01T10:00:00Z', last_used_at: '2026-12-02T07:30:00Z',
    public_key: 'pQECAyYgASFYIK…', credential_id: 'Y3JlZC0x', sign_count: 4, aaguid: 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd',
  },
  { id: 'a1b2c3d4-0000-4000-8000-000000000002', friendly_name: 'Chrome on Mac', created_at: '2026-12-02T09:00:00Z' },
];

type ListAnswer = { data: unknown; error: { message: string } | null } | Error;

function makeAdmin(list: ListAnswer) {
  const listPasskeys = vi.fn(async ({ userId }: { userId: string }) => {
    expect(userId).toBe(USER_ID);
    if (list instanceof Error) throw list;
    return list;
  });
  const empty = { data: [], error: null };
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'gt', 'or', 'order']) chain[m] = () => chain;
  chain.limit = async () => empty;
  chain.maybeSingle = async () => ({ data: null, error: null });
  const admin = {
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { id: USER_ID, email: 'a@example.com', created_at: '2026-11-01T00:00:00Z' } }, error: null }),
        passkey: { listPasskeys },
      },
    },
    from: () => chain,
  };
  return { admin: admin as unknown as NonNullable<ReturnType<typeof getSupabaseAdmin>>, listPasskeys };
}

function makeRes() {
  let code: number | null = null;
  const written: Buffer[] = [];
  let payload: unknown;
  const res = {
    status(c: number) { code = c; return res; },
    send(b: unknown) { payload = b; return res; },
    json(b: unknown) { payload = b; return res; },
    write(chunk: string | Buffer) { written.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return true; },
    end() { if (written.length) payload = Buffer.concat(written).toString('utf8'); return res; },
    setHeader() { return res; },
  } as unknown as VercelResponse;
  return { res, status: () => code, json: () => JSON.parse(payload as string) as Record<string, unknown> };
}

const GET = { method: 'GET', headers: {}, query: {} } as unknown as VercelRequest;

beforeEach(() => {
  mockedAdmin.mockReset();
  vi.restoreAllMocks();
});

describe('GET /api/account — passkeys', () => {
  it('lists each passkey with exactly id, name, created and last used', async () => {
    const { admin, listPasskeys } = makeAdmin({ data: GOTRUE_ROWS, error: null });
    mockedAdmin.mockReturnValue(admin);
    const { res, status, json } = makeRes();
    await handler(GET, res);

    expect(status()).toBe(200);
    expect(listPasskeys).toHaveBeenCalledTimes(1);
    const body = json();
    expect(body.passkeys).toEqual([
      { id: GOTRUE_ROWS[0].id, friendly_name: 'iCloud Keychain', created_at: '2026-12-01T10:00:00Z', last_used_at: '2026-12-02T07:30:00Z' },
      { id: GOTRUE_ROWS[1].id, friendly_name: 'Chrome on Mac', created_at: '2026-12-02T09:00:00Z', last_used_at: null },
    ]);
    expect(body).not.toHaveProperty('passkeysUnavailable');
    // No key material anywhere in the download.
    const raw = JSON.stringify(body);
    for (const secret of ['pQECAyYgASFYIK', 'Y3JlZC0x', 'sign_count', 'aaguid']) expect(raw).not.toContain(secret);
    expect(Object.keys(body.notes as object)).toContain('passkeys');
  });

  it('an athlete with none gets an empty list, not "unavailable"', async () => {
    mockedAdmin.mockReturnValue(makeAdmin({ data: [], error: null }).admin);
    const { res, status, json } = makeRes();
    await handler(GET, res);
    expect(status()).toBe(200);
    expect(json().passkeys).toEqual([]);
    expect(json()).not.toHaveProperty('passkeysUnavailable');
  });

  it.each([
    ['an error answer', { data: null, error: { message: 'passkeys not enabled' } }],
    ['a thrown call', new Error('Expected parameter to be UUID but is not')],
    ['a body that is not a list', { data: { id: 'x' }, error: null }],
  ])('says the list is unavailable on %s, and still exports', async (_name, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockedAdmin.mockReturnValue(makeAdmin(answer as ListAnswer).admin);
    const { res, status, json } = makeRes();
    await handler(GET, res);
    expect(status()).toBe(200);
    expect(json().passkeys).toBeNull();
    expect(json().passkeysUnavailable).toBe(true);
    expect(json().account).toMatchObject({ email: 'a@example.com' });
  });
});
