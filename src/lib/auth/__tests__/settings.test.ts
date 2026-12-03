import { describe, it, expect, vi } from 'vitest';
import { authSettingsLoader, fetchAuthSettings, NO_PROVIDERS, parseAuthSettings } from '../settings';

// GoTrue's real document, as the local stack (v2.196) answers it.
const LOCAL = {
  external: { anonymous_users: false, apple: false, google: false, email: true, phone: false },
  disable_signup: false,
  mailer_autoconfirm: true,
  phone_autoconfirm: true,
  sms_provider: '',
  saml_enabled: false,
  passkeys_enabled: false,
};

const ok = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

describe('auth settings', () => {
  it('reads each switch when it is on', async () => {
    const fetchImpl = ok({ ...LOCAL, external: { ...LOCAL.external, google: true }, passkeys_enabled: true });
    const settings = await fetchAuthSettings('https://x.supabase.co', 'anon', fetchImpl as typeof fetch);
    expect(settings).toEqual({ google: true, passkeys: true, signupOpen: true });
    expect(fetchImpl).toHaveBeenCalledWith('https://x.supabase.co/auth/v1/settings', { headers: { apikey: 'anon' } });
  });

  it('reads each switch when it is off', async () => {
    const settings = await fetchAuthSettings('u', 'k', ok({ ...LOCAL, disable_signup: true }) as typeof fetch);
    expect(settings).toEqual({ google: false, passkeys: false, signupOpen: false });
  });

  it('hides everything on a non-200 answer', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ...LOCAL, passkeys_enabled: true }), { status: 401 }));
    expect(await fetchAuthSettings('u', 'k', fetchImpl as typeof fetch)).toEqual(NO_PROVIDERS);
  });

  it('hides everything when the fetch throws', async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    expect(await fetchAuthSettings('u', 'k', fetchImpl as typeof fetch)).toEqual(NO_PROVIDERS);
  });

  it('hides everything on a body that is not JSON', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>', { status: 200 }));
    expect(await fetchAuthSettings('u', 'k', fetchImpl as typeof fetch)).toEqual(NO_PROVIDERS);
  });

  it('counts only exact booleans: a string or a missing field is off', () => {
    expect(parseAuthSettings({ external: { google: 'true' }, passkeys_enabled: 1 })).toEqual(NO_PROVIDERS);
    // No disable_signup at all is not "sign-up open".
    expect(parseAuthSettings({}).signupOpen).toBe(false);
    expect(parseAuthSettings(null)).toEqual(NO_PROVIDERS);
    expect(parseAuthSettings({ external: null })).toEqual(NO_PROVIDERS);
  });

  it('reads once per load, failure included', async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError('offline'); });
    const load = authSettingsLoader('u', 'k', fetchImpl as typeof fetch);
    await load();
    await load();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const good = ok({ ...LOCAL, passkeys_enabled: true });
    const loadGood = authSettingsLoader('u', 'k', good as typeof fetch);
    const [a, b] = await Promise.all([loadGood(), loadGood()]);
    expect(a.passkeys && b.passkeys).toBe(true);
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('never fetches without a project to ask', async () => {
    const fetchImpl = vi.fn();
    expect(await authSettingsLoader(undefined, 'k', fetchImpl as typeof fetch)()).toEqual(NO_PROVIDERS);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
