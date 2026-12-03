# Google and passkey sign-in — validation

How each requirement is proven. These proofs were written before the code,
with the requirements.

## Gate
`npm run agent:check` on every commit (the Stop hook enforces it). M2 adds an
`xcodebuild` unit + UI run on one simulator, plus the snapshot suite.

## Requirement proofs

| Req | Proof | Kind | Status |
|---|---|---|---|
| R1 | Web: `src/lib/auth/__tests__/settings.test.ts`. Settings on/off map to the buttons, and a non-200 response or a thrown fetch hides both. `passkey-signin.spec.ts` and `google-signin.spec.ts` "absent when settings say off". iOS: `AuthSettingsTests` for present, absent and malformed input, and `SignInView` without `PasskeyOptions` rendering no button (the unchanged snapshot). | unit · e2e | not proven |
| R2 | Web: `auth-providers.css` uses only `var(--…)` tokens, with no hex except inside the Google mark's SVG, checked by a unit test that reads the file. `src/styles/app.css` is not in the diff. Shots `auth-card-providers` in `shots-phone` and `shots-desktop`. iOS: the sign-in snapshot with the passkey option. | unit · screenshot | not proven |
| R3 | `src/lib/auth/__tests__/appleDevice.test.ts` UA table. `passkey-signin.spec.ts`: visible with a macOS Chrome UA, absent with Windows Chrome, absent in Create account mode, absent when `PublicKeyCredential` is deleted by an init script. | unit · e2e | not proven |
| R4 | `passkey-signin.spec.ts`. The routed `/auth/v1/passkeys/authentication/options` and `/verify` sign in, with a CDP virtual authenticator, or a stubbed `navigator.credentials.get` if CDP is unavailable. A `NotAllowedError` shows no `.auth-error`, and a verify 400 shows the sentence. | e2e | not proven |
| R5 | `passkey-signin.spec.ts` "profile section", run against routed `GET/PATCH/DELETE /auth/v1/passkeys` and registration options/verify. It lists two passkeys, adds one, renames one, and removes one only after the confirmation, which names it. It is absent on a Windows UA. | e2e | not proven |
| R6 | `api/_lib/handlers/__tests__/account.test.ts`. The export includes `passkeys` with exactly id, friendly_name, created_at and last_used_at. A list failure yields `[]` and a 200. | unit | not proven |
| R7 | `SmokeUITests.testPasskeySignInSignsIn` (mock): `signin.passkey` exists and tapping it reaches the signed-in tab bar. `AuthServicePasskeyTests`: canceled maps to silent and other errors map to a sentence (outcome mapping only; the SDK call is injected). | UI test · unit | not proven |
| R8 | `SmokeUITests.testPasskeysListAddsAndRemoves` (mock): You → Account → Passkeys, add one (the list grows), remove it with a confirmation (the list shrinks). | UI test | not proven |
| R9 | The two UI tests above pass with `-apexMockPasskeys` and no local server. | UI test | not proven |
| R10 | `docs/ios/app-store.md` diff: the §2 4.8 line and the §7 passkey note, recording step and build step. Shane reads it in the M2 PR. | review | not proven |
| R11 | `google-signin.spec.ts`. The button appears in both modes, and clicking it navigates to `**/auth/v1/authorize?provider=google&redirect_to=<origin>` (captured by `page.route`). A `#access_token=…` landing signs in. `supabaseClient.ts` has no `flowType: 'pkce'` (the unit test from M1 asserts the options object). | e2e · unit | not proven |
| R12 | Live stack (stack-locked): a confirmed email user, then an id-token sign-in with a matching verified email, gives one `auth.users` row and two identities. If the local stack cannot mint a Google id token, Shane proves this in production rollout step 2.9 with his own Gmail account, which already has an Apex account. | integration · production check | not proven |
| R13 | `api/_lib/handlers/__tests__/signup.test.ts`: new address → `createUser` then `generateLink`; pending address → `generateLink` only; a createUser "already registered" race → `generateLink`. Stack-locked integration `e2e/live/signup-hook.spec.ts` (or `scripts/__tests__`) with the hook on: public `signUp` → 403 with the hook message; new-address `signInWithOtp` → refused; `/api/signup` → user created and invite generated; an existing password sign-in → session. | unit · integration | not proven |
| R14 | `termsAcceptance.test.ts`: an email account needs no body; an unstamped Google account → 400 `age-confirmation-required`, then 200 with a stamp; a stamp failure → 500 with no ledger row; an already-stamped Google account → 200 with no body. `profile.test.ts`: `ageConfirmationRequired` for each case. `google-signin.spec.ts` "terms gate asks 18+": the box shows and Accept stays disabled until it is ticked, and the POST body has `ageConfirmed: true`. | unit · e2e | not proven |
| R15 | `linkError.test.ts`: `access_denied`, `signup_disabled` and the hook's message each map to their sentence, never `expiredMessage`. `google-signin.spec.ts` covers the `?error=access_denied` landing. | unit · e2e | not proven |
| R16 | Live stack: an insert into `auth.users` with `raw_user_meta_data = {"full_name":"Ada Lovelace"}` gives `profiles.display_name = 'Ada Lovelace'`; without it, the email prefix (the existing rule). This is a stack-locked SQL test. | integration | not proven |
| R17 | Review of the M1, M2 and M3 diffs by the `reviewer` agent, against Article V: no new banner, toast, badge, post-sign-in sheet or default-on control. Grep the diffs for new tip ids (none). | review | not proven |

## Beyond the gate
- **The real passkey ceremony.** Neither CI nor a simulator can run it against
  apex-training.app (it needs the AASA and a device). After rollout step 1,
  Shane runs it on the resubmission TestFlight build:
  1. Add a passkey on the iPhone.
  2. Sign out, then sign in with it.
  3. Sign in on the Mac in Safari and in Chrome with the synced passkey.
  4. Remove it.
- **The real Google round trip.** This is production rollout step 2.9, by
  Shane:
  1. A fresh Google account creates an account and sees the terms gate with
     the 18+ box.
  2. `raw_app_meta_data.age_confirmed_at` is set.
  3. His own Gmail account lands in his existing account.
- **The `app-verifier` agent** drives the web card at the lane's port after M1
  and after M3, and reports with screenshots.

## Done means
Every milestone box in `plan.md` checked, every proof above proven, every PR
merged, `scripts/git-tidy.sh --yes` run, the Next brief filled in, and the
replan opened (`docs/workflow-essentials.md`, "Replanning").
