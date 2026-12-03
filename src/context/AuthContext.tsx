import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabaseClient';
import { acceptTerms as postAcceptance, ApiError, getJson, patchJson } from '../lib/api';
import type { AcceptanceStatus } from '../lib/api';
import { clearCompletedIds } from '../lib/schedule/localCompletion';
import { loadLocalTipsSeen, removeLocalTipSeen, saveLocalTipSeen } from '../lib/onboarding/tipsStore';
import type { TipId } from '../lib/onboarding/tips/index';
import { setupSkipId, type SetupSkipId } from '../lib/onboarding/progress';
import type { ChecklistId } from '../lib/onboarding/content';
import { publicOrigin } from '../lib/origin';
import { parseAuthLinkError, signUpRefusalMessage } from '../lib/auth/linkError';
import { markGoogleStart, takeGoogleStart } from '../lib/auth/googleReturn';
import { loadAuthSettings, NO_PROVIDERS, type AuthSettings } from '../lib/auth/settings';
import { offersPasskeys } from '../lib/auth/appleDevice';
import { passkeyAddMessage, passkeySignInMessage, type PasskeyFailure } from '../lib/auth/passkeyErrors';
import type { AvatarKey, ProfileRow } from '../lib/db/types';
import { weightContextFromProfile, type WeightUnit } from '../lib/tracking/weight';
import { registerAgentState } from '../dev/agentBridge';
import { browserTimezone } from '../lib/clock';
import {
  AuthContext, type AnthropicKeyStatus, type AuthContextValue, type AuthStatus, type Passkey,
  type PasskeyActions, type SignUpResult, type TermsStatus,
} from './auth';

// Invite and recovery links land with the session in the URL fragment plus a
// `type` marker (`invite` / `recovery`). supabase-js consumes the fragment
// during detectSessionInUrl, so capture it synchronously at module init —
// by the time React renders it may already be gone.
const initialHash = typeof window !== 'undefined' ? window.location.hash : '';
const initialSearch = typeof window !== 'undefined' ? window.location.search : '';
const initialLinkType = new URLSearchParams(initialHash.replace(/^#/, '')).get('type');
// A refused link brings an error instead of a session — see lib/auth/linkError.
// So does a refused Google return; whether this tab left for Google is read
// (and cleared) here too, because only that tells a declined consent screen
// apart from any other bare access_denied (lib/auth/googleReturn).
const initialLinkError = parseAuthLinkError(initialHash, initialSearch, { afterGoogle: takeGoogleStart() });
const arrivedNeedingPassword = initialLinkType === 'invite' || initialLinkType === 'recovery';

interface KeyStatusPayload {
  hasAnthropicKey?: boolean;
  anthropicKeyLast4?: string | null;
  termsAccepted?: AcceptanceStatus | null;
  termsCurrent?: boolean;
  /** R16: an account Google created owes the 18+ attestation. Absent when the server could not tell. */
  ageConfirmationRequired?: boolean;
}

/** The server's refusal of an acceptance without the 18+ attestation (api/_lib/ageConfirmation.ts). */
function isAgeConfirmationRefusal(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 400) return false;
  try {
    return (JSON.parse(err.message) as { error?: unknown }).error === 'age-confirmation-required';
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>(supabase ? 'loading' : 'offline');
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [anthropicKey, setAnthropicKey] = useState<AnthropicKeyStatus | null>(null);
  const [termsStatus, setTermsStatus] = useState<TermsStatus | null>(null);
  const [ageConfirmationRequired, setAgeConfirmationRequired] = useState(false);
  // This device's tips mirror as last written by markTipSeen, tagged with the
  // user it belongs to; any other user's is read fresh from localStorage.
  const [localTips, setLocalTips] = useState<{ userId: string | null; seen: Record<string, string> }>(
    { userId: null, seen: {} },
  );

  const applyKeyStatus = useCallback((payload: KeyStatusPayload | undefined) => {
    if (payload?.hasAnthropicKey === undefined) return;
    setAnthropicKey({ hasKey: payload.hasAnthropicKey, last4: payload.anthropicKeyLast4 ?? null });
  }, []);

  // GET /api/profile is exempt from the server's terms gate precisely so it
  // can answer this: it is the one call a blocked user can still make, and
  // therefore the only way the client learns the modal is due.
  const loadKeyStatus = useCallback(async () => {
    try {
      const payload = await getJson<KeyStatusPayload>('/api/profile', 'Loading key status');
      applyKeyStatus(payload);
      if (payload?.termsCurrent !== undefined) {
        setTermsStatus({ accepted: payload.termsAccepted ?? null, current: payload.termsCurrent });
      }
      // Only a definite answer moves it: an absent field (the server could
      // not read the account) leaves the gate as it was, and a wrong "false"
      // is caught by the POST's 400 (acceptTerms below).
      if (typeof payload?.ageConfirmationRequired === 'boolean') {
        setAgeConfirmationRequired(payload.ageConfirmationRequired);
      }
    } catch {
      // Both stay null — "don't block", the same posture as the key status.
      // Safe because the modal is UX, not enforcement: requireUser 403s every
      // gated request regardless of what the browser believes.
    }
  }, [applyKeyStatus]);

  const loadProfile = useCallback(async (userId: string) => {
    if (!supabase) return;
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
      console.warn('[apex] Profile load failed:', error.message);
      return;
    }
    if (data) setProfile(data as ProfileRow);
  }, []);

  useEffect(() => {
    const sb = supabase;
    if (!sb) return;

    sb.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session) {
        setStatus(arrivedNeedingPassword ? 'needsPassword' : 'signedIn');
        loadProfile(data.session.user.id);
        loadKeyStatus();
      } else {
        setStatus(prev => (prev === 'loading' ? 'signedOut' : prev));
      }
    });

    const { data: sub } = sb.auth.onAuthStateChange((event, next) => {
      setSession(next);
      if (event === 'PASSWORD_RECOVERY') {
        setStatus('needsPassword');
      } else if (event === 'SIGNED_IN' && next) {
        // An invite/recovery link fires SIGNED_IN too — keep the set-password
        // screen up until the user actually submits one.
        setStatus(prev => (prev === 'needsPassword' ? prev : 'signedIn'));
        loadProfile(next.user.id);
        loadKeyStatus();
      } else if (event === 'SIGNED_OUT') {
        setProfile(null);
        setAnthropicKey(null);
        setTermsStatus(null);
        setAgeConfirmationRequired(false);
        setStatus('signedOut');
      }
    });
    return () => { sub.subscription.unsubscribe(); };
  }, [loadProfile, loadKeyStatus]);

  // Which extra sign-in options GoTrue has switched on (lib/auth/settings).
  // Shared by the sign-in card and Profile, and read once per load whoever
  // mounts first; until it answers, everything extra stays hidden.
  const [authSettings, setAuthSettings] = useState<AuthSettings>(NO_PROVIDERS);
  // Only the dev bridge reads this: it tells a spec "GoTrue said off" apart
  // from "GoTrue has not answered yet", which look the same on screen.
  const [authSettingsLoaded, setAuthSettingsLoaded] = useState(false);
  useEffect(() => {
    if (!supabase) return;
    let live = true;
    loadAuthSettings().then(next => {
      if (!live) return;
      setAuthSettings(next);
      setAuthSettingsLoaded(true);
    });
    return () => { live = false; };
  }, []);
  const passkeysOffered = useMemo(() => offersPasskeys(authSettings.passkeys), [authSettings.passkeys]);

  // Dev-only agent bridge: compiled out of production builds.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return registerAgentState('auth', () => ({
      status,
      userId: session?.user.id ?? null,
      email: session?.user.email ?? null,
      displayName: profile?.display_name ?? null,
      hasAnthropicKey: anthropicKey?.hasKey ?? null,
      anthropicKeyLast4: anthropicKey?.last4 ?? null,
      authSettings,
      authSettingsLoaded,
      passkeysOffered,
    }));
  }, [status, session, profile, anthropicKey, authSettings, authSettingsLoaded, passkeysOffered]);

  const signIn = useCallback(async (email: string, password: string): Promise<string | null> => {
    if (!supabase) return 'Offline mode — no auth configured';
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return error ? error.message : null;
  }, []);

  // A successful verify saves the session and fires SIGNED_IN, so the
  // listener above takes it from here exactly as for a password: profile,
  // key status, the terms gate.
  const signInWithPasskey = useCallback(async (): Promise<string | null> => {
    if (!supabase) return 'Offline mode — no auth configured';
    try {
      const { error } = await supabase.auth.signInWithPasskey();
      return error ? passkeySignInMessage(error as PasskeyFailure) : null;
    } catch (err) {
      // Malformed options from the server make the deserializer throw.
      return passkeySignInMessage((err ?? {}) as PasskeyFailure);
    }
  }, []);

  // Google's OAuth redirect (R14). The page leaves for Google and comes back
  // to publicOrigin() with the session in the fragment: the client stays on
  // the implicit flow, because a PKCE `?code=` landing is the iOS app's
  // hand-off (lib/auth/landing.ts) and the web could not exchange it. The
  // return goes through the same listener as every other sign-in. Null when
  // the page is on its way to Google; a sentence if it could not leave.
  const signInWithGoogle = useCallback(async (): Promise<string | null> => {
    if (!supabase) return 'Offline mode — no auth configured';
    markGoogleStart();
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: publicOrigin() },
      });
      if (!error) return null;
    } catch {
      /* falls through to the sentence */
    }
    takeGoogleStart();
    return 'Could not start Google sign-in. Try again, or sign in with your email.';
  }, []);

  const passkeys = useMemo<PasskeyActions>(() => ({
    list: async () => {
      if (!supabase) return { passkeys: null, error: 'Offline mode — no auth configured' };
      const failed = { passkeys: null, error: 'Could not load your passkeys. Try again later.' } as const;
      const { data, error } = await supabase.auth.passkey.list().catch(() => ({ data: null, error: true }));
      if (error || !Array.isArray(data)) return failed;
      return {
        passkeys: data.map((p): Passkey => ({
          id: p.id,
          name: p.friendly_name ?? '',
          createdAt: p.created_at,
          lastUsedAt: p.last_used_at ?? null,
        })),
        error: null,
      };
    },
    add: async () => {
      if (!supabase) return 'Offline mode — no auth configured';
      try {
        const { error } = await supabase.auth.registerPasskey();
        return error ? passkeyAddMessage(error as PasskeyFailure) : null;
      } catch (err) {
        return passkeyAddMessage((err ?? {}) as PasskeyFailure);
      }
    },
    rename: async (id, name) => {
      if (!supabase) return 'Offline mode — no auth configured';
      try {
        const { error } = await supabase.auth.passkey.update({ passkeyId: id, friendlyName: name });
        return error ? 'Could not rename the passkey. Try again.' : null;
      } catch {
        return 'Could not rename the passkey. Try again.';
      }
    },
    // GoTrue's "not found" means it is already gone (another tab, another
    // device), which is what the athlete asked for. Any other failure may
    // still have removed it (a lost answer), so the sentence claims only what
    // the client knows, and the section reloads the list to show which.
    remove: async id => {
      if (!supabase) return 'Offline mode — no auth configured';
      const unconfirmed = 'Could not confirm the passkey was removed. If it is still listed, try again.';
      try {
        const { error } = await supabase.auth.passkey.delete({ passkeyId: id });
        if (!error) return null;
        const { status, code } = error as PasskeyFailure;
        return status === 404 || code === 'not_found' ? null : unconfirmed;
      } catch {
        return unconfirmed;
      }
    },
  }), []);

  const signUp = useCallback(async (email: string, password: string, captchaToken?: string, ageConfirmed?: boolean): Promise<SignUpResult> => {
    if (!supabase) return { error: 'Offline mode — no auth configured' };
    if (captchaToken) {
      // Open sign-up (api/_lib/handlers/signup.ts). Takes no password and
      // never returns a session: the mailed link is an invite, and the
      // password is set on the screen it lands on.
      try {
        const res = await fetch('/api/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, captchaToken, ageConfirmed: ageConfirmed === true }),
        });
        if (res.ok) return { error: null, pendingConfirmation: true };
        const body = await res.json().catch(() => null) as { error?: string } | null;
        return { error: body?.error ?? 'Sign-up failed — try again later.' };
      } catch {
        return { error: 'Could not reach Apex — check your connection.' };
      }
    }
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: publicOrigin() },
    });
    if (error) {
      // Production has self-signup switched off in the dashboard, or on with
      // the Before User Created hook refusing everything but Google; GoTrue's
      // wording for either is not something a visitor should have to decode.
      return { error: signUpRefusalMessage(error.message) };
    }
    // A session means we are signed in and onAuthStateChange takes it from
    // here; no session means confirmations are on and the email is in flight.
    return { error: null, pendingConfirmation: !data.session };
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    clearCompletedIds(session?.user.id ?? null);
    // The tips mirror is deliberately kept: it is keyed per user and holds only
    // tip ids, and clearing it would bring every seen tip back after a sign-out
    // until profiles.tips_seen reaches prod.
    await supabase.auth.signOut();
  }, [session]);

  const resetPassword = useCallback(async (email: string): Promise<string | null> => {
    if (!supabase) return 'Offline mode — no auth configured';
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: publicOrigin(),
    });
    return error ? error.message : null;
  }, []);

  const setNewPassword = useCallback(async (password: string): Promise<string | null> => {
    if (!supabase) return 'Offline mode — no auth configured';
    const { data, error } = await supabase.auth.updateUser({ password });
    if (error) return error.message;
    setStatus('signedIn');
    if (data.user) loadProfile(data.user.id);
    return null;
  }, [loadProfile]);

  const updateProfile = useCallback(async (fields: {
    displayName?: string; avatarKey?: AvatarKey; coachGoal?: string; coachContext?: string;
    /** Coach model pick (phase 38): null clears it, falling back to the app default. */
    coachModel?: string | null;
    /** HR-zone settings (phase 35): null clears a value. */
    maxHr?: number | null; thresholdHr?: number | null;
    /** Weight entry (phase55): the unit, and the body weight in POUNDS (null clears it). */
    weightUnit?: WeightUnit; bodyWeightLb?: number | null;
  }): Promise<boolean> => {
    if (!supabase) return false;
    try {
      await patchJson('/api/profile', {
        ...(fields.displayName !== undefined ? { display_name: fields.displayName } : {}),
        ...(fields.avatarKey !== undefined ? { avatar_key: fields.avatarKey } : {}),
        ...(fields.coachGoal !== undefined ? { coach_goal: fields.coachGoal } : {}),
        ...(fields.coachContext !== undefined ? { coach_context: fields.coachContext } : {}),
        ...(fields.coachModel !== undefined ? { coach_model: fields.coachModel } : {}),
        ...(fields.maxHr !== undefined ? { max_hr: fields.maxHr } : {}),
        ...(fields.thresholdHr !== undefined ? { threshold_hr: fields.thresholdHr } : {}),
        ...(fields.weightUnit !== undefined ? { weight_unit: fields.weightUnit } : {}),
        ...(fields.bodyWeightLb !== undefined ? { body_weight_lb: fields.bodyWeightLb } : {}),
      }, 'Updating profile');
      // Optimistic local apply; the row is ours alone, no reconciliation needed.
      setProfile(prev => prev && {
        ...prev,
        ...(fields.displayName !== undefined ? { display_name: fields.displayName } : {}),
        ...(fields.avatarKey !== undefined ? { avatar_key: fields.avatarKey } : {}),
        ...(fields.coachGoal !== undefined ? { coach_goal: fields.coachGoal } : {}),
        ...(fields.coachContext !== undefined ? { coach_context: fields.coachContext } : {}),
        ...(fields.coachModel !== undefined ? { coach_model: fields.coachModel } : {}),
        ...(fields.maxHr !== undefined ? { max_hr: fields.maxHr } : {}),
        ...(fields.thresholdHr !== undefined ? { threshold_hr: fields.thresholdHr } : {}),
        ...(fields.weightUnit !== undefined ? { weight_unit: fields.weightUnit } : {}),
        ...(fields.bodyWeightLb !== undefined ? { body_weight_lb: fields.bodyWeightLb } : {}),
      });
      return true;
    } catch {
      return false;
    }
  }, []);

  // Optimistic and fire-and-forget: the flow closes on click regardless. A
  // failed PATCH just means it reappears on the next load, which beats
  // trapping the user behind a spinner in a modal they're trying to leave.
  const dismissOnboarding = useCallback(async () => {
    if (!supabase) return;
    setProfile(prev => prev && { ...prev, onboarding_dismissed_at: new Date().toISOString() });
    try {
      await patchJson('/api/profile', { onboarding_dismissed: true }, 'Saving');
    } catch {
      /* patchJson already toasted */
    }
  }, []);

  // Seen = server ∪ this device (D-O01). The server half is whatever
  // select('*') brought back; before the tips_seen migration reaches prod
  // there is no such key, and the local mirror carries it alone.
  const userId = session?.user.id ?? null;
  const tipsSeen = useMemo<ReadonlySet<string>>(() => {
    const server = profile?.tips_seen;
    const local = localTips.userId === userId ? localTips.seen : loadLocalTipsSeen(userId);
    return new Set([
      ...(server && typeof server === 'object' ? Object.keys(server) : []),
      ...Object.keys(local),
    ]);
  }, [profile, userId, localTips]);

  // Same posture as dismissOnboarding: optimistic, fire-and-forget. The PATCH
  // is gated on the column being present in our own profiles read — the
  // migration is applied to prod by hand and may lag this code for weeks, and
  // until it lands the server could only answer 409. The local mirror is
  // written either way, so a tip never comes back on this device.
  const markTipSeen = useCallback((id: TipId | SetupSkipId) => {
    const at = new Date().toISOString();
    saveLocalTipSeen(userId, id, at);
    // From memory as well as storage: a browser refusing localStorage must
    // still keep the tip gone for the rest of this load.
    setLocalTips(prev => ({
      userId,
      seen: { ...(prev.userId === userId ? prev.seen : loadLocalTipsSeen(userId)), [id]: at },
    }));
    if (!supabase || !profile || !('tips_seen' in profile)) return;
    setProfile(prev => prev && { ...prev, tips_seen: { ...prev.tips_seen, [id]: at } });
    // Quiet: a failed tip write is nothing the user can act on, and the
    // local mirror already keeps the tip gone on this device.
    patchJson('/api/profile', { tip_seen: id }, 'Saving', { quiet: true }).catch(() => {});
  }, [userId, profile]);

  // The one way back out of tips_seen: a skipped checklist row. Same posture
  // as markTipSeen — gone here at once, then off the server.
  const unskipSetupRow = useCallback((row: ChecklistId) => {
    const id = setupSkipId(row);
    removeLocalTipSeen(userId, id);
    setLocalTips(prev => {
      const { [id]: _removed, ...rest } = prev.userId === userId ? prev.seen : loadLocalTipsSeen(userId);
      return { userId, seen: rest };
    });
    if (!supabase || !profile || !('tips_seen' in profile)) return;
    setProfile(prev => {
      if (!prev) return prev;
      const { [id]: _removed, ...rest } = (prev.tips_seen ?? {}) as Record<string, string>;
      return { ...prev, tips_seen: rest };
    });
    patchJson('/api/profile', { setup_unskip: row }, 'Saving', { quiet: true }).catch(() => {});
  }, [userId, profile]);

  // Read off the profiles row (select('*')), so it is pounds / none before
  // the row loads and before the phase55 columns reach prod.
  const weightContext = useMemo(() => weightContextFromProfile(profile), [profile]);

  // The athlete's time zone (phase58), for the server paths with no browser
  // to ask — MCP calls without `today`, the nightly reflection, the provider
  // cron. Written whenever this browser's zone differs from the stored one,
  // so a trip updates it on the next load. Gated like markTipSeen on the
  // column being in our own read, and quiet; unlike it, recorded locally
  // only once the server has it. It waits for GET /api/profile to report the
  // terms current: until then every gated route 403s, so a first-run user's
  // zone is written the moment they accept (and an unknown status, a failed
  // GET, simply waits for the next load).
  const storedTimezone = profile && 'timezone' in profile ? profile.timezone : undefined;
  const termsCurrent = termsStatus?.current === true;
  const sendingTimezone = useRef<string | null>(null);
  useEffect(() => {
    if (!supabase || status !== 'signedIn' || storedTimezone === undefined || !termsCurrent) return;
    const zone = browserTimezone();
    if (!zone || zone === storedTimezone || sendingTimezone.current === zone) return;
    sendingTimezone.current = zone;
    patchJson('/api/profile', { timezone: zone }, 'Saving', { quiet: true })
      .then(() => setProfile(prev => prev && { ...prev, timezone: zone }))
      .catch(() => {})
      .finally(() => { sendingTimezone.current = null; });
  }, [status, storedTimezone, termsCurrent]);

  const refreshProfile = useCallback(async () => {
    if (session) await loadProfile(session.user.id);
  }, [session, loadProfile]);

  const saveAnthropicKey = useCallback(async (key: string): Promise<string | null> => {
    if (!supabase) return 'Offline mode — no auth configured';
    try {
      applyKeyStatus(await patchJson<KeyStatusPayload>(
        '/api/profile', { anthropic_api_key: key }, 'Saving API key',
      ));
      return null;
    } catch (err) {
      // Server messages are actionable and never contain the key.
      return err instanceof ApiError && err.message ? err.message : 'Failed to save the API key';
    }
  }, [applyKeyStatus]);

  // Called from three places: the sign-up form, the set-password form (the
  // invite path, which is how accounts are actually made), and the blocking
  // re-acceptance modal. All three land in the same append-only ledger.
  // `ageConfirmed` is the 18+ box on the gate (R16), sent only when ticked.
  // A 400 age-confirmation-required means the server knows better than the
  // GET did: the gate shows the box from then on.
  const acceptTerms = useCallback(async (opts?: { ageConfirmed?: boolean }): Promise<string | null> => {
    if (!supabase) return 'Offline mode — no auth configured';
    try {
      const { accepted } = await postAcceptance({ ageConfirmed: opts?.ageConfirmed === true });
      setTermsStatus({ accepted, current: true });
      if (opts?.ageConfirmed) setAgeConfirmationRequired(false);
      return null;
    } catch (err) {
      if (isAgeConfirmationRefusal(err)) {
        setAgeConfirmationRequired(true);
        return 'Please confirm you are 18 or older to continue.';
      }
      return err instanceof ApiError && err.message ? err.message : 'Failed to record acceptance';
    }
  }, []);

  const removeAnthropicKey = useCallback(async (): Promise<boolean> => {
    if (!supabase) return false;
    try {
      await patchJson('/api/profile', { anthropic_api_key: null }, 'Removing API key');
      setAnthropicKey({ hasKey: false, last4: null });
      return true;
    } catch {
      return false;
    }
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    session,
    profile,
    weightContext,
    anthropicKey,
    termsStatus,
    ageConfirmationRequired,
    linkError: initialLinkError,
    signIn,
    authSettings,
    passkeysOffered,
    signInWithPasskey,
    signInWithGoogle,
    passkeys,
    signUp,
    signOut,
    resetPassword,
    setNewPassword,
    updateProfile,
    dismissOnboarding,
    tipsSeen,
    markTipSeen,
    unskipSetupRow,
    refreshProfile,
    saveAnthropicKey,
    removeAnthropicKey,
    acceptTerms,
  }), [
    status, session, profile, weightContext, anthropicKey, termsStatus, ageConfirmationRequired, signIn, authSettings,
    passkeysOffered, signInWithPasskey, signInWithGoogle, passkeys, signUp, signOut, resetPassword,
    setNewPassword, updateProfile, dismissOnboarding, tipsSeen, markTipSeen, unskipSetupRow, refreshProfile,
    saveAnthropicKey, removeAnthropicKey, acceptTerms,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
