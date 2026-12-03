# Google and passkey sign-in — plan

How `requirements.md` gets built. A session's instruction is **implement until
every milestone box is checked and every `validation.md` row is proven and the
gate is green**, one PR per milestone, the babysitter between milestones.

**Owns:**
- **M1:** `src/lib/supabaseClient.ts` (the passkey opt-in only).
- **M1 and M3, shared:** these new files: `src/lib/auth/settings.ts` (the GoTrue settings reader), `src/lib/auth/appleDevice.ts`, `src/styles/auth-providers.css`, `src/components/auth/ProviderButtons.tsx` and `src/components/profile/PasskeysSection.tsx`.
- **M1 and M3, shared:** these existing files: `src/components/auth/LoginView.tsx`, `src/context/AuthContext.tsx`, `src/context/auth.ts`, and `src/components/profile/ProfileView.tsx` (mounting the section only).
- **M1:** `api/_lib/handlers/account.ts` (the export's passkey list).
- **The e2e specs:** `e2e/mock/passkey-signin.spec.ts` and `e2e/mock/google-signin.spec.ts`.
- **M2, iOS:**
  - `ios/Packages/ApexKit/Sources/ApexAuth/AuthService.swift`
  - `ApexFeatures/SignInView.swift`
  - a new `ApexFeatures/Profile/PasskeysView.swift` and its entry in `AccountViews.swift` / `YouTab.swift`
  - a new `ApexCore` `AuthSettings` decoder with tests
  - `ios/Apex/ApexApp.swift` and `AppModel.swift` (wiring)
  - `ios/Apex/Mock/MockEnvironment.swift`
  - `ios/ApexUITests/SmokeUITests.swift` (new cases only)
  - the sign-in snapshot reference
- **M2, docs:** `docs/ios/app-store.md` §2 and §7, `docs/ios/backend-changes.md`.
- **M3:**
  - a new `supabase/migrations/phaseN_signup_hook.sql`
  - `supabase/config.toml` (the Google, hook and passkey blocks)
  - `api/_lib/handlers/signup.ts`
  - `api/_lib/handlers/termsAcceptance.ts`
  - `api/_lib/handlers/profile.ts` (GET field only)
  - `src/components/legal/TermsGate.tsx`
  - `src/lib/auth/linkError.ts`
  - `src/lib/db/database.types.ts`, regenerated
  - `DEPLOY_MULTI_USER.md` (a Google / passkey rollout section)
  - tests beside each of these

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
- Supabase links a Google identity with a verified email to the existing user automatically (R12). That is its default, and this feature accepts it.

**Letting Google create accounts without reopening `/signup`.** Production keeps GoTrue sign-up off today because `/signup` has no Turnstile. Turning it on for Google needs a gate that admits only Google. Verified against GoTrue master on 2026-12-02:
- **The hook sees most creation paths.** `triggerBeforeUserCreated` runs for public `/signup`, `/invite`, `generate_link` (signup and invite types, new user only), and OAuth/id-token sign-ups (new account only, after the linking decision).
- **It cannot tell them apart.** The event carries only `metadata{uuid,time,name,ip_address}` and the user model.
- **It does not see admin create-user.** `adminUserCreate` never calls the hook.
- **It sits behind DisableSignup.** With sign-up off, the hook never runs.

So:
1. `/api/signup` creates a new address with `auth.admin.createUser({ email, email_confirm: false })` (no password) and only then calls `generateLink({ type: 'invite' })`. For an existing unconfirmed user, generate_link takes the no-hook branch (`mail.go`, `case InviteVerification` with `user != nil`). The pending-address path is unchanged.
2. `public.hook_before_user_created(event jsonb)` allows only `app_metadata.provider = 'google'` with a non-null email. Everything else gets `{error:{http_code:403, message:'Accounts are created at apex-training.app.'}}`. Grants: `supabase_auth_admin` executes it; `anon`, `authenticated` and `public` do not.
3. Rollout order (below): code first, then the hook, then sign-ups on, then the Google provider. Reversed, it would leave a window where `/signup` is open.

**The 18+ step for Google accounts.**
- Only `signup.ts` stamps `app_metadata.age_confirmed_at`. Operator invites (`provider = email`, no stamp) are vouched for by Shane, so the rule targets exactly the new skip path: **no stamp and provider ≠ email**.
- `GET /api/profile` reports `ageConfirmationRequired`.
- `TermsGate` shows `AgeCheckbox` when that is true.
- `POST /api/terms-acceptance` accepts `{ageConfirmed: true}` only as the attestation; the versions accepted stay the server's constants. It stamps through the admin client before it inserts the ledger row.
- iOS needs no box. A Google account can reach the app only after its first web acceptance, which stamps it. The server's 400 covers any other order.

**Display name.** The migration redefines `handle_new_user()` from its latest
body (`phase14_avatars.sql`), changing only the name expression to
`coalesce(display_name, full_name, name, email prefix)`.

## Milestones

Each milestone is one PR. M1 and M2 share no files and may be built in
parallel lanes; their PRs open one at a time. M3 starts from main after M1
merges, since both edit `LoginView.tsx` and `AuthContext.tsx`.

### M1 — Passkeys on the web
Delivers: R1, R2, R3, R4, R5, R6, R17
- [ ] `src/lib/auth/settings.ts`: one cached read of `/auth/v1/settings` returning `{ google, passkeys }`. Any failure gives `{ google: false, passkeys: false }`. Unit-tested for on, off, a non-200 response and a thrown fetch.
- [ ] `src/lib/auth/appleDevice.ts`: `isAppleOs(userAgent)` with a table test (iPhone Safari, iPad desktop UA, macOS Chrome, macOS Firefox, Windows Chrome, Android Chrome, empty).
- [ ] The supabase client opts into experimental passkeys. `AuthContext` gains `signInWithPasskey()` (cancel → null, other errors → a sentence) and `passkeys` list/add/rename/remove.
- [ ] `ProviderButtons` renders the "or" divider and the passkey button under the email form, in Sign in mode only, on R3's rule. The styles are in `auth-providers.css`.
- [ ] `PasskeysSection` is a `ProfileDisclosure` titled "Passkeys" in You → Account, on the Apple-OS + enabled rule. Remove confirms with the passkey's name.
- [ ] `GET /api/account` includes `passkeys: [{id, friendly_name, created_at, last_used_at}]` from the admin passkey list. An unavailable list gives `[]`, and the export does not fail.
- [ ] `e2e/mock/passkey-signin.spec.ts` covers: button visible on a macOS-Chrome UA and absent on Windows; absent when settings say off; a mocked options → verify round trip signs in; cancel shows no error; the Profile section lists, adds and removes against routed endpoints. It also takes shots of the card in both projects. `npm run agent:check` is green.

### M2 — Passkeys on iOS, and the resubmission docs
Delivers: R7, R8, R9, R10
- [ ] An `ApexCore` `AuthSettings` decodes `/auth/v1/settings` (`passkeys_enabled`, `external.google`). It is tested for present, absent and malformed input.
- [ ] `AuthService` gains `signInWithPasskey(anchor:)`, `registerPasskey(anchor:)`, `listPasskeys()`, `renamePasskey(id:name:)` and `deletePasskey(id:)`. The experimental SPI import stays in `ApexAuth`, and `ASAuthorizationError.canceled` maps to a silent outcome.
- [ ] `SignInView` takes an optional `PasskeyOptions` (sign-in closure). When it is set, the Sign in mode shows "Sign in with a passkey" (`signin.passkey`) under the submit, as an `ApexButton(.secondary)`, behind an "or" divider. Without it the screen is unchanged, and so is the opt-in snapshot.
- [ ] A Passkeys screen opens from You → Account: a list, Add, swipe or menu Rename, and Remove with confirmation, in `ApexUI` tokens only.
- [ ] Mock mode adds `-apexMockPasskeys` (the sign-in button and an in-memory list). `SmokeUITests` gains `testPasskeySignInSignsIn` and `testPasskeysListAddsAndRemoves`, run on one simulator.
- [ ] `docs/ios/app-store.md`: the §2 4.8 line gives its reason, and §7 gains the passkey review-note sentence, a recording step and the new build in "The resubmission, in order". `docs/ios/backend-changes.md` notes the settings read.

### M3 — Google on the web, and the account-creation guard
Delivers: R11, R12, R13, R14, R15, R16
- [ ] Migration `phaseN_signup_hook.sql` (N from `scripts/next-phase.sh` at PR time) adds `hook_before_user_created` with its grants and the `handle_new_user` name change, ending with the ledger stamp. The local stack reset is followed by `npm run db:types`.
- [ ] `supabase/config.toml` gains the following blocks. The secrets come from env, so with no Google keys in the environment the local stack still starts and Google shows as off.
  - `[auth.hook.before_user_created]` enabled, pointing at the function
  - `[auth.external.google]`, reading `env(...)` client id and secret
  - `[auth.passkey]` and `[auth.webauthn]` with `rp_id = "localhost"`
- [ ] `signup.ts` creates new addresses with `admin.createUser` before `generateLink`, and a duplicate-create race falls through to the invite. Unit tests cover the new path, the pending path and the race.
- [ ] The local stack, with the hook on and sign-ups enabled, proves each creation path:
  - public `auth.signUp` → 403 hook message
  - `signInWithOtp` for a new address → refused
  - `/api/signup` → invite mail with the user created
  - an existing user's password sign-in → unaffected

  The proof is a stack-locked integration test.
- [ ] `profile.ts` GET adds `ageConfirmationRequired`. `termsAcceptance.ts` enforces R14, and its unit tests cover an email account (no box), an unstamped Google account (400 without, 200 and a stamp with), a stamp failure (no row) and an already-stamped Google account.
- [ ] `TermsGate` shows `AgeCheckbox` on that flag. `ProviderButtons` adds "Continue with Google" (Google "G", label per Google's branding rules) in both modes. `AuthContext.signInWithGoogle()` calls `signInWithOAuth` with `redirectTo: publicOrigin()`.
- [ ] `linkError.ts` maps OAuth return errors (`access_denied`, `signup_disabled`, the hook's 403) to their own sentences before its "invalid → invite expired" rule.
- [ ] `e2e/mock/google-signin.spec.ts` covers: the button in both modes when settings say on, and none when off; the authorize request carrying `provider=google` and `redirect_to`; a hash landing signing in; `staleTerms: 'never'` with the age flag showing the box and posting `ageConfirmed`; an `error=access_denied` landing showing R15's sentence.
- [ ] `DEPLOY_MULTI_USER.md` gains the rollout section below, and `npm run agent:check` is green.

## Rollout (Shane, production, in this order)
1. **Passkeys (before the M2 build is archived).** Dashboard → Authentication → Passkeys: enable; RP display name `Apex`; RP ID `apex-training.app`; origins `https://apex-training.app`. Then confirm that `GET https://<ref>.supabase.co/auth/v1/settings` shows `"passkeys_enabled": true`. A privacy version that covers passkeys must be live first.
2. **Google.** These steps must run in this order:
   1. Write and publish the privacy text (the draft is below).
   2. Merge M3 and wait for the deploy.
   3. Apply the migration (`prod-schema-check.mjs` before and after).
   4. Dashboard → Auth Hooks → Before User Created → `public.hook_before_user_created`.
   5. Check from a shell that a public `signUp` for a throwaway address gets 403.
   6. Turn on "Allow new users to sign up".
   7. Create the Google Cloud OAuth client: Web, origin `https://apex-training.app`, redirect `https://<ref>.supabase.co/auth/v1/callback`.
   8. Enable the Google provider in Supabase.
   9. Do one real sign-up with a fresh Google account.
3. **Dashboard "Invite user" stops working once the hook is on.** It goes through `/invite`, which the hook refuses. Operator invites go through apex-training.app's Create account form instead, or through `admin.createUser` followed by "Send invite" for an existing user.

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
- 2026-12-02 · The 18+ rule targets "no stamp and provider ≠ email". Shane's operator invites are already exempt (terms-v2 LEGAL REVIEW note), so only the new skip path gains a step.
- 2026-12-02 · `POST /api/terms-acceptance` gains an optional body, `{ageConfirmed}`, and nothing else. The versions stay the server's, which keeps the handler's no-client-assertion rule.
- 2026-12-02 · No sign-up cap for Google. The cap exists to protect mail volume, and Google sign-ups send none. Revisit if abuse shows up in `auth.users`.
- 2026-12-02 · The Google button follows Google's branding rules (the unmodified "G" and "Continue with Google") on Apex's secondary-button surface. This is the one colour that is not from Apex's palette.

## Session log
- 2026-12-02 · Spec written. Before writing it, read GoTrue master: `mail.go` adminGenerateLink, `hooks.go`, `v0hooks.go`, `admin.go` and `settings.go`. Verified the Supabase passkey API in supabase-js 2.119 and supabase-swift 2.55.1. Fetched guideline 4.8 verbatim.

## Learned

## Next brief
**Google on iOS, with Sign in with Apple** (guideline 4.8):
- `ASWebAuthenticationSession` via supabase-swift `signInWithOAuth(provider:redirectTo: apextraining://auth)`. No new dependency, PKCE already on.
- Sign in with Apple through `ASAuthorizationAppleIDProvider` and `signInWithIdToken`, which needs the `applesignin` entitlement (held).
- Registering apex-training.app's Resend sender with Apple's Private Email Relay.
- Revoking the Apple token on `DELETE /api/account`, which needs a new `.p8` secret.
- The 18+ box in iOS `TermsUpdateView`, because an account could then be born on iOS.
- The app-store.md 4.8 line rewritten.

Start only after 1.1.0 is approved and this feature's replan has merged.
