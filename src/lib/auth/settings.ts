// GoTrue's public auth settings (GET /auth/v1/settings, anon key): which
// sign-in options the project has switched on. The dashboard toggle is the
// go-live for each one (docs/specs/google-passkey-signin, R1), so the code can
// ship with nothing visible until Shane turns a provider on.
//
// Fail closed: anything short of a 200 with the field set to exactly `true`
// (or, for sign-up, exactly `false`) reads as off. Email and password never
// depend on this read; a failed one only hides the extra buttons.

export interface AuthSettings {
  /** `external.google`: the Google provider is enabled. */
  google: boolean;
  /** `passkeys_enabled`: GoTrue answers the passkey endpoints. */
  passkeys: boolean;
  /** `disable_signup` is false: a new identity may create an account. */
  signupOpen: boolean;
}

export const NO_PROVIDERS: AuthSettings = Object.freeze({ google: false, passkeys: false, signupOpen: false });

export function parseAuthSettings(body: unknown): AuthSettings {
  if (body === null || typeof body !== 'object') return NO_PROVIDERS;
  const b = body as { external?: unknown; passkeys_enabled?: unknown; disable_signup?: unknown };
  const external = b.external !== null && typeof b.external === 'object' ? b.external as { google?: unknown } : {};
  return {
    google: external.google === true,
    passkeys: b.passkeys_enabled === true,
    signupOpen: b.disable_signup === false,
  };
}

export async function fetchAuthSettings(
  url: string,
  anonKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AuthSettings> {
  try {
    const res = await fetchImpl(`${url}/auth/v1/settings`, { headers: { apikey: anonKey } });
    if (!res.ok) return NO_PROVIDERS;
    return parseAuthSettings(await res.json());
  } catch {
    return NO_PROVIDERS;
  }
}

/**
 * One read per page load, whoever asks first. A failure is cached too: the
 * answer would not change within the load, and retrying on every render would
 * turn an outage into a request storm.
 */
export function authSettingsLoader(
  url: string | undefined,
  anonKey: string | undefined,
  fetchImpl?: typeof fetch,
): () => Promise<AuthSettings> {
  let pending: Promise<AuthSettings> | null = null;
  return () => {
    if (!url || !anonKey) return Promise.resolve(NO_PROVIDERS);
    pending ??= fetchAuthSettings(url, anonKey, fetchImpl);
    return pending;
  };
}

export const loadAuthSettings = authSettingsLoader(
  import.meta.env.VITE_SUPABASE_URL as string | undefined,
  import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined,
);
