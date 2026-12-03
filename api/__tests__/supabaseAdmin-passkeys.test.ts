import { describe, it, expect, afterEach, vi } from 'vitest';
import { getSupabaseAdmin } from '../_lib/supabaseAdmin';

// R6: the export's passkey list must be real, not a silent empty array. The
// spec assumed the service-role client had to opt into supabase-js's
// experimental passkey API. In the pinned 2.119 the flag is deprecated and
// ignored (ExperimentalFeatureFlags.passkey: "Passkeys are enabled by
// default"), so the proof is the call itself: with no option set, the admin
// list reaches GoTrue's endpoint and returns what it answers.

const original = {
  url: process.env.VITE_SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
};

afterEach(() => {
  vi.unstubAllGlobals();
  if (original.url === undefined) delete process.env.VITE_SUPABASE_URL;
  else process.env.VITE_SUPABASE_URL = original.url;
  if (original.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = original.key;
});

describe('getSupabaseAdmin — passkeys', () => {
  it('lists a user\'s passkeys from GoTrue\'s admin endpoint', async () => {
    const rows = [{ id: 'pk-1', friendly_name: 'iCloud Keychain', created_at: '2026-12-01T00:00:00Z', last_used_at: null }];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(rows), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    // A URL of its own, so the cached client from another test is not reused
    // with a fetch captured before the stub.
    process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:54399';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-passkeys';

    const admin = getSupabaseAdmin()!;
    const { data, error } = await admin.auth.admin.passkey.listPasskeys({ userId: '8d0c5c1e-0000-4000-8000-000000000001' });

    expect(error).toBeNull();
    expect(data).toEqual(rows);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:54399/auth/v1/admin/users/8d0c5c1e-0000-4000-8000-000000000001/passkeys');
    expect(init.method).toBe('GET');
  });
});
