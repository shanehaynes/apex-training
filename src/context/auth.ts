import { createContext, useContext } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { AvatarKey, ProfileRow } from '../lib/db/types';
import type { AcceptanceStatus } from '../lib/api';
import type { AuthLinkError } from '../lib/auth/linkError';
import type { AuthSettings } from '../lib/auth/settings';
import type { TipId } from '../lib/onboarding/tips/index';
import type { SetupSkipId } from '../lib/onboarding/progress';
import type { ChecklistId } from '../lib/onboarding/content';
import type { WeightContext, WeightUnit } from '../lib/tracking/weight';

// Context object + hook live apart from the provider so AuthContext.tsx
// exports only a component and stays eligible for React Fast Refresh.

export type AuthStatus = 'offline' | 'loading' | 'signedOut' | 'needsPassword' | 'signedIn';

/** What the browser is allowed to know about the user's Anthropic key. */
export interface AnthropicKeyStatus {
  hasKey: boolean;
  last4: string | null;
}

/** Which legal-document versions this user has accepted, if any.
 *  `current` false is what raises the blocking acceptance modal. */
export interface TermsStatus {
  accepted: AcceptanceStatus | null;
  current: boolean;
}

/** Outcome of a sign-up attempt. `pendingConfirmation` means Supabase
 *  created the user but is holding the session until they click the email
 *  link (email confirmations on) — the caller shows a "check your inbox". */
export type SignUpResult =
  | { error: string }
  | { error: null; pendingConfirmation: boolean };

/** One of the athlete's passkeys, as GoTrue lists it (no key material). */
export interface Passkey {
  id: string;
  /** GoTrue's friendly_name; it may be blank, which the UI shows as "Passkey". */
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** The signed-in athlete's passkeys (Profile → Passkeys). Each answers a
 *  sentence on failure and null on success; `add` also answers null when the
 *  athlete cancelled the browser's sheet. */
export interface PasskeyActions {
  list: () => Promise<{ passkeys: Passkey[]; error: null } | { passkeys: null; error: string }>;
  add: () => Promise<string | null>;
  rename: (id: string, name: string) => Promise<string | null>;
  remove: (id: string) => Promise<string | null>;
}

export interface AuthContextValue {
  status: AuthStatus;
  session: Session | null;
  profile: ProfileRow | null;
  /**
   * The unit weights are typed and read in, and the body weight "BW+25"
   * resolves against (profiles.weight_unit / body_weight_lb) — pounds and
   * none until the profile loads or the columns exist.
   */
  weightContext: WeightContext;
  /** null = not yet loaded/unknown (don't block the coach UI on it). */
  anthropicKey: AnthropicKeyStatus | null;
  /** null = not yet known (loading, or the profile fetch failed). The server
   *  gate is the actual enforcement, so an unknown state never blocks. */
  termsStatus: TermsStatus | null;
  /** R16: the terms gate must collect the 18+ attestation (an account Google created). */
  ageConfirmationRequired: boolean;
  /** Error carried by an expired/used invite or recovery link, for LoginView. */
  linkError: AuthLinkError | null;
  signIn: (email: string, password: string) => Promise<string | null>;
  /** GoTrue's public switches, read once per load; all off until (or unless) the read succeeds. */
  authSettings: AuthSettings;
  /** R3: an Apple OS, a browser with WebAuthn, and passkeys switched on. */
  passkeysOffered: boolean;
  /** The system passkey sheet, then a session. Null on success and on a cancel (R4); else a sentence. */
  signInWithPasskey: () => Promise<string | null>;
  passkeys: PasskeyActions;
  /** Google's OAuth redirect (R14). Null when the page is leaving for Google; else a sentence. */
  signInWithGoogle: () => Promise<string | null>;
  /** `captchaToken` is the Turnstile token; with one, sign-up goes through /api/signup, `password` is ignored and `ageConfirmed` is the 18+ attestation. */
  signUp: (email: string, password: string, captchaToken?: string, ageConfirmed?: boolean) => Promise<SignUpResult>;
  signOut: () => Promise<void>;
  resetPassword: (email: string) => Promise<string | null>;
  setNewPassword: (password: string) => Promise<string | null>;
  updateProfile: (fields: {
    displayName?: string; avatarKey?: AvatarKey; coachGoal?: string; coachContext?: string;
    /** Coach model pick (phase 38): null clears it, falling back to the app default. */
    coachModel?: string | null;
    /** HR-zone settings (phase 35): null clears a value. */
    maxHr?: number | null; thresholdHr?: number | null;
    /** Weight entry (phase55): the unit, and the body weight in POUNDS (null clears it). */
    weightUnit?: WeightUnit; bodyWeightLb?: number | null;
  }) => Promise<boolean>;
  /** Latch the welcome flow closed for good, on every device. */
  dismissOnboarding: () => Promise<void>;
  /** Ids of the one-time tips this account has dismissed: the server's
   *  profiles.tips_seen (when the column exists) ∪ this device's mirror. */
  tipsSeen: ReadonlySet<string>;
  /** Latch a tip dismissed, or a Getting started row skipped — here at once, and on the server when it can hold it. */
  markTipSeen: (id: TipId | SetupSkipId) => void;
  /** Take back a skipped Getting started row — here at once, and on the server. */
  unskipSetupRow: (id: ChecklistId) => void;
  refreshProfile: () => Promise<void>;
  /** Save/replace the user's Anthropic API key. Returns an error message, or null on success. */
  saveAnthropicKey: (key: string) => Promise<string | null>;
  removeAnthropicKey: () => Promise<boolean>;
  /** Write an acceptance row for the current versions, with the 18+ attestation when the gate collected it. Error message, or null. */
  acceptTerms: (opts?: { ageConfirmed?: boolean }) => Promise<string | null>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
