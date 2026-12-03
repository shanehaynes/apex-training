// Where the web offers passkeys: any browser on an Apple OS (Shane,
// 2026-12-02), because that is where iCloud Keychain carries a passkey between
// the Mac, the iPhone and the Apex app. A presentation rule, not a security
// boundary — GoTrue verifies every ceremony whatever the user agent says.
//
// iPadOS asks for desktop sites by default and then reports itself as
// "Macintosh", which this matches on purpose.

const APPLE_OS = /iPhone|iPad|iPod|Macintosh/;

export function isAppleOs(userAgent: string): boolean {
  return APPLE_OS.test(userAgent);
}

/** R3 and R5's rule: an Apple OS, a browser with WebAuthn, and GoTrue's switch on. */
export function offersPasskeys(passkeysEnabled: boolean, win: Window | undefined = globalThis.window): boolean {
  if (!passkeysEnabled || !win) return false;
  const webAuthn = (win as Window & { PublicKeyCredential?: unknown }).PublicKeyCredential;
  return isAppleOs(win.navigator.userAgent) && typeof webAuthn === 'function';
}
