// Why an invite or password-reset link can dump someone on the sign-in card.
//
// GoTrue verifies the token server-side and then redirects to the app. A
// refusal arrives as the *absence* of a session plus an error in the URL
// fragment:
//
//   /#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired
//
// Without this the visitor sees an ordinary sign-in screen and no reason at
// all — and the one thing they reach for next, "Create account", is closed
// (accounts are invite-only), so they end up told their invitation does not
// exist. Invite tokens are single-use and expire, so this is the ordinary
// failure of a link clicked twice, not an exotic one.

/** A refusal carried back from GoTrue on an invite/recovery link. */
export interface AuthLinkError {
  /** GoTrue's machine-readable code, e.g. `otp_expired`. Absent on old links. */
  code: string | null;
  /** What the visitor is shown. */
  message: string;
}

// GoTrue's own wording ("Email link is invalid or has expired") states the
// problem but not the way out, which is the half that matters here.
const EXPIRED_MESSAGE = 'That invite, confirmation or reset link has expired, or it has already been used. '
  + 'Ask for a fresh invite or create your account again — or, if you already set a password, sign in below.';

// A Google return GoTrue refused (docs/specs/google-passkey-signin, R17).
// GoTrue sends error=access_denied for all of them, so the sentence is chosen
// from error_code and error_description: signups closed (signup_disabled),
// the Before User Created hook's refusal (its message, phase61_signup_hook),
// and Google's own consent screen declined, which carries neither. That last
// shape is also what any bare access_denied would look like, so it is read as
// a Google cancel only when this tab started a Google sign-in (`afterGoogle`).

/** The hook's refusal, word for word (supabase/migrations/phase61_signup_hook.sql). */
export const HOOK_REFUSAL_MESSAGE = 'Accounts are created at apex-training.app.';

const GOOGLE_SIGNUPS_CLOSED = 'No Apex account uses that Google address, and new accounts cannot be created with Google right now. '
  + 'Sign in with your email and password, or create an account with your email.';
const GOOGLE_REFUSED = 'Apex could not create an account from that Google sign-in. '
  + 'Create one with your email instead, or sign in if you already have an account.';
const GOOGLE_CANCELLED = 'Google sign-in was cancelled, so nothing changed. Try again, or sign in with your email.';

export function isHookRefusal(message: string | null | undefined): boolean {
  return (message ?? '').trim() === HOOK_REFUSAL_MESSAGE;
}

function oauthRefusal(error: string | null, code: string | null, description: string | null, afterGoogle: boolean): string | null {
  if (isHookRefusal(description)) return GOOGLE_REFUSED;
  if (code === 'signup_disabled' || /signups? not allowed/i.test(description ?? '')) return GOOGLE_SIGNUPS_CLOSED;
  if (afterGoogle && error === 'access_denied' && !code && !description) return GOOGLE_CANCELLED;
  return null;
}

/** True for the codes that mean "the link is spent", however GoTrue spells it. */
function isSpentLink(code: string | null, description: string | null): boolean {
  if (code === 'otp_expired') return true;
  // Links mailed before error_code existed carry only the description.
  return !code && /expired|invalid/i.test(description ?? '');
}

/**
 * The link failure encoded in a landing URL, or null if there isn't one.
 *
 * Reads the fragment first (the implicit flow GoTrue uses for us) and falls
 * back to the query string, which is where a PKCE-configured project would
 * put the same fields. Both are the browser's raw `location.hash` /
 * `location.search`, leading `#`/`?` optional.
 */
export function parseAuthLinkError(hash: string, search = '', { afterGoogle = false } = {}): AuthLinkError | null {
  const fromHash = readError(hash.replace(/^#/, ''), afterGoogle);
  return fromHash ?? readError(search.replace(/^\?/, ''), afterGoogle);
}

function readError(query: string, afterGoogle: boolean): AuthLinkError | null {
  const params = new URLSearchParams(query);
  const code = params.get('error_code');
  const description = params.get('error_description');
  const error = params.get('error');
  if (!code && !description && !error) return null;

  const refusal = oauthRefusal(error, code, description, afterGoogle);
  if (refusal) return { code: code ?? null, message: refusal };
  if (isSpentLink(code, description)) return { code: code ?? null, message: EXPIRED_MESSAGE };
  // Anything else: GoTrue's description is the most specific thing we have.
  return { code: code ?? null, message: description || `Sign-in link failed: ${error}` };
}

/**
 * The words for GoTrue refusing a direct sign-up (AuthContext.signUp's
 * no-Turnstile path): sign-ups switched off, or the hook's refusal once they
 * are on (R19). Both mean the same thing to a visitor. Anything else passes
 * through as GoTrue wrote it.
 */
export function signUpRefusalMessage(message: string): string {
  return /signups? not allowed/i.test(message) || isHookRefusal(message)
    ? 'Accounts are created by invitation — check your inbox for an invite link.'
    : message;
}
