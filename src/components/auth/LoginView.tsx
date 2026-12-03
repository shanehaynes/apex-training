import { useRef, useState } from 'react';
import { useAuth } from '../../context/auth';
import AcceptanceCheckbox from '../legal/AcceptanceCheckbox';
import AgeCheckbox from '../legal/AgeCheckbox';
import OpenInAppButton from './OpenInAppButton';
import ProviderButtons from './ProviderButtons';
import TurnstileWidget, { type TurnstileHandle } from './TurnstileWidget';
import { turnstileSiteKey } from '../../lib/auth/turnstile';

// Email + password sign-in and create-account, one card, one form. A real
// <form> with name/autocomplete attributes is what makes iCloud Keychain /
// Google Password Manager save the login and offer Face ID / Touch ID unlock
// on return visits — don't replace it with div-and-onClick.
//
// With VITE_TURNSTILE_SITE_KEY set, the create side carries a Turnstile
// widget and sign-up is open (through /api/signup): it asks for an email
// only, and the mailed link lands on the set-password screen like an invite
// — a password chosen before the address is proven is one anybody could
// have chosen. Without it, accounts are
// invite-only (dashboard); the create side says so up front and the context
// maps GoTrue's "signups not allowed" into plain words. The two
// primary modes share the email/password fields and differ only in button
// label, password autocomplete, and that one note — a segmented toggle, not
// a second form, keeps the card from growing.
//
// Two errors live here and they are not the same thing. A form error belongs
// to the submit that produced it and dies with the next one. A *link* error
// says why the visitor is looking at this card at all — their invite link was
// spent — so it sits above the toggle and outlives every mode switch. It used
// to seed the form error instead, which meant one tap on "Create account"
// silently erased the only explanation on offer and replaced it with
// "accounts are created by invitation" — the exact loop an expired invite
// puts someone in.
//
// Sign-in options other than email (a passkey, Google) sit below the form, in
// ProviderButtons, and only appear once GoTrue reports them switched on. They
// are a shortcut beside the form, never in place of it: the form above is
// still what every account can use.

type Mode = 'signIn' | 'create' | 'reset' | 'resetSent' | 'confirmSent';

export default function LoginView() {
  const { signIn, signUp, resetPassword, acceptTerms, linkError } = useAuth();
  const [mode, setMode] = useState<Mode>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstile = useRef<TurnstileHandle>(null);
  const siteKey = turnstileSiteKey();
  const needsCaptcha = siteKey !== undefined;
  const asksPassword = mode === 'signIn' || (mode === 'create' && !needsCaptcha);

  const switchTo = (next: Mode) => {
    setMode(next);
    setError(null);
    // Consent is an act per form, not a setting: a second sign-up in the same
    // tab (or the next person on a shared device) starts with both unticked.
    if (next === 'create') {
      setAccepted(false);
      setAgeConfirmed(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);
    const err = await signIn(email, password);
    if (err) setError(err);
    setIsSubmitting(false);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    // Belt and braces alongside the disabled button: a form can still be
    // submitted by pressing Enter in a field, and the button's disabled
    // attribute is one devtools edit away. The server gate is what actually
    // enforces this — see requireUser in api/_lib/auth.ts.
    if (!accepted) {
      setError('Please accept the Terms of Service and Privacy Policy to continue.');
      return;
    }
    if (needsCaptcha && !ageConfirmed) {
      setError('Please confirm you are 18 or older to continue.');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    const result = await signUp(email, password, captchaToken ?? undefined, ageConfirmed);
    // Single-use: a failed attempt needs a fresh token for the retry.
    turnstile.current?.reset();
    if (result.error !== null) {
      setError(result.error);
    } else if (result.pendingConfirmation) {
      // No session yet (email confirmations on), so there is no JWT to write
      // the acceptance with. The record lands on first sign-in instead, via
      // the gate modal — the alternative would be an unauthenticated write
      // to the ledger, which is worth less than no record at all.
      setMode('confirmSent');
    } else {
      // A session landed: record the acceptance now, while the click that
      // produced it is the thing being recorded.
      await acceptTerms();
    }
    setIsSubmitting(false);
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);
    const err = await resetPassword(email);
    if (err) setError(err);
    else setMode('resetSent');
    setIsSubmitting(false);
  };

  const isCreate = mode === 'create';
  const submitHandler = isCreate ? handleCreate : mode === 'signIn' ? handleSignIn : handleReset;
  const submitLabel = isCreate
    ? (isSubmitting ? 'Creating…' : 'Create account')
    : mode === 'signIn'
      ? (isSubmitting ? 'Signing in…' : 'Sign in')
      : (isSubmitting ? 'Sending…' : 'Send reset link');

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-brand">
          <span className="top-nav__logo">APEX</span>
          <span className="top-nav__sub">Training</span>
        </div>

        {linkError && mode !== 'resetSent' && mode !== 'confirmSent' && (
          <p className="auth-banner" data-testid="auth-link-error">{linkError.message}</p>
        )}

        {/* A `?code=` landing is a PKCE reset the iOS app requested; only the
            app can exchange it, so the card offers the hand-off (D-020). */}
        <OpenInAppButton />

        {(mode === 'signIn' || mode === 'create') && (
          <div className="auth-toggle" role="group" aria-label="Sign in or create account">
            <button
              type="button"
              className="auth-toggle__option"
              aria-pressed={mode === 'signIn'}
              onClick={() => switchTo('signIn')}
            >
              Sign in
            </button>
            <button
              type="button"
              className="auth-toggle__option"
              aria-pressed={mode === 'create'}
              onClick={() => switchTo('create')}
            >
              Create account
            </button>
          </div>
        )}

        {mode === 'resetSent' ? (
          <>
            <p className="auth-note">
              If an account exists for {email}, a password reset link is on its way.
              The link expires in 24 hours.
            </p>
            <button type="button" className="auth-link" onClick={() => switchTo('signIn')}>
              Back to sign in
            </button>
          </>
        ) : mode === 'confirmSent' ? (
          <>
            <p className="auth-note">
              Check {email} for a confirmation link to finish creating your account.
            </p>
            <button type="button" className="auth-link" onClick={() => switchTo('signIn')}>
              Back to sign in
            </button>
          </>
        ) : (
          <form className="auth-form" onSubmit={submitHandler}>
            {isCreate && (
              <p className="auth-hint">
                {needsCaptcha
                  ? "We'll email you a link to choose your password."
                  : 'Account creation is invite only.'}
              </p>
            )}

            <label className="auth-field">
              <span className="auth-field__label">Email</span>
              <input
                type="email"
                name="email"
                autoComplete={isCreate ? 'username' : 'email'}
                inputMode="email"
                required
                value={email}
                onChange={e => setEmail(e.target.value)}
                className="auth-input"
              />
            </label>

            {asksPassword && (
              <label className="auth-field">
                <span className="auth-field__label">Password</span>
                <input
                  // Keyed so the browser treats create/sign-in as different
                  // fields: "new-password" is what prompts the password
                  // manager to generate one instead of autofilling a saved one.
                  key={isCreate ? 'new' : 'current'}
                  type="password"
                  name="password"
                  autoComplete={isCreate ? 'new-password' : 'current-password'}
                  required
                  minLength={isCreate ? 8 : undefined}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  className="auth-input"
                />
              </label>
            )}

            {isCreate && (
              <AcceptanceCheckbox
                id="accept-legal-signup"
                checked={accepted}
                onChange={setAccepted}
                disabled={isSubmitting}
              />
            )}

            {isCreate && needsCaptcha && (
              <AgeCheckbox checked={ageConfirmed} onChange={setAgeConfirmed} disabled={isSubmitting} />
            )}

            {isCreate && siteKey && (
              <TurnstileWidget ref={turnstile} siteKey={siteKey} onToken={setCaptchaToken} />
            )}

            {error && <p className="auth-error">{error}</p>}

            <button
              type="submit"
              className="auth-submit"
              disabled={isSubmitting || (isCreate && (!accepted || (needsCaptcha && (!ageConfirmed || !captchaToken))))}
            >
              {submitLabel}
            </button>

            {mode === 'signIn' && (
              <button type="button" className="auth-link" onClick={() => switchTo('reset')}>
                Forgot password?
              </button>
            )}
            {mode === 'reset' && (
              <button type="button" className="auth-link" onClick={() => switchTo('signIn')}>
                Back to sign in
              </button>
            )}
          </form>
        )}

        {(mode === 'signIn' || mode === 'create') && <ProviderButtons mode={mode} />}
      </div>
    </div>
  );
}
