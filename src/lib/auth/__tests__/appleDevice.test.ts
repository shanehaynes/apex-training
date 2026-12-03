import { describe, it, expect } from 'vitest';
import { isAppleOs, offersPasskeys } from '../appleDevice';

const UA = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  // iPadOS requests desktop sites by default and reports itself as a Mac.
  ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  macFirefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  androidChrome: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  empty: '',
};

describe('isAppleOs', () => {
  it.each([
    ['iPhone Safari', UA.iphoneSafari, true],
    ['iPad desktop UA', UA.ipadDesktop, true],
    ['macOS Chrome', UA.macChrome, true],
    ['macOS Firefox', UA.macFirefox, true],
    ['Windows Chrome', UA.windowsChrome, false],
    ['Android Chrome', UA.androidChrome, false],
    ['empty', UA.empty, false],
  ])('%s → %s', (_name, ua, expected) => {
    expect(isAppleOs(ua)).toBe(expected);
  });
});

describe('offersPasskeys', () => {
  const win = (userAgent: string, webauthn = true) => ({
    navigator: { userAgent },
    ...(webauthn ? { PublicKeyCredential: function PublicKeyCredential() {} } : {}),
  }) as unknown as Window;

  it('needs all three: the switch, an Apple OS and WebAuthn', () => {
    expect(offersPasskeys(true, win(UA.macChrome))).toBe(true);
    expect(offersPasskeys(false, win(UA.macChrome))).toBe(false);
    expect(offersPasskeys(true, win(UA.windowsChrome))).toBe(false);
    expect(offersPasskeys(true, win(UA.iphoneSafari, false))).toBe(false);
  });

  it('is off with no window at all', () => {
    expect(offersPasskeys(true, undefined)).toBe(false);
  });
});
