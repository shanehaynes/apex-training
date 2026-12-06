import { describe, it, expect, afterEach, vi } from 'vitest';

// R14 (docs/specs/google-passkey-signin): the browser client stays on the
// implicit flow, so a Google return lands as `#access_token=…`, never as a
// PKCE `?code=` that lib/auth/landing.ts would hand to the iOS app. Pinned on
// the client the app really builds, through the URL it would leave for.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('supabaseClient — Google OAuth', () => {
  it('builds an implicit-flow authorize URL for Google with the redirect asked for', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://oauth.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-oauth');
    const sb = (await import('../supabaseClient')).supabase!;
    expect((sb.auth as unknown as { flowType: string }).flowType).toBe('implicit');

    const { data, error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: 'https://apex-training.app', skipBrowserRedirect: true },
    });
    expect(error).toBeNull();
    const url = new URL(data.url!);
    expect(url.origin + url.pathname).toBe('https://oauth.supabase.co/auth/v1/authorize');
    expect(url.searchParams.get('provider')).toBe('google');
    expect(url.searchParams.get('redirect_to')).toBe('https://apex-training.app');
    // PKCE would add a challenge, and the return would be a ?code=.
    expect(url.searchParams.has('code_challenge')).toBe(false);
  });
});
