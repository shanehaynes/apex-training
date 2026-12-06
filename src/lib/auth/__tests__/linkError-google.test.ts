import { describe, it, expect } from 'vitest';
import { HOOK_REFUSAL_MESSAGE, parseAuthLinkError, signUpRefusalMessage } from '../linkError';

// R17 (docs/specs/google-passkey-signin): a refused or cancelled Google return
// gets its own sentence, never the "invite link expired" one. The fragments
// are GoTrue's own shapes (internal/api/external.go, redirectErrors and
// getErrorQueryString at master, 2026-12-02): url.Values.Encode sorts the
// keys, drops an empty description, and always appends `sb=`.

const SIGNUPS_CLOSED = '#error=access_denied&error_code=signup_disabled'
  + '&error_description=Signups+not+allowed+for+this+instance&sb=';
// The hook's 403 as the local stack's GoTrue (v2.196) reports it: error_code
// "unknown" and the hook's message. Should it reach the redirect as a plain
// error instead, GoTrue's default branch sends server_error and the message.
const HOOK_REFUSED = `#error=access_denied&error_code=unknown&error_description=${encodeURIComponent(HOOK_REFUSAL_MESSAGE)}&sb=`;
const HOOK_REFUSED_PLAIN = `#error=server_error&error_description=${encodeURIComponent(HOOK_REFUSAL_MESSAGE)}&sb=`;
// Google's consent screen declined: Google sends error=access_denied alone,
// GoTrue passes it on as an OAuthError with an empty description.
const CONSENT_DENIED = '#error=access_denied&sb=';

const EXPIRED = /expired, or it has already been used/;

describe('parseAuthLinkError — Google returns (R17)', () => {
  it('says sign-ups are closed for a Google identity with no account', () => {
    const result = parseAuthLinkError(SIGNUPS_CLOSED, '', { afterGoogle: true });
    expect(result?.code).toBe('signup_disabled');
    expect(result?.message).toMatch(/No Apex account uses that Google address/);
    expect(result?.message).not.toMatch(EXPIRED);
    // From the fragment alone: the words do not depend on the tab's mark.
    expect(parseAuthLinkError(SIGNUPS_CLOSED)?.message).toBe(result?.message);
  });

  it('turns the hook\'s refusal into its own sentence, in either shape', () => {
    for (const hash of [HOOK_REFUSED, HOOK_REFUSED_PLAIN]) {
      const message = parseAuthLinkError(hash)?.message;
      expect(message).toMatch(/could not create an account from that Google sign-in/);
      expect(message).not.toMatch(EXPIRED);
      expect(message).not.toBe(HOOK_REFUSAL_MESSAGE);
    }
  });

  it('reads a bare access_denied after a Google start as a cancel', () => {
    const message = parseAuthLinkError(CONSENT_DENIED, '', { afterGoogle: true })?.message;
    expect(message).toBe('Google sign-in was cancelled, so nothing changed. Try again, or sign in with your email.');
  });

  it('does not claim a Google cancel when this tab never left for Google', () => {
    expect(parseAuthLinkError(CONSENT_DENIED)?.message).toBe('Sign-in link failed: access_denied');
  });

  it('gives each case a different sentence', () => {
    const sentences = new Set([
      parseAuthLinkError(SIGNUPS_CLOSED, '', { afterGoogle: true })?.message,
      parseAuthLinkError(HOOK_REFUSED, '', { afterGoogle: true })?.message,
      parseAuthLinkError(CONSENT_DENIED, '', { afterGoogle: true })?.message,
    ]);
    expect(sentences.size).toBe(3);
  });

  it('still reads a spent invite link as expired after a Google start', () => {
    expect(parseAuthLinkError(
      '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=',
      '', { afterGoogle: true },
    )?.message).toMatch(EXPIRED);
  });
});

describe('signUpRefusalMessage — GoTrue refusing a direct sign-up (R19)', () => {
  it('puts the hook\'s refusal and closed sign-ups into the same plain words', () => {
    const invite = 'Accounts are created by invitation — check your inbox for an invite link.';
    expect(signUpRefusalMessage(HOOK_REFUSAL_MESSAGE)).toBe(invite);
    expect(signUpRefusalMessage('Signups not allowed for this instance')).toBe(invite);
  });

  it('passes anything else through', () => {
    expect(signUpRefusalMessage('Password should be at least 6 characters.')).toBe('Password should be at least 6 characters.');
  });
});
