import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// R16 (docs/specs/google-passkey-signin): the 18+ refusal of a terms
// acceptance is answered by the gate's own box and sentence, so it raises no
// "Recording acceptance failed" toast. Every other failure still toasts.

vi.mock('../supabaseClient', () => ({ supabase: null }));
vi.mock('../notify', () => ({ notify: vi.fn() }));

const { acceptTerms, ApiError, isAgeConfirmationRefusal } = await import('../api');
const { notify } = await import('../notify');

function answer(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));
}

beforeEach(() => {
  vi.mocked(notify).mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('acceptTerms', () => {
  it('raises no toast for the 400 age-confirmation-required, and still throws it', async () => {
    answer(400, { error: 'age-confirmation-required' });
    const err = await acceptTerms().catch(e => e);
    expect(isAgeConfirmationRefusal(err)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('toasts any other failure, a 400 with another body included', async () => {
    for (const [status, body] of [[400, { error: 'something-else' }], [500, 'boom'], [403, { error: 'age-confirmation-required' }]] as const) {
      vi.mocked(notify).mockClear();
      answer(status, body);
      const err = await acceptTerms().catch(e => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(notify, `${status} ${JSON.stringify(body)}`).toHaveBeenCalledWith('Recording acceptance failed');
    }
  });

  it('toasts a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await expect(acceptTerms()).rejects.toBeInstanceOf(ApiError);
    expect(notify).toHaveBeenCalledWith('Recording acceptance failed');
  });

  it('sends the attestation only when asked', async () => {
    answer(200, { accepted: null, current: true });
    await acceptTerms({ ageConfirmed: true });
    expect(vi.mocked(fetch).mock.calls[0][1]?.body).toBe('{"ageConfirmed":true}');
    answer(200, { accepted: null, current: true });
    await acceptTerms();
    expect(vi.mocked(fetch).mock.calls[0][1]?.body).toBeUndefined();
  });
});
