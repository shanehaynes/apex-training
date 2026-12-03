// The sentences a failed passkey ceremony gets (R4), from the error
// supabase-js hands back: a WebAuthnError for the browser's half, an
// AuthApiError for GoTrue's, an AuthRetryableFetchError for the network.
//
// A NotAllowedError gets nothing. Browsers report a cancel and "no passkey for
// this site here" as the same error, deliberately (so a page cannot probe
// which accounts a device holds), and their own sheet has already told the
// athlete which it was. An Apex error on top would be noise at best, and at
// worst would tell someone who chose to cancel that something broke.
//
// An aborted ceremony is silent too: supabase-js aborts the previous request
// when a new one starts, so the only way to see one is a second tap.

export interface PasskeyFailure {
  name?: string;
  code?: string;
  status?: number;
}

/** The athlete stopped it, or the browser's sheet already explained. */
function isSilent(error: PasskeyFailure): boolean {
  return error.name === 'NotAllowedError' || error.name === 'AbortError' || error.code === 'ERROR_CEREMONY_ABORTED';
}

function isNetwork(error: PasskeyFailure): boolean {
  return error.name === 'AuthRetryableFetchError';
}

/** Sign in: null for a silent outcome, else a sentence that points to the password form. */
export function passkeySignInMessage(error: PasskeyFailure): string | null {
  if (isSilent(error)) return null;
  if (isNetwork(error)) return 'Could not reach Apex. Check your connection, or sign in with your email and password.';
  if (error.code === 'webauthn_challenge_expired') {
    return 'The passkey request timed out. Try again, or sign in with your email and password.';
  }
  return 'That passkey could not sign you in. Try again, or sign in with your email and password.';
}

/** Add a passkey: null for a silent outcome, else a sentence. */
export function passkeyAddMessage(error: PasskeyFailure): string | null {
  if (isSilent(error)) return null;
  if (isNetwork(error)) return 'Could not reach Apex. Check your connection and try again.';
  if (error.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') {
    return 'This device already has a passkey for your account.';
  }
  if (error.code === 'webauthn_challenge_expired') return 'The passkey request timed out. Try again.';
  return 'The passkey could not be added. Try again.';
}
