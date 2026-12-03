import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { useAuth } from '../../context/auth';
import '../../styles/auth-providers.css';

// The sign-in options that are not the email form: an "or" divider, then one
// secondary button per option GoTrue has switched on (AuthContext's
// authSettings). Nothing renders until one is on, so a deploy shows nothing
// new until the dashboard toggle does (docs/specs/google-passkey-signin).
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

export default function ProviderButtons({ mode }: Props) {
  const { passkeysOffered, signInWithPasskey } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const showPasskey = mode === 'signIn' && passkeysOffered;
  if (!showPasskey) return null;

  const runPasskey = async () => {
    setBusy(true);
    setError(null);
    // Null on success (the auth listener takes over) and on a cancel (R4).
    setError(await signInWithPasskey());
    setBusy(false);
  };

  return (
    <div className="auth-providers">
      <div className="auth-divider" role="separator">or</div>
      <button
        type="button"
        className="auth-provider"
        onClick={runPasskey}
        disabled={busy}
        data-testid="signin-passkey"
      >
        <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />
        {busy ? 'Waiting for your passkey…' : 'Sign in with a passkey'}
      </button>
      {error && <p className="auth-error" data-testid="passkey-error">{error}</p>}
    </div>
  );
}
