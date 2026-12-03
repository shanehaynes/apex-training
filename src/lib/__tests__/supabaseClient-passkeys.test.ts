import { describe, it, expect, afterEach, vi } from 'vitest';

// The browser client's passkey surface (R4, R5). The spec assumed an
// `experimental: { passkey: true }` opt-in; supabase-js 2.119 ignores that
// flag and enables the API by default, so this pins what the app calls on
// the client it really builds, and that the call reaches GoTrue's endpoint.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function client() {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://passkeys.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-passkeys');
  return (await import('../supabaseClient')).supabase!;
}

describe('supabaseClient — passkeys', () => {
  it('exposes sign-in, registration and the list/rename/remove calls', async () => {
    const sb = await client();
    expect(typeof sb.auth.signInWithPasskey).toBe('function');
    expect(typeof sb.auth.registerPasskey).toBe('function');
    expect(typeof sb.auth.passkey.list).toBe('function');
    expect(typeof sb.auth.passkey.update).toBe('function');
    expect(typeof sb.auth.passkey.delete).toBe('function');
  });

  it('starts a sign-in at GoTrue\'s passkey options endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 400, error_code: 'validation_failed', msg: 'no' }), {
      status: 400, headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const sb = await client();
    const { error } = await sb.auth.passkey.startAuthentication();
    expect(error).not.toBeNull();
    const urls = fetchMock.mock.calls.map(c => String((c as unknown[])[0]));
    expect(urls).toContain('https://passkeys.supabase.co/auth/v1/passkeys/authentication/options');
  });
});
