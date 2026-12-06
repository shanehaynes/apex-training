import type { User } from '@supabase/supabase-js';
import type { getSupabaseAdmin } from './supabaseAdmin.js';

// The 18+ attestation for an account Google created (docs/specs/google-passkey-signin, R16).
//
// The terms require 18+ (legal/terms-v2.md §2). /api/signup records the
// attestation as app_metadata.age_confirmed_at when it creates the account;
// an operator invite (invited_at set) is vouched for by Shane. A Google
// sign-up skips both, so its first terms acceptance carries the attestation
// instead.
//
// "Google-born" is: no stamp, no invited_at, and a Google identity on the
// account. The spec named only the first two; the third keeps the rule on
// the one new path, because an account made with the admin API and no invite
// (Studio's "Add user", every integration-test subject) has neither stamp nor
// invited_at and was never asked before this feature (plan.md, Decisions).

type Admin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export const AGE_CONFIRMATION_REQUIRED = 'age-confirmation-required';

export function needsAgeConfirmation(user: Pick<User, 'app_metadata' | 'invited_at' | 'identities'>): boolean {
  if (user.app_metadata?.age_confirmed_at) return false;
  if (user.invited_at) return false;
  const providers = Array.isArray(user.app_metadata?.providers) ? user.app_metadata.providers as unknown[] : [];
  return (user.identities ?? []).some(i => i.provider === 'google') || providers.includes('google');
}

/** True or false for the account, or null when it cannot be read (the caller decides what unknown means). */
export async function ageConfirmationRequired(supabase: Admin, userId: string): Promise<boolean | null> {
  try {
    const { data, error } = await supabase.auth.admin.getUserById(userId);
    if (error || !data?.user) {
      console.error('[age] user read failed:', error?.message ?? 'no user');
      return null;
    }
    return needsAgeConfirmation(data.user);
  } catch (err) {
    console.error('[age] user read failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Records the attestation; app_metadata merges, so the provider fields beside it survive. */
export async function stampAgeConfirmed(supabase: Admin, userId: string): Promise<boolean> {
  try {
    const { error } = await supabase.auth.admin.updateUserById(userId, {
      app_metadata: { age_confirmed_at: new Date().toISOString() },
    });
    if (error) {
      console.error('[age] stamp failed:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[age] stamp failed:', err instanceof Error ? err.message : err);
    return false;
  }
}
