# Google and passkey sign-in — requirements

What exists when this feature ships, and why it is worth building.

## Goal
An athlete reaches their training in one reach (Article II): on an Apple
device they sign in with a passkey, with Face ID or Touch ID and no password;
on the web anyone can sign in, or create an account, with Google. Neither
lowers the account-creation guards open sign-up already keeps (Turnstile on
the email path, the 18+ attestation the privacy policy promises), and neither
appears until Shane switches it on in Supabase. Article I holds: email and
password stay, and nothing new is required to log a first workout.

## Who and when
- A returning athlete on their iPhone opens the app and signs in with Face ID
  instead of typing a password.
- The same athlete on a Mac, in any browser, signs in on apex-training.app with
  the passkey iCloud Keychain synced from the phone.
- A stranger on apex-training.app creates an account with Google instead of
  waiting for an email link.
- An athlete who already has an email account and a Gmail address with the
  same email signs in with Google and lands in that same account.

## Decisions taken with Shane (2026-12-02)
- Google is **web only**. On iOS it would trigger App Store guideline 4.8
  (Sign in with Apple must ship alongside), which is a later feature.
- Google **may create accounts**, with an 18+ step at the terms gate.
- Passkeys are shown on **any browser on an Apple OS** (iOS, iPadOS, macOS)
  and in the iOS app.
- The iOS changes go **into the 1.1.0 resubmission build**.

## Requirements

### Shared
- **R1** The web reads Supabase's public auth settings (`GET /auth/v1/settings`).
  The Google button appears only when `external.google` is true, and the passkey
  button only when `passkeys_enabled` is true. If the settings cannot be read,
  neither button appears and email + password works as before. iOS reads
  `passkeys_enabled` from the same endpoint, with the same fail-closed rule.
- **R2** The new controls use the existing palette and tokens only. On the web
  that is `--bg-surface`, `--border-subtle`, `--text-primary`, `--radius-md`,
  40 px height and `--font-display`; on iOS it is `ApexButton(.secondary)`. The
  web CSS lives in its own stylesheet, not `src/styles/app.css`. The one
  exception is Google's unmodified multicolour "G" mark, which Google's
  branding rules require. An "or" divider separates the new options from the
  email form.

### Passkeys, web
- **R3** In Sign in mode, "Sign in with a passkey" appears only when all three
  hold: the user agent is an Apple OS (iPhone, iPad, iPod or Macintosh,
  including iPadOS's desktop user agent), `window.PublicKeyCredential` exists,
  and R1 reports passkeys enabled. It never appears in Create account mode,
  because a passkey cannot create an account.
- **R4** Choosing it runs Supabase's passkey sign-in. On success the athlete is
  signed in, along the same path as a password sign-in, terms gate included. If
  the athlete cancels the browser sheet, no error is shown. If the ceremony
  fails, a plain sentence says so and points to the password form (no passkey
  on this device, verification failed, or the network).
- **R5** On the same Apple-OS rule, Profile → You → Account has a "Passkeys"
  disclosure that lists the athlete's passkeys (name, date added, last used),
  adds one ("Add a passkey"), renames one, and removes one after a confirmation
  that names it. It never appears off an Apple OS.
- **R6** The account data export (`GET /api/account`) lists the athlete's
  passkeys (id, name, created, last used) without key material. Account
  deletion leaves none behind.

### Passkeys, iOS
- **R7** `SignInView`'s Sign in mode shows "Sign in with a passkey"
  (`ApexButton(.secondary)`) when the server reports passkeys enabled. It runs
  the system passkey sheet against RP ID `apex-training.app`. Success signs in,
  cancel stays silent, and any other failure shows a sentence, as on the web.
- **R8** You → Account has a Passkeys screen that lists, adds, renames and
  removes passkeys. Removing asks for confirmation.
- **R9** Mock builds exercise both screens without a network: the mock's
  passkey sign-in signs in, and its passkey list, add and remove behave like
  the server's. A UI test drives the sign-in button.
- **R10** `docs/ios/app-store.md` stays true for the resubmission build. The
  4.8 line still holds, and now says why (passkeys are Apex's own account, and
  there is no third-party login on iOS). §7's review notes, recording steps
  and resubmission order name the passkey option and the new build.

### Google, web
- **R11** In both Sign in and Create account modes, "Continue with Google"
  starts Supabase's Google OAuth redirect with `redirectTo = publicOrigin()`.
  The web client stays on the implicit flow, so the return never lands as a
  `?code=` that `src/lib/auth/landing.ts` would hand to the iOS app.
- **R12** A Google identity whose verified email matches an existing Apex
  account signs into that account, with no second account.
- **R13** A Google identity with no Apex account creates one. Every other
  self-service way to create an account is refused by a Before User Created
  hook: GoTrue's public `/signup`, `/otp` with create-user, and `/invite`.
  `/api/signup` keeps working, because it creates its user through the admin
  API, which the hook does not see, and then mails the invite.
- **R14** An account Google created cannot clear the terms gate without the 18+
  attestation:
  - `GET /api/profile` reports `ageConfirmationRequired: true` while
    `app_metadata.age_confirmed_at` is absent and `app_metadata.provider` is
    not `email`.
  - The web `TermsGate` then shows the same 18+ box sign-up uses, unticked, and
    accepting stays disabled until it is ticked.
  - `POST /api/terms-acceptance` answers 400 `age-confirmation-required` for
    such an account unless the body carries `ageConfirmed: true`. With it, the
    server stamps `age_confirmed_at` before it records the acceptance, and if
    the stamp fails, nothing is recorded.
- **R15** A refused or cancelled Google return (consent denied, sign-ups
  closed, hook refusal) shows its own plain sentence on the sign-in card, never
  the "invite link expired" text.
- **R16** A new Google account's display name is Google's full name when one
  is present. Otherwise the existing email-prefix rule applies.

### Article V
- **R17** No surface prompts, nags or defaults the athlete into a passkey or
  Google. No banner, no post-sign-in offer, no badge. The options sit where
  sign-in and account settings already are.

## Out of scope
- Google on iOS, and Sign in with Apple (guideline 4.8): the next feature.
- Passkey AutoFill (conditional mediation, `performAutoFillAssistedRequests`),
  and iOS 18's automatic passkey upgrade.
- Passkeys as an MFA factor, and passwordless account creation.
- Google One Tap, or any Google script on the page.
- Manual identity linking or unlinking in settings.
- Legal text: privacy-v3 wording is Shane's (see Open questions).

## Open questions
- **Legal, Shane.** privacy-v2 lists neither Google sign-in (name, email, Google
  account id, avatar URL received from Google) nor passkeys (a public key and
  device name stored by Supabase). The Google provider and passkeys must not be
  switched on in production before a privacy version that covers them is live.
  W16's Health text is already queued as privacy-v3, so folding both in avoids
  a second re-gate. `plan.md` → Rollout carries a draft paragraph.
- **Google consent screen.** Without a Supabase custom domain, Google's consent
  screen names `<ref>.supabase.co`. Brand verification in Google Cloud is
  Shane's step, and so is the choice of whether a custom domain is worth paying
  for.
