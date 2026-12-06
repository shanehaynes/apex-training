// Did this tab just leave for Google? (docs/specs/google-passkey-signin, R17)
//
// Google's declined consent screen comes back from GoTrue as a bare
// `#error=access_denied`, with no error_code and no description, so the URL
// alone cannot say it was Google. The tab marks the start of a Google sign-in
// in sessionStorage (per tab, gone when the tab closes) and the landing takes
// the mark once, so a later bare access_denied is never read as a Google cancel.

const KEY = 'apex:google-signin-started';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function sessionStore(): Store | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function markGoogleStart(store: Store | null = sessionStore()): void {
  try {
    store?.setItem(KEY, '1');
  } catch {
    /* storage refused: the cancel reads as a generic failure, nothing worse */
  }
}

/** True once per mark: reading it clears it. */
export function takeGoogleStart(store: Store | null = sessionStore()): boolean {
  try {
    const started = store?.getItem(KEY) === '1';
    store?.removeItem(KEY);
    return started;
  } catch {
    return false;
  }
}
