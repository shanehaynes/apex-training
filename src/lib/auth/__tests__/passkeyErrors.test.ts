import { describe, it, expect } from 'vitest';
import { AuthApiError, AuthRetryableFetchError, AuthUnknownError } from '@supabase/supabase-js';
import { passkeyAddMessage, passkeySignInMessage } from '../passkeyErrors';

// The shapes supabase-js 2.119 actually returns: identifyAuthenticationError
// wraps a DOMException in a WebAuthnError that takes the DOMException's name.
const webAuthn = (name: string, code = 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY') => ({ name, code });

describe('passkeySignInMessage', () => {
  it('stays silent on NotAllowedError: a cancel and "no passkey here" look alike', () => {
    expect(passkeySignInMessage(webAuthn('NotAllowedError'))).toBeNull();
  });

  it('stays silent on an aborted ceremony', () => {
    expect(passkeySignInMessage(webAuthn('AbortError', 'ERROR_CEREMONY_ABORTED'))).toBeNull();
  });

  it('points a refused verification to the password form', () => {
    const msg = passkeySignInMessage(new AuthApiError('Passkey verification failed', 400, 'validation_failed'));
    expect(msg).toMatch(/could not sign you in/);
    expect(msg).toMatch(/email and password/);
  });

  it('names an expired challenge', () => {
    const msg = passkeySignInMessage(new AuthApiError('expired', 400, 'webauthn_challenge_expired'));
    expect(msg).toMatch(/timed out/);
    expect(msg).toMatch(/email and password/);
  });

  it('names the network', () => {
    expect(passkeySignInMessage(new AuthRetryableFetchError('Failed to fetch', 0))).toMatch(/Could not reach Apex/);
  });

  it('gives anything else the general sentence, never the raw message', () => {
    const msg = passkeySignInMessage(new AuthUnknownError('Browser does not support WebAuthn', null));
    expect(msg).not.toMatch(/WebAuthn/);
    expect(msg).toMatch(/email and password/);
  });
});

describe('passkeyAddMessage', () => {
  it('stays silent on a cancel', () => {
    expect(passkeyAddMessage(webAuthn('NotAllowedError'))).toBeNull();
  });

  it('says when this device already holds one', () => {
    expect(passkeyAddMessage(webAuthn('InvalidStateError', 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED')))
      .toBe('This device already has a passkey for your account.');
  });

  it('names the network, and otherwise says it was not added', () => {
    expect(passkeyAddMessage(new AuthRetryableFetchError('Failed to fetch', 0))).toMatch(/Could not reach Apex/);
    expect(passkeyAddMessage(new AuthApiError('nope', 422, 'validation_failed'))).toBe('The passkey could not be added. Try again.');
  });
});
