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
  same email signs in with Google and lands in that same account. That is
  Supabase's default identity linking (verified email only), accepted here, not
  built.
- A Google-born athlete installs the iPhone app. They sign in with the passkey
  they added on the web (Apple OS), or with a password they set in Profile →
  Change password. If they never accepted the terms on the web, iOS tells them
  to finish on apex-training.app (R12).

## Decisions taken with Shane (2026-12-02)
- Google is **web only**. On iOS it would trigger App Store guideline 4.8
  (Sign in with Apple must ship alongside), which is a later feature.
- Google **may create accounts**, with an 18+ step at the terms gate.
- Passkeys are shown on **any browser on an Apple OS** (iOS, iPadOS, macOS)
  and in the iOS app.
- The iOS changes go **into the 1.1.0 resubmission build**.

## Requirements

### Web, shared (M1)
- **R1** The web reads Supabase's public auth settings (`GET /auth/v1/settings`,
  anon key) once per load. The Google button needs `external.google`, the
  passkey button needs `passkeys_enabled`, and Google in Create account mode
  also needs `disable_signup` false. If the settings cannot be read, neither
  button appears and email + password works as before.
- **R2** The new web controls use the existing palette and tokens only:
  `--bg-surface`, `--border-subtle`, `--text-primary`, `--radius-md`, 40 px
  height, `--font-display`. The CSS lives in its own stylesheet, not
  `src/styles/app.css`. The one exception is Google's unmodified multicolour
  "G" mark, which Google's branding rules require. An "or" divider separates
  the new options from the email form.

### Passkeys, web (M1)
- **R3** In Sign in mode, "Sign in with a passkey" appears only when all three
  hold: the user agent is an Apple OS (iPhone, iPad, iPod or Macintosh,
  including iPadOS's desktop user agent), `window.PublicKeyCredential` exists,
  and R1 reports passkeys enabled. It never appears in Create account mode,
  because a passkey cannot create an account.
- **R4** Choosing it runs Supabase's passkey sign-in. On success the athlete is
  signed in, along the same path as a password sign-in, terms gate included. A
  `NotAllowedError` gets no Apex error, because browsers deliberately report a
  cancel and "no passkey here" alike and their own sheet has already said
  which. Every other failure (verification refused, expired challenge, network)
  shows a plain sentence that points to the password form.
- **R5** On the same Apple-OS rule, Profile → You → Account has a "Passkeys"
  disclosure:
  - It lists the athlete's passkeys (name, date added, last used), adds one,
    renames one, and removes one after a confirmation that names it.
  - Its hint says a passkey also signs in to the iPhone app. That is the
    factual route for an account with no password, such as a Google-born one.
  - It never appears off an Apple OS.
- **R6** The account data export (`GET /api/account`) lists the athlete's
  passkeys (id, name, created, last used) without key material.
  - The service-role client's passkey list is real, not a silent empty
    array, and a test proves it reaches GoTrue's passkey endpoint.
  - If the list cannot be read, the export says so (`passkeys: null` plus
    `passkeysUnavailable: true`) rather than claiming there are none.
  - Deleting the account removes the athlete's passkey rows.
- **R7** `scripts/auth-redirect-check.sh` (nightly, supervisor) reports
  `passkeys_enabled` as information rather than pinning it to false. A passkey
  cannot create an account, so its toggle is not a sign-up door, and turning
  it on must not turn the nightly red.

### Passkeys, iOS (M2)
- **R8** iOS reads `passkeys_enabled` from `GET /auth/v1/settings`. If the read
  fails, the passkey option is off.
- **R9** When the option is on, `SignInView`'s Sign in mode shows "Sign in with
  a passkey" as an `ApexButton(.secondary)` behind an "or" divider, in `ApexUI`
  tokens only. It runs the system passkey sheet against RP ID
  `apex-training.app`. Success signs in. `ASAuthorizationError.canceled` is
  silent, for the same reason as R4. Any other failure shows a sentence.
- **R10** You → Account has a Passkeys screen that lists, adds, renames and
  removes passkeys. Removing asks for confirmation.
- **R11** Mock builds exercise both screens without a network. The mock's
  passkey sign-in signs in, and its list, add and remove behave like the
  server's. UI tests drive both.
- **R12** iOS's terms screen maps the server's 400 `age-confirmation-required`
  (M3) to a sentence that names the fix: finish setting up the account at
  apex-training.app. A Google-born account that reaches the app another way
  gets an explanation instead of a stuck screen.
- **R13** `docs/ios/app-store.md` stays true for the resubmission build:
  - The 4.8 line still holds, and now says why: passkeys are Apex's own
    account, and there is no third-party login on iOS.
  - §7's review notes, recording steps and resubmission order name the
    passkey option and the new build.

### Google, web, and the account-creation guard (M3)
- **R14** In Sign in mode, and in Create account mode when R1 allows it,
  "Continue with Google" starts Supabase's Google OAuth redirect with
  `redirectTo = publicOrigin()`. The web client stays on the implicit flow, so
  the return never lands as a `?code=` that `src/lib/auth/landing.ts` would
  hand to the iOS app.
- **R15** A Google identity with no Apex account creates one.
  - Every other self-service or dashboard way to create an account is refused
    by a Before User Created hook: GoTrue's public `/signup`, `/otp` with
    create-user, and `/invite` for a new address.
  - `/api/signup` keeps working. It creates the user through the admin API,
    which the hook does not see, with `app_metadata.age_confirmed_at` set at
    creation, and then generates the invite.
  - `scripts/auth-redirect-check.sh` proves the guard in production every
    night. Either sign-up is disabled (and a probe `POST /auth/v1/signup` gets
    422 `signup_disabled`, as before), or a probe `POST /auth/v1/otp` with
    `create_user: true`, an `.invalid` address and no password gets the hook's
    403 with its exact message. Anything else fails, and a 2xx also names the
    probe address for deletion. `/otp`, not `/signup`, because GoTrue checks a
    `/signup` password before it runs the hook. Enabled providers must be a
    subset of {email, google}, and anonymous sign-in must be off.
- **R16** An account Google created cannot clear the terms gate without the 18+
  attestation. "Google-born" means no `app_metadata.age_confirmed_at`, no
  `invited_at`, and a Google identity on the account (in `identities` or
  `app_metadata.providers`).
  - `GET /api/profile` reports `ageConfirmationRequired: true` for such an
    account.
  - The web `TermsGate` then shows the same 18+ box sign-up uses, unticked, and
    accepting stays disabled until it is ticked. It also shows the box if the
    POST answers `age-confirmation-required`, in case the GET was wrong.
  - `POST /api/terms-acceptance` answers 400 `age-confirmation-required` for
    such an account unless the body carries `ageConfirmed: true`. With it, the
    server stamps `age_confirmed_at` before it records the acceptance. If the
    user cannot be read or the stamp fails, it answers 500 and records nothing.
- **R17** A refused or cancelled Google return gets its own plain sentence on
  the sign-in card, never the "invite link expired" text. The cases are consent
  denied, sign-ups closed, and the hook's refusal. The sentence is chosen from
  GoTrue's `error_code` and `error_description`, because GoTrue sends
  `error=access_denied` for all of them.
- **R18** A new Google account's display name is Google's `full_name` (or
  `name`), trimmed, at most 80 characters, and only when it is non-blank.
  Otherwise the existing email-prefix rule applies. These are the same rules
  `PATCH /api/profile` enforces, measured as it measures them: JavaScript's
  `trim()` whitespace set, and 80 UTF-16 code units, never half a surrogate
  pair.
- **R19** Local development keeps a working Create account path with the hook
  on. That path is `/api/signup` with Cloudflare's published Turnstile test
  keys (documented), and the hook's refusal reads as plain words if anything
  reaches GoTrue's `/signup` directly.

### Article V (every milestone)
- **R20** No surface prompts, nags or defaults the athlete into a passkey or
  Google. There is no banner, no post-sign-in offer, no badge and no new tip id.
  The options sit where sign-in and account settings already are. Each
  milestone's reviewer checks its own diff against this requirement.

## Out of scope
- Google on iOS, and Sign in with Apple (guideline 4.8): the next feature.
- Passkey AutoFill (conditional mediation, `performAutoFillAssistedRequests`),
  and iOS 18's automatic passkey upgrade.
- Passkeys as an MFA factor, and passwordless account creation.
- Google One Tap, or any Google script on the page.
- Manual identity linking or unlinking in settings.
- Re-authentication before adding a passkey. GoTrue does not ask for it, and
  a stolen session can already change the password. Listed as a follow-up.
- Passkeys off Apple OSes, for example 1Password on Windows. This is Shane's
  scope decision; Article IV is the cost.
- Legal text: privacy-v3 wording is Shane's (see Open questions).

## Open questions
- **The privacy bump sits on Now #1's path.** Passkeys may be switched on in
  production only once a privacy version covering them is live. Without them
  on, the resubmission's reviewer cannot see the control the review notes
  describe. So either privacy-v3 (with the passkey text) goes live before the
  1.1.0 resubmission, or the notes leave passkeys out and the build hides the
  button until the switch. Shane decides.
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
