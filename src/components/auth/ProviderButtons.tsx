import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { useAuth } from '../../context/auth';
import { takeGoogleStart } from '../../lib/auth/googleReturn';
import '../../styles/auth-providers.css';

// The sign-in options that are not the email form: an "or" divider, then one
// secondary button per option GoTrue has switched on (AuthContext's
// authSettings). Nothing renders until one is on, so a deploy shows nothing
// new until the dashboard toggle does (docs/specs/google-passkey-signin).
//
// Google (R14) shows in Sign in mode when GoTrue has the provider on, and in
// Create account mode only when sign-ups are open too: with them closed, a
// Google identity with no account is refused, so offering it there would
// promise an account it cannot make. Its mark is Google's own multicolour
// "G", unmodified, as Google's branding rules require, on the same secondary
// surface as the passkey button: the only colours on the card that are not
// Apex's (auth-providers-css.test.ts pins that they live in this SVG alone).
//
// The passkey button is Sign in only. A passkey signs in to an account that
// already exists; offering it on Create account would promise something it
// cannot do. It stays below the form, never above: email and password is the
// floor (Mission I), and this is a shortcut beside it, not a replacement.
//
// Its own error line, not the form's: the two are different submits, and a
// passkey failure must not erase a password error the athlete is reading.

interface Props {
  mode: 'signIn' | 'create';
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

export default function ProviderButtons({ mode }: Props) {
  const { authSettings, passkeysOffered, signInWithPasskey, signInWithGoogle } = useAuth();
  const [busy, setBusy] = useState<'passkey' | 'google' | null>(null);
  const [error, setError] = useState<{ from: 'passkey' | 'google'; text: string } | null>(null);

  // Back from Google's page restores this one from the back/forward cache,
  // state and all: the Google button would stay busy and both buttons
  // disabled. Nothing happened, so the card goes back to rest, and the tab's
  // Google-start mark goes too, or a later bare refusal would read as a
  // Google cancel (googleReturn.ts).
  useEffect(() => {
    if (busy !== 'google') return;
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      takeGoogleStart();
      setBusy(null);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [busy]);

  const showPasskey = mode === 'signIn' && passkeysOffered;
  const showGoogle = authSettings.google && (mode === 'signIn' || authSettings.signupOpen);
  if (!showPasskey && !showGoogle) return null;

  const runPasskey = async () => {
    setBusy('passkey');
    setError(null);
    // Null on success (the auth listener takes over) and on a cancel (R4).
    const text = await signInWithPasskey();
    setError(text ? { from: 'passkey', text } : null);
    setBusy(null);
  };

  // On success the page is leaving for Google, so the button stays busy.
  const runGoogle = async () => {
    setBusy('google');
    setError(null);
    const text = await signInWithGoogle();
    if (text) {
      setError({ from: 'google', text });
      setBusy(null);
    }
  };

  return (
    <div className="auth-providers">
      <div className="auth-divider" role="separator">or</div>
      {showPasskey && (
        <button
          type="button"
          className="auth-provider"
          onClick={runPasskey}
          disabled={busy !== null}
          data-testid="signin-passkey"
        >
          <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />
          {busy === 'passkey' ? 'Waiting for your passkey…' : 'Sign in with a passkey'}
        </button>
      )}
      {showGoogle && (
        <button
          type="button"
          className="auth-provider"
          onClick={runGoogle}
          disabled={busy !== null}
          data-testid="signin-google"
        >
          <GoogleMark />
          Continue with Google
        </button>
      )}
      {error && <p className="auth-error" data-testid={`${error.from}-error`}>{error.text}</p>}
    </div>
  );
}
