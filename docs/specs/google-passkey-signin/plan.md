# Google and passkey sign-in — plan

How `requirements.md` gets built. A session's instruction is **implement until
every milestone box is checked and every `validation.md` row is proven and the
gate is green**, one PR per milestone, the babysitter between milestones.

**Owns:**
- **M1, web passkeys:**
  - `src/lib/supabaseClient.ts` and `api/_lib/supabaseAdmin.ts`, for the passkey opt-in only
  - new: `src/lib/auth/settings.ts`, `src/lib/auth/appleDevice.ts`, `src/styles/auth-providers.css`, `src/components/auth/ProviderButtons.tsx` and `src/components/profile/PasskeysSection.tsx`
  - `src/components/auth/LoginView.tsx`, `src/context/AuthContext.tsx`, `src/context/auth.ts`, and `src/components/profile/ProfileView.tsx` (the mount only)
  - `api/_lib/handlers/account.ts`, for the export's passkey list and deletion
  - the passkey line of `scripts/auth-redirect-check.sh` and its test: the gate change is this feature's stated concern, and the reviewer checks it
  - `e2e/mock/passkey-signin.spec.ts`
  - each new file's tests
- **M2, iOS passkeys:**
  - `ios/Packages/ApexKit/Sources/ApexAuth/AuthService.swift`
  - `ApexFeatures/SignInView.swift`
  - new: `ApexFeatures/Profile/PasskeysView.swift`, plus its entry in `AccountViews.swift` / `YouTab.swift`
  - new: an `ApexCore` `AuthSettings` decoder and its tests
  - `ApexFeatures/TermsUpdateView.swift`, or wherever the terms POST error is shown (R12)
  - `ios/Apex/ApexApp.swift` and `AppModel.swift`, for the wiring
  - `ios/Apex/Mock/MockEnvironment.swift`
  - `ios/ApexUITests/SmokeUITests.swift`, new cases only
  - new snapshot references only. The existing `testSignInScreen` reference stays byte-identical.
  - `docs/ios/app-store.md` §2 and §7, and `docs/ios/backend-changes.md`
- **M3, Google and the guard:**
  - new: `supabase/migrations/phaseN_signup_hook.sql`
  - `supabase/config.toml`: the Google, hook and passkey blocks
  - `api/_lib/handlers/signup.ts`, `api/_lib/handlers/termsAcceptance.ts`, and `api/_lib/handlers/profile.ts` (the GET field only)
  - `src/lib/api.ts` (`acceptTerms` body), `src/components/legal/TermsGate.tsx` and `src/lib/auth/linkError.ts`
  - M1's auth files again, from main after M1 merges
  - check 4 of `scripts/auth-redirect-check.sh` and its test (stated concern, reviewer-checked)
  - the auth-check ACTION lines of `scripts/supervisor-report.sh`, and new cases in `scripts/__tests__/supervisor-report.test.ts` (a held automation file; M3 is held anyway)
  - `src/lib/db/database.types.ts`, regenerated
  - `ios/Fixtures/profile.json`, if the contract test requires the new optional field
  - `DEPLOY_MULTI_USER.md`, for the rollout section
  - a stack-locked integration test for the hook and the trigger
  - tests beside each of these
- **Every lane:** its own milestone's boxes in this file and its own rows in `validation.md`, and nothing else in either, so concurrent lanes touch separate hunks.

**Forbidden:**
- Gate-protected paths: tests this feature did not add, CI config, hooks, and `scripts/merge-policy.mjs`.
- `legal/` and `src/lib/legal/versions.ts`: wording is Shane's.
- `src/styles/app.css`.
- `MISSION.md`, `TECHSTACK.md` and `ROADMAP.md`.
- `ios/project.yml`, `ios/Config/`, the entitlements and the Info.plists. Passkeys need none of them: `webcredentials:apex-training.app` and the AASA entry are already live.
- Any new runtime dependency. Both Supabase SDKs already ship passkeys, and Google uses the OAuth redirect.

**Depends on:** none. ROADMAP Now has no sign-in item; this is Shane's direct request (2026-12-02), which ROADMAP's Scope rule ranks above the order.

**Status:** not started

## Approach

**One switch per provider, owned by the server.** Both clients read
`GET /auth/v1/settings` (public; anon key) and show a button only for a
provider GoTrue reports on. The code can therefore merge and deploy with
nothing visible. Shane's dashboard toggles are the go-live, the same posture
as open sign-up's site key. A failed read hides the buttons (fail closed);
email + password never depends on it.

**Passkeys: Supabase's own (experimental) API.**
- On the web, `createClient(..., { auth: { experimental: { passkey: true } } })`, then `auth.signInWithPasskey()`, `auth.registerPasskey()` and `auth.passkey.list/update/delete`.
- On iOS, `@_spi(Experimental) import Supabase` stays inside `ApexAuth`. The calls are `signInWithPasskey(presentationAnchor:)`, `registerPasskey(presentationAnchor:)`, `listPasskeys()`, `renamePasskey` and `deletePasskey`.
- The RP ID is `apex-training.app` with origin `https://apex-training.app`, set in the dashboard before anyone enrolls (it can never change afterwards). Native iOS assertions carry `https://apex-training.app` as their origin, so one entry covers both clients.
- "Apple device" on the web is a user-agent test, `/iPhone|iPad|iPod|Macintosh/`, which catches iPadOS's desktop UA. Every browser on those OSes passes, which is the decision Shane made. It is a presentation rule, not a security boundary: GoTrue verifies every ceremony regardless.
- Pinned API surface: supabase-js stays on the lockfile's 2.119.x and supabase-swift on the exact 2.55.1 pin. An SDK bump that touches passkeys is reviewed against this feature's tests.

**Google: the OAuth redirect, web only.**
- The call is `signInWithOAuth({ provider: 'google', options: { redirectTo: publicOrigin() } })`. The client stays implicit: a PKCE `?code=` would collide with `landing.ts`'s iOS hand-off. No Google script loads in the page.
- Supabase links a Google identity with a verified email to the existing user automatically. That is its default, and this feature accepts it.

**Letting Google create accounts without reopening `/signup`.** Production keeps GoTrue sign-up off today because `/signup` has no Turnstile. Turning it on for Google needs a gate that admits only Google. Verified against GoTrue master on 2026-12-02:
- **The hook sees most creation paths.** `triggerBeforeUserCreated` runs for public `/signup`, `/invite`, `generate_link` (signup and invite types, new user only), and OAuth/id-token sign-ups (new account only, after the linking decision).
- **It cannot tell them apart.** The event carries only `metadata{uuid,time,name,ip_address}` and the user model.
- **It does not see admin create-user.** `adminUserCreate` never calls the hook.
- **It sits behind DisableSignup.** With sign-up off, the hook never runs.

So:
1. `/api/signup` creates a new address with `auth.admin.createUser({ email, email_confirm: false, app_metadata: { age_confirmed_at } })` (no password) and only then calls `generateLink({ type: 'invite' })`. For an existing unconfirmed user, generate_link takes the no-hook branch (`mail.go`, `case InviteVerification` with `user != nil`). The pending-address path is unchanged.
2. `public.hook_before_user_created(event jsonb)` allows only `app_metadata.provider = 'google'` with a non-null email. Everything else gets `{error:{http_code:403, message:'Accounts are created at apex-training.app.'}}`. Grants: `supabase_auth_admin` executes it; `anon`, `authenticated` and `public` do not.
3. Rollout order (below): code first, then the hook, then sign-ups on, then the Google provider. Reversed, it would leave a window where `/signup` is open.

**The 18+ step for Google accounts.**
- Only `signup.ts` stamps `app_metadata.age_confirmed_at`. Operator invites (`provider = email`, no stamp) are vouched for by Shane, so the rule targets exactly the new skip path: **no stamp and no `invited_at`**.
- `GET /api/profile` reports `ageConfirmationRequired`.
- `TermsGate` shows `AgeCheckbox` when that is true.
- `POST /api/terms-acceptance` accepts `{ageConfirmed: true}` only as the attestation; the versions accepted stay the server's constants. It stamps through the admin client before it inserts the ledger row.
- iOS needs no box. A Google-born account normally reaches the app after its first web acceptance, which stamps it. If it gets there another way, for example a password reset before the web gate, the 400 gets R12's sentence on iOS.

**Display name.** The migration redefines `handle_new_user()` from its latest
body (`phase14_avatars.sql`), changing only the name expression to
`coalesce(display_name, full_name, name, email prefix)`.

## Milestones

Each milestone is one PR. M1 and M2 share no code files and are built in
parallel lanes. Their PRs open one at a time, M1 first. M3 starts from main
after M1 merges, since both edit `LoginView.tsx` and `AuthContext.tsx`.

### M1 — Passkeys on the web
Delivers: R1, R2, R3, R4, R5, R6, R7, R20
- [x] `src/lib/auth/settings.ts` does one cached read of `/auth/v1/settings` and returns `{ google, passkeys, signupOpen }`. Any failure returns all false. Unit-tested for on, off, a non-200 response and a thrown fetch.
- [x] `src/lib/auth/appleDevice.ts` exports `isAppleOs(userAgent)`, with a table test: iPhone Safari, iPad desktop UA, macOS Chrome, macOS Firefox, Windows Chrome, Android Chrome, empty.
- [x] Both Supabase clients (browser and service-role) opt into experimental passkeys, and each has a unit test that asserts the option. *(As built: supabase-js 2.119 ignores the flag and enables passkeys by default, so no option is set; each client's test pins the live passkey calls instead — see Decisions.)*
- [x] `AuthContext` gains `signInWithPasskey()` (`NotAllowedError` gives null, other errors give a sentence) and a `passkeys` list/add/rename/remove.
- [x] `ProviderButtons` renders the "or" divider and the passkey button under the email form, in Sign in mode only, on R3's rule. Its styles live in `auth-providers.css`.
- [x] `PasskeysSection` is a `ProfileDisclosure` titled "Passkeys" in You → Account, shown on the Apple-OS + enabled rule. It carries R5's hint, and Remove confirms with the passkey's name.
- [x] `GET /api/account` includes `passkeys: [{id, friendly_name, created_at, last_used_at}]` from the admin passkey list. If the list can't be read, it returns `passkeys: null, passkeysUnavailable: true` and still a 200. `DELETE /api/account` leaves no passkey rows, proven against the local stack's `auth.webauthn_credentials`, or by the cascade's catalog entry if the table carries one.
- [x] `auth-redirect-check.sh` prints `passkeys_enabled` as information instead of pinning it. Its test covers both values passing.
- [x] `e2e/mock/passkey-signin.spec.ts` covers:
  - the button visible on a macOS Chrome UA, absent on Windows, absent in Create account mode, and absent when the settings say off
  - a mocked options → verify round trip signing in
  - `NotAllowedError` showing no error, and a verify 400 showing the sentence
  - the Profile section listing, adding, renaming and removing against routed endpoints

  Shots in both projects. `npm run agent:check` is green.
- [x] The `reviewer` agent finds no Article V surface in the diff (R20: PASS, 2026-12-02; the fix commit re-grepped clean).

### M2 — Passkeys on iOS, and the resubmission docs
Delivers: R8, R9, R10, R11, R12, R13
- [x] An `ApexCore` `AuthSettings` decodes `passkeys_enabled` and `external.google`, tested for present, absent and malformed input. The app reads it at sign-in, and a failed read leaves passkeys off.
- [x] `AuthService` gains `signInWithPasskey(anchor:)`, `registerPasskey(anchor:)`, `listPasskeys()`, `renamePasskey(id:name:)` and `deletePasskey(id:)`.
  - The experimental SPI import stays in `ApexAuth`.
  - Outcomes map through a pure function (canceled → silent, other → sentence), with unit tests.
- [x] `SignInView` takes an optional `PasskeyOptions`. When it is set, it shows `signin.passkey` under the submit. When it is nil, the screen and the existing `testSignInScreen` snapshot are unchanged. A new snapshot shows the option.
- [x] The Passkeys screen (list, Add, Rename, Remove with confirmation) opens from You → Account and uses `ApexUI` tokens only.
- [x] The terms screen shows R12's sentence on `age-confirmation-required`, with a unit test on the mapping.
- [x] Mock mode: `-apexMockPasskeys` turns on the option and an in-memory list. `SmokeUITests` gains `testPasskeySignInSignsIn` and `testPasskeysListAddsAndRemoves`, run on one simulator.
- [x] `docs/ios/app-store.md`: the §2 4.8 line gives its reason, and §7 gains the passkey review-note sentence, a recording step and the new build in "The resubmission, in order". `docs/ios/backend-changes.md` notes the settings read.
- [x] The `reviewer` agent finds no Article V surface in the diff (R20: PASS, 2026-12-02; the fix commit re-grepped clean).

### M3 — Google on the web, and the account-creation guard
Delivers: R14, R15, R16, R17, R18, R19
- [x] Migration `phaseN_signup_hook.sql` (N from `scripts/next-phase.sh` at PR time) adds:
  - `hook_before_user_created`, allowing only `provider = 'google'` with a non-null email, with its grants
  - the `handle_new_user` name rule (R18)
  - the ledger stamp

  Then a local reset and `npm run db:types`.
- [x] `supabase/config.toml` gains three blocks:
  - `[auth.hook.before_user_created]`, enabled
  - `[auth.external.google]`, reading `env(...)` client id and secret; with no Google keys in the environment the stack still starts and Google shows as off
  - `[auth.passkey]` and `[auth.webauthn]` with `rp_id = "localhost"`
- [x] `signup.ts` creates a new address with `admin.createUser({ email, email_confirm: false, app_metadata: { age_confirmed_at } })` before `generateLink`. On any createUser error it looks the address up again: if the user exists, it continues on the pending path; otherwise it answers 500. Unit tests cover the new path, the pending path, a 422 race and a 500 race.
- [x] A stack-locked integration test, with the hook on and sign-ups enabled, proves:
  - public `auth.signUp` → 403 with the hook's message
  - new-address `signInWithOtp` → refused
  - `/api/signup` → user created with the stamp
  - an existing password sign-in → unaffected
  - R18's name rule on direct `auth.users` inserts
- [x] `profile.ts` GET adds `ageConfirmationRequired`; on a failure to read the user it omits the field. `termsAcceptance.ts` enforces R16. Unit tests cover:
  - an invited email account, which needs no body
  - an unstamped Google-born account: 400 without the body; 200 and a stamp with it
  - a stamp failure, and a user-read failure: 500, no row
  - an already-stamped account
- [x] `TermsGate` shows `AgeCheckbox` on the flag or on a 400. `acceptTerms` sends `{ageConfirmed}`. `ProviderButtons` adds "Continue with Google", with Google's "G" and label, on R14's rule. `AuthContext.signInWithGoogle()` calls `signInWithOAuth` with `redirectTo: publicOrigin()`.
- [x] `linkError.ts` maps OAuth returns by `error_code` and `error_description` before its "invalid → invite expired" rule. The tests use GoTrue's real fragment shapes: `signup_disabled`, the hook's message, and Google's consent denial, which has no `error_code`.
- [x] `auth-redirect-check.sh` check 4 accepts sign-up disabled, or sign-up enabled with the probe `POST /signup` answered by the hook's 403. Providers must be ⊆ {email, google}, and anonymous sign-in off. Its test covers:
  - the hook's 403 → pass
  - 200 with an id → fail
  - 422 with sign-up enabled → fail
  - `apple` enabled → fail

  *(As built: with sign-up enabled the probe is `POST /otp` with `create_user: true` and no password, not `/signup`, which checks the password before the hook — see Decisions. The test covers the hook's 403 → pass; a 403 with another message → fail; a 2xx → fail, naming the probe address for deletion; 429 and 500 → fail; a `/signup`-style 400 → fail; sign-up disabled → pass as before; Google enabled → pass; `apple` enabled → fail; anonymous sign-in on → fail in both modes; the other pins still enforced.)*
- [x] `AuthContext` maps the hook's refusal to plain words. `DEPLOY_MULTI_USER.md` gains the rollout section below and the local Turnstile test-key path (R19).
- [x] `e2e/mock/google-signin.spec.ts` covers:
  - the button in both modes when on; none in Create account when sign-up is closed; none at all when off
  - the authorize navigation carrying `provider=google` and `redirect_to`
  - a hash landing signing in
  - `staleTerms: 'never'` plus the age flag showing the box and posting `ageConfirmed`
  - an `access_denied` landing showing its sentence

  `npm run agent:check` is green.
- [x] The `reviewer` agent finds no Article V surface in the diff (R20: PASS in both M3 reviews, 2026-12-05).

## Rollout (Shane, production, in this order)
1. **Passkeys (before the M2 build is archived).** Dashboard → Authentication → Passkeys: enable; RP display name `Apex`; RP ID `apex-training.app`; origins `https://apex-training.app`. Then confirm that `GET https://<ref>.supabase.co/auth/v1/settings` shows `"passkeys_enabled": true`. A privacy version that covers passkeys must be live first.
2. **Google.** These steps must run in this order:
   1. Write and publish the privacy text (the draft is below).
   2. Apply the migration (`prod-schema-check.mjs` before and after). It goes before the merge because the babysitter holds a migration PR until production has its migration (DDL first, then the merge). Safe ahead of the code: the hook does nothing until step 4 attaches it, and the name rule touches only new users.
   3. Add `shipit` to the M3 PR; the babysitter merges it. Wait for the deploy.
   4. Dashboard → Auth Hooks → Before User Created → `public.hook_before_user_created`.
   5. Check that the hook answers while sign-ups are still off. `/otp` cannot prove it yet (GoTrue answers 422 `signup_disabled` before the hook, `signup.go`), so send a service-role `POST /auth/v1/admin/generate_link` with `{"type":"invite","email":"apex-hook-probe-<ts>@example.invalid"}` (`mail.go` never checks `DisableSignup` for an invite), the exact command in DEPLOY_MULTI_USER.md §7 step 5. Success is 403 `Accounts are created at apex-training.app.`, with nothing created or mailed. A 200 with a user means the hook is not attached: delete that user by address in Authentication → Users, attach the hook, and repeat.
   6. Turn on "Allow new users to sign up". Then run `scripts/auth-redirect-check.sh`, the post-flip proof: check 4 now sends the nightly's `/otp` probe, and it must pass. The nightly stays green, because check 4 accepts sign-up on when the hook refuses the probe.
   7. Create the Google Cloud OAuth client: Web, origin `https://apex-training.app`, redirect `https://<ref>.supabase.co/auth/v1/callback`.
   8. Enable the Google provider in Supabase.
   9. Do one real sign-up with a fresh Google account.
3. **Known and accepted.** With sign-ups on, GoTrue's public `/signup` for an address that already has a pending `/api/signup` invite sends that address a confirmation mail and rotates its link. `/otp` does the same for a pending address, and also replaces its random password with a new one nobody holds (harmless: nobody held the old one either), and rotates the link. GoTrue's per-hour email limit caps the volume. The hook cannot see either, because no user is created. `/resend` allows the same thing today with sign-ups off, so this widens an existing exposure rather than opening one.
4. **Dashboard "Invite user" stops working once the hook is on.** It goes through `/invite`, which the hook refuses. Operator invites go through apex-training.app's Create account form instead, or through `admin.createUser` followed by "Send invite" for an existing user.

Draft privacy paragraph for Shane to edit (not legal text until he publishes
it): *"Sign in with Google: if you choose it, Google sends us your name, email
address, profile picture address and a Google account identifier, which
Supabase stores with your account. We use them only to sign you in and to
name your account. Passkeys: if you add one, Supabase stores its public key,
the name you give it and when it was last used; the private key never leaves
your device or password manager."*

## Decisions
- 2026-12-02 · Google is web only; Google creates accounts, with an 18+ step; passkeys are shown on any browser on an Apple OS; the iOS changes go into the 1.1.0 resubmission build. (Shane.)
- 2026-12-02 · The milestones are ordered to ship what can merge without a hold first. M1 and M2 touch no held path. M3 carries a migration and `config.toml`, so it waits for `shipit` and production DDL.
- 2026-12-02 · The buttons are switched by GoTrue's own settings, with no build flag, so production toggles are the go-live and a merge exposes nothing.
- 2026-12-02 · Supabase's experimental passkey API over a custom WebAuthn server. The custom server would add a held dependency, and it would mint sessions with the wrong `amr`.
- 2026-12-02 · Only the new skip path gains an 18+ step. Shane's operator invites are already exempt (terms-v2 LEGAL REVIEW note).
- 2026-12-02 · `POST /api/terms-acceptance` gains an optional body, `{ageConfirmed}`, and nothing else. The versions stay the server's, which keeps the handler's no-client-assertion rule.
- 2026-12-02 · No sign-up cap for Google. The cap exists to protect mail volume, and Google sign-ups send none. Revisit if abuse shows up in `auth.users`.
- 2026-12-02 · The 18+ rule targets "no stamp and no `invited_at`", not `app_metadata.provider`. GoTrue marks `provider` as deprecated, and `invited_at` separates Google-born accounts from both kinds of invite (review of the spec).
- 2026-12-02 · `/api/signup` writes the stamp in `createUser` itself, so no unstamped intermediate user exists (review of the spec).
- 2026-12-02 · Identity linking by verified email is Supabase's default, accepted, not a requirement. Shane's production step 2.9 shows it. The local stack cannot mint Google-signed tokens to prove it.
- 2026-12-02 · The nightly stops pinning `passkeys_enabled`: a passkey cannot create an account, so the toggle is not a door, and Shane's step 1 must not turn the nightly red. Check 4 becomes the production monitor that the hook is still on, because `/auth/v1/settings` does not expose hooks.
- 2026-12-02 · No re-authentication before adding a passkey. GoTrue does not require it, and a stolen session can already change the password. Left as a follow-up.
- 2026-12-02 · The Google button follows Google's branding rules (the unmodified "G" and "Continue with Google") on Apex's secondary-button surface. This is the one colour that is not from Apex's palette.
- 2026-12-02 · M1: supabase-js 2.119's `experimental.passkey` flag is deprecated and ignored ("Passkeys are enabled by default"), so neither client sets it; `api/__tests__/supabaseAdmin-passkeys.test.ts` and `src/lib/__tests__/supabaseClient-passkeys.test.ts` pin the calls reaching GoTrue's endpoints instead, which is what R6's "the list is real" needs. Neither client file changed.
- 2026-12-02 · M1: the passkey button and divider sit after the whole email form (below "Forgot password?"), not between its submit and that link, so the reset link stays with the password it resets.
- 2026-12-02 · M1: an aborted ceremony (`ERROR_CEREMONY_ABORTED`, a second tap) is silent like `NotAllowedError`; the sentences live in a new pure `src/lib/auth/passkeyErrors.ts` so they are unit-tested apart from React.
- 2026-12-02 · M1: GoTrue's switches reach components through `AuthContext.authSettings` / `passkeysOffered` rather than a hook in `src/lib/` (which holds no React).
- 2026-12-02 · M1: "shots in both projects" taken inside the mock spec at the phone (375×812) and desktop viewports (`e2e/screenshots/auth-card-providers-{phone,desktop}.png`, plus `profile-passkeys*.png`): the `shots-*` projects only run help-page generators, and this feature adds no help page.
- 2026-12-02 · M1 review: R6's first bullet now says what was built and proven (the service-role list is real, by test) instead of "opts into the experimental passkey API", which supabase-js 2.119 ignores.
- 2026-12-02 · M1 review: the Passkeys hint names "version 1.1 or later" so it is true whenever the section shows. Caveat: the TestFlight 1.1.0 builds before M2 (604, 659) lack passkeys; they reach invited testers only, and the App Store's first public build is the M2 1.1.0 resubmission.
- 2026-12-02 · M1 review: a remove GoTrue answers 404 (or `not_found`) counts as done, since the passkey is gone either way; any other failure reloads the list and says removal is unconfirmed, because a lost answer may have removed it.
- 2026-12-02 · M1 review: the absence e2e tests wait on a positive signal, `authSettingsLoaded` plus `authSettings` on the dev bridge's `auth` state (`AuthContext`, compiled out of production), instead of two animation frames after the routed answer. Create account keeps its in-test control (the button is visible first).
- 2026-12-02 · M3, **blocked: check 4 cannot prove the hook as specified.** GoTrue's `/signup` validates the password before it calls the Before User Created hook (`signup.go`, `validateSignupParams`, then `triggerBeforeUserCreated`), so the nightly's password-less probe gets 400 `validation_failed` "Signup requires a valid password" and never reaches the hook; verified on the local stack (GoTrue v2.196): no password → 400, with a password → 403 with the hook's message, `/otp` `{email, create_user: true}` (no password in the body) → 403 with the hook's message. Every probe that reaches the hook creates a user if the hook is missing, which the current safety design rules out. Options for Shane: (a) `POST /otp` with `create_user: true` and the `.invalid` address (no password sent; a missing hook leaves an unconfirmed user nobody can sign in to, which the check names for deletion); (b) `POST /signup` with a random throwaway password (same exposure, and the probe holds a password); (c) keep check 4 as it is and move the hook's proof elsewhere (the Management API reads hook config, but needs a personal access token the repo does not hold). Check 4 is unchanged in this lane: sign-up enabled, or Google enabled, still fails it, so Rollout 2.6 turns the nightly red until this is decided.
- 2026-12-02 · M3: the 18+ rule is "no `age_confirmed_at`, no `invited_at`, **and a Google identity**" (`identities` or `app_metadata.providers`), not the first two alone. An account made with the admin API and never invited (Studio's "Add user", every integration-test subject, possibly the App Review demo account) has neither stamp nor invite; under the literal rule it would owe the box at its next acceptance (privacy-v3), and on iOS it would get R12's "finish at apex-training.app" sentence with no way to tick it. Proof: with the literal rule, the existing `terms.integration.test.ts` fails 6 of 7 cases. The narrower rule keeps Decision "Only the new skip path gains an 18+ step".
- 2026-12-02 · M3: Google's declined consent screen returns as a bare `#error=access_denied&sb=` (GoTrue passes Google's `error` through as an OAuthError with an empty description, and `url.Values.Encode` drops it), indistinguishable by URL from any other bare refusal. `signInWithGoogle` marks the tab in sessionStorage (`lib/auth/googleReturn.ts`) and the landing takes the mark once; with it, the bare shape reads as a cancel, and without it the old generic text stands (the existing `linkError.test.ts` case is unchanged). `signup_disabled` and the hook's message are read from the fragment alone.
- 2026-12-02 · M3: the hook's refusal arrives with `error_code: "unknown"` on GoTrue v2.196, so it is matched by its exact message, in both redirect shapes (`access_denied` + `unknown`, or `server_error` if GoTrue's default branch takes it).
- 2026-12-02 · M3: `[auth.external.google]` is `enabled = false` with `env()` client id and secret. `enabled = "env(…)"` parses only when the variable is set; unset, the CLI refuses the whole file and the shared stack would not start. Trying Google locally is an uncommitted flip (DEPLOY_MULTI_USER.md §7, Local).
- 2026-12-02 · M3: passkeys are on locally with `rp_origins = ["http://localhost:5173"]` only: WebAuthn origins are exact, and worktree ports vary.
- 2026-12-02 · M3: `/api/signup` sends no password to `createUser`; GoTrue then sets a random 64-character one of its own that nobody holds, so the "no password until the mailbox owner sets one" property holds.
- 2026-12-02 · M3: two existing unit tests gained only fixture methods, no assertion changed: `signup.test.ts`'s mock admin has `createUser` (it records the stamp the create carries, and fails on `stampError`), and `terms-acceptance.test.ts`'s has `getUserById` (an invited email account). The handlers now call those admin APIs, so without them every POST case threw. Gate-protected paths, named here for the reviewer.
- 2026-12-02 · M3: the hook-message mapping is the pure `signUpRefusalMessage` in `linkError.ts`, which `AuthContext.signUp` calls; its unit test stands for R19's "AuthContext unit test", since `src/context` has no React test harness.
- 2026-12-02 · M3: `service_role` keeps execute on `hook_before_user_created` (only anon, authenticated and public are revoked, as Supabase documents): `prod-schema-check.mjs` finds functions through PostgREST's schema with the service key. The function reads and writes nothing.
- 2026-12-02 · M3: each provider button has its own error line id (`passkey-error`, `google-error`); a Google click keeps the button busy, because success is the page leaving.
- 2026-12-02 · M1: the R6 stack-locked proof is `api/__tests__/integration/account-passkeys.integration.test.ts`; the local stack's `auth.webauthn_credentials.user_id` carries `ON DELETE CASCADE` to `auth.users`, so `DELETE /api/account` needs no sweep of its own.
- 2026-12-02 · M2: the passkey button sits under "Forgot password?", which belongs to the password form, behind the "or" divider; the Passkeys row in You → Account shows on the same rule as the sign-in option (settings report passkeys on), and the app re-reads the settings after every sign-in because a restored session never shows sign-in.
- 2026-12-02 · M2: the pure mappings live in ApexCore beside `AuthSettings` (`Passkeys.swift`: `Passkey`, `PasskeyFailure.from(errorCode:)`, `PasskeyOutcome.message`; `TermsAcceptanceRefusal.swift`), so a Linux session proves them. The classifier from `ASAuthorizationError`, `URLError` and the SDK's `AuthError` to `PasskeyFailure` needs Apple and SDK types, so it is `AuthService.passkeyFailure` in ApexAuth, tested in ApexTests.
- 2026-12-02 · M2: R12's sentence is chosen in `AppModel.acceptUpdatedTerms`, where the POST's error already becomes the screen's text; `TermsUpdateView` is unchanged.
- 2026-12-05 · M3 review: check 4 is unblocked with option (a) (orchestrator's decision). Sign-up off keeps the old checks exactly. Sign-up on sends `POST /auth/v1/otp` `{email: apex-signup-probe-<ts>-<pid>@example.invalid, create_user: true}`, no password, and passes only on 403 with the hook's exact message; any other answer fails, and a 2xx also prints an ACTION naming the probe address for deletion. Residual cost: a junk unconfirmed `.invalid` user, only when the hook is already missing. The Decision above ("blocked") stands as the record of why `/signup` could not be the probe; Rollout 2.6 no longer turns the nightly red.
- 2026-12-05 · M3 review: R18's SQL matches `PATCH /api/profile` as JS measures it: JS `trim()`'s whitespace set on both ends, and 80 UTF-16 code units cut on code-point boundaries, then trimmed again (a space at the cut is not kept), so every stored name is one PATCH takes unchanged. The whitespace constant is written with `\uXXXX` escapes in an `E''` string, not literal characters: U+2028 and U+2029 are line breaks to many tools, and invisible characters in a migration cannot be reviewed.
- 2026-12-05 · M3 review: the Back-from-Google e2e does not use `page.goBack()`. Playwright's Chromium does not restore from the back/forward cache (a `goBack()` reloads, so state resets and the test would pass without the fix). The test keeps the same document by answering the authorize navigation 204, checks the busy state and the Google-start mark, then delivers what a restore delivers, a `pageshow` with `persisted: true`, and checks a page marker survived (no reload).
- 2026-12-05 · M3 review: `acceptTerms` posts quietly and toasts itself for every failure but the 400 `age-confirmation-required`, rather than teaching `requestJson` a per-body exception; the predicate `isAgeConfirmationRefusal` moved from `AuthContext` to `api.ts` so both use one rule.
- 2026-12-05 · M3 review: `/api/signup`, when `createUser` answers 422 `email_exists` and the re-lookup (a substring search, first 50) still misses, falls through to `generateLink` as the pre-M3 flow did; the address is metered by the id `generateLink` returns, as before. Any other createUser failure with a missed re-lookup is still a 500.
- 2026-12-05 · M3 review: the iOS 400 body is pinned by the stack-locked `signup-hook.integration.test.ts` (a real unstamped account given Google's `app_metadata.providers`, as GoTrue records one), with the same `fixture()` contract `ios-read` uses. ApexCore's `FixtureContractTests` decode `profile.json` with `Decodable`, which ignores the new `ageConfirmationRequired` key; no Swift test asserts the key set.
- 2026-12-05 · M3 second review: the pre-flip hook proof (Rollout 2.5, DEPLOY §7 step 5) is a service-role `POST /auth/v1/admin/generate_link` `{"type":"invite","email":"apex-hook-probe-<ts>@example.invalid"}`, not the `/otp` probe: with sign-ups off GoTrue answers `/otp` 422 `signup_disabled` before the hook (`signup.go`), while `mail.go`'s invite branch never checks `DisableSignup`. generate_link mails nothing, so a missing hook leaves one user and no mail. `/otp` stays the post-flip proof (step 6, and the nightly). The stack-locked `signup-hook.integration.test.ts` sends that exact request shape; the local stack has sign-ups on, which generate_link ignores either way.
- 2026-12-05 · M3 second review: Rollout reordered to apply phase61 before the merge (2.2), then `shipit` and the babysitter (2.3), then the hook (2.4): `merge-babysit.sh` holds a migration PR until production has its migration. Safe ahead of the code: the hook is unattached until 2.4, and the name rule touches only new users.
- 2026-12-05 · M3 second review: check 4 names the hook MISSING, with the Auth Hooks fix, for any `/otp` answer from past the hook: a 2xx (the user is committed, and its address is named for deletion), a 400 `email_address_invalid` or a 500 "Error sending … email" (GoTrue creates and mails in one transaction, so those roll the user back and nothing is named). Any other non-403 stays "not provably on".
- 2026-12-05 · M3 second review: `scripts/supervisor-report.sh` (held automation) gains its own un-indented ACTION for a failed `/otp` probe, naming Auth Hooks and, when the check printed one, the probe address: the sweep indents the check's output, so the check's own `ACTION delete the probe user` never reached supervisor.yml's `^ACTION`. The split is on the probe's line (`✗ POST /auth/v1/otp`); any other ✗ in the sign-up section keeps the Sign In / Up wording, so sign-up-off failures read as before and a pin drift alongside a hook failure gets both lines. Added to M3's Owns.
- 2026-12-05 · M3 second review: `signup.test.ts` "sends no link when the attestation cannot be recorded" now proves a failed `createUser` (the new-address stamp), not the pending path's `updateUserById` stamp it was written for. No fixture-only change can restore that: a new address is no longer stamped by `updateUserById`, so reaching it needs a pending user, which is a change to the case, not the fixture. Left as it is; the pending-path stamp failure is proven in `signup-create-user.test.ts` (500, no mail; disabling the `stampErr` branch fails it and nothing else).
- 2026-12-05 · M3 process: three requirement edits were made in the lane and need Shane's review in the PR. R15: the hook's probe changed to `/otp` (by the orchestrator), because GoTrue validates a `/signup` password before the hook. R16: narrowed to require a Google identity, so admin-created, never-invited accounts are not stranded at the terms gate. R18: the name rule's parity with `PATCH /api/profile`.
- 2026-12-02 · M2: the You entry also needed `YouServices.swift` (a `passkeys: PasskeysModel?` field and `YouRoute.passkeys`), because the route enum and the services struct live there. No other behaviour in that file changed.
- 2026-12-02 · M2: the new snapshots are a new file, `ApexTests/PasskeySnapshotTests.swift`, so no existing test file changed; `testSignInScreen`'s reference is untouched and still passes.
- 2026-12-02 · M2: app-store.md's new resubmission step is numbered 4a, so the existing "step 5", "step 6" references stay true.
- 2026-12-02 · M2 review fixes: the two passkey gates are now pure reads a unit test can see, `AppModel.passkeyOptions` (sign-in) and `YouServices.visiblePasskeys` (the You row), and the mock gained `-apexMockPasskeysSettingsOff` (a list exists, the settings say off), because the mock's `auth == nil` path never ran the settings read.
- 2026-12-02 · M2 review fixes: set-password's acceptance POST no longer drops an 18+ refusal. The password still lands and the flow still goes on; the sentence is kept as `AppModel.termsRefusal` and the terms screen the gate puts up next opens on it (`TermsUpdateView(refusal:)`). The mock's set-password now sends that POST too, as the live one does. Sending the athlete back to set-password instead would strand a password that is already set.
- 2026-12-02 · M2 review fixes: the Passkeys copy no longer assumes a password (a Google-born account may have none): the hint says "with nothing to type", Remove says "You can still sign in with your password, if you have set one, or another passkey."
- 2026-12-02 · M2 review fixes: SwiftUI presents `.alert` through UIAlertController, which drops the rename field's and Save's accessibility identifiers, so the rename UI test queries inside `app.alerts["Rename passkey"]`. The identifiers stay in the view, harmless.

## Session log
- 2026-12-02 · M3 built in `feat/google-signin-web`: phase61 (hook + `handle_new_user` name rule), `config.toml` blocks, create-then-invite `/api/signup`, the 18+ step, Google on the card, the OAuth return sentences, DEPLOY §7. Check 4 is blocked (Decisions). Read GoTrue master `signup.go`, `magic_link.go`, `external.go` (`redirectErrors`, `getErrorQueryString`), `provider/oauth.go`, `admin.go`, `hookserrors`; probed the local stack.
- 2026-12-02 · Spec written, then revised for the reviewer's 14 findings. Also read GoTrue `signup.go`, `magic_link.go` and `resend.go` (the pending-address exposure, Rollout 3).
- 2026-12-02 · Spec first draft. Before writing it, read GoTrue master: `mail.go` adminGenerateLink, `hooks.go`, `v0hooks.go`, `admin.go` and `settings.go`. Verified the Supabase passkey API in supabase-js 2.119 and supabase-swift 2.55.1. Fetched guideline 4.8 verbatim.

## Learned

## Next brief
**Google on iOS, with Sign in with Apple** (guideline 4.8):
- `ASWebAuthenticationSession` via supabase-swift `signInWithOAuth(provider:redirectTo: apextraining://auth)`. No new dependency, PKCE already on.
- Sign in with Apple through `ASAuthorizationAppleIDProvider` and `signInWithIdToken`, which needs the `applesignin` entitlement (held).
- Registering apex-training.app's Resend sender with Apple's Private Email Relay.
- Revoking the Apple token on `DELETE /api/account`, which needs a new `.p8` secret.
- The 18+ box in iOS `TermsUpdateView`, because an account could then be born on iOS.
- The app-store.md 4.8 line rewritten.

The hook must also admit `provider = 'apple'`, and check 4's provider set must grow to match. Start only after 1.1.0 is approved and this feature's replan has merged.
