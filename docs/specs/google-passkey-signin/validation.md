# Google and passkey sign-in — validation

How each requirement is proven. These proofs were written before the code,
with the requirements.

## Gate
`npm run agent:check` on every commit (the Stop hook enforces it). M2 adds an
`xcodebuild` unit + UI run on one simulator, plus the snapshot suite.

## Requirement proofs

| Req | Proof | Kind | Status |
|---|---|---|---|
| R1 | `src/lib/auth/__tests__/settings.test.ts`: on, off, a non-200 response and a thrown fetch, with the last two hiding everything. `passkey-signin.spec.ts` "absent when settings say off". | unit · e2e | proven (M1, `settings.test.ts`; `passkey-signin.spec.ts` "is absent when GoTrue says passkeys are off") |
| R2 | A unit test reads `auth-providers.css`: every colour is `var(--…)`, and the only hex values are inside the Google mark's SVG. `git diff --stat` has no `src/styles/app.css`. Shots `auth-card-providers` in `shots-phone` and `shots-desktop`. | unit · screenshot | proven (M1, `auth-providers-css.test.ts`; no `src/styles/app.css` in the diff; shots `auth-card-providers-{phone,desktop}` from the mock spec, see plan Decisions) |
| R3 | `appleDevice.test.ts` UA table. `passkey-signin.spec.ts`: visible with a macOS Chrome UA; absent with Windows Chrome, in Create account mode, and with `PublicKeyCredential` deleted by an init script. | unit · e2e | proven (M1, `appleDevice.test.ts`; `passkey-signin.spec.ts` Mac visible, Windows / Create account / no `PublicKeyCredential` absent, each absence checked only after the dev bridge reports the settings answer applied, or after the button was visible; each fails with its gate removed) |
| R4 | `passkey-signin.spec.ts`: routed `/auth/v1/passkeys/authentication/options` and `/verify` sign in, using a CDP virtual authenticator, or a stubbed `navigator.credentials.get` if CDP is unavailable. A `NotAllowedError` shows no `.auth-error`; a verify 400 shows the sentence. | e2e | proven (M1, `passkey-signin.spec.ts` with a CDP virtual authenticator: "signs in through options → the authenticator → verify", "a refused verification…", "a dismissed sheet (NotAllowedError)…"; `passkeyErrors.test.ts`) |
| R5 | `passkey-signin.spec.ts` "profile section", against routed `GET/PATCH/DELETE /auth/v1/passkeys` and registration options/verify: it lists two, adds one, renames one, and removes one only after the confirmation, which names it. The hint text is present. The section is absent on a Windows UA. | e2e | proven (M1, `passkey-signin.spec.ts` "Profile → Passkeys" list/add/rename/remove-after-named-confirm, hint, absent on Windows; a remove GoTrue answers 404 drops the row with no error, and one whose answer fails reloads the list and claims only that removal is unconfirmed) |
| R6 | The `account.ts` unit test covers exact fields, and a list failure → `passkeys: null, passkeysUnavailable: true` with a 200. `supabaseAdmin` options unit test (experimental.passkey). A stack-locked check: a row inserted into the local `auth.webauthn_credentials` is listed through the real admin client, and gone after `DELETE /api/account`. | unit · integration | proven (M1, `account-passkeys.test.ts`; `supabaseAdmin-passkeys.test.ts`, which pins the list reaching GoTrue rather than the ignored flag, see Decisions; stack-locked `account-passkeys.integration.test.ts`) |
| R7 | `scripts/__tests__/auth-redirect-check.test.ts`: `passkeys_enabled` true and false both pass and are printed. | unit | proven (M1, `auth-redirect-check.test.ts` "passes with passkeys_enabled either way, and prints which") |
| R8 | `AuthSettingsTests`: present, absent and malformed. A failed read gives passkeys off (AppModel unit test or mock launch arg). | unit | proven (M2, AuthSettingsTests; PasskeyTests.testTheMockSwitchTurnsThePasskeyOptionOn and testSettingsOffHidesBothEntriesThoughABackendExists; SmokeUITests.testPasskeysStayHiddenWhenTheSettingsSayOff with -apexMockPasskeysSettingsOff, a backend present and the settings off) |
| R9 | `SmokeUITests.testPasskeySignInSignsIn` (mock): `signin.passkey` exists, and tapping it reaches the signed-in tab bar. The outcome-mapping unit tests: canceled → silent, others → a sentence. The new snapshot with the option; `testSignInScreen` unchanged. | UI test · unit · screenshot | proven (M2, SmokeUITests.testPasskeySignInSignsIn; PasskeyOutcomeTests; PasskeyTests; PasskeySnapshotTests.testSignInScreenWithPasskey; ScheduleSnapshotTests.testSignInScreen unchanged) |
| R10 | `SmokeUITests.testPasskeysListAddsAndRemoves` (mock): You → Account → Passkeys; adding one grows the list; removing it after the confirmation shrinks it. | UI test | proven (M2, SmokeUITests.testPasskeysListAddsAndRemoves, which also renames one to "Mac" through the menu and the alert) |
| R11 | Both UI tests pass with `-apexMockPasskeys` and no local server. | UI test | proven (M2, SmokeUITests.testPasskeySignInSignsIn and testPasskeysListAddsAndRemoves with -apexMockPasskeys, no server) |
| R12 | A unit test on the terms error mapping: `age-confirmation-required` gives the apex-training.app sentence. | unit | proven (M2, TermsAcceptanceRefusalTests; with -apexMockTermsAgeRequired: PasskeyTests.testTheTermsScreenNamesTheFixForAnAgeRefusal and testSetPasswordKeepsAnAgeRefusalForTheTermsScreen, SmokeUITests.testTermsAgeRefusalNamesTheFix and testSetPasswordAgeRefusalShowsOnTheTermsScreen) |
| R13 | `grep` in the M2 diff of `docs/ios/app-store.md` finds the §2 4.8 reason and the §7 passkey note, recording step and build step. Shane's read is beyond the gate. | check | proven (M2, grep of the app-store.md diff: §2 4.8 reason, §7 registration sentence, recording step 2, step 4a) |
| R14 | `google-signin.spec.ts`: the button shows in Sign in mode, and in Create account only with `disable_signup` false. Clicking it navigates to `**/auth/v1/authorize?provider=google&redirect_to=<origin>` (captured by `page.route`). A `#access_token=…` landing signs in. The `supabaseClient` options test asserts no `flowType: 'pkce'`. | e2e · unit | proven (M3, `google-signin.spec.ts`: both modes when on, absent from Create account with sign-ups closed, absent when off, the authorize navigation's `provider=google` and `redirect_to` with no PKCE challenge, and the fragment it returns signing in; `supabaseClient-oauth.test.ts` pins the implicit flow) |
| R15 | `signup.test.ts`: a new address → `createUser` (with the stamp) then `generateLink`; a pending address → `generateLink` only; a 422 race and a 500 race → re-lookup, then the pending path or a 500. The stack-locked hook integration test covers: public `signUp` → 403 with the hook's message; new-address `signInWithOtp` → refused; `/api/signup` → user created and stamped; an existing password sign-in → a session. `auth-redirect-check.test.ts` check-4 cases. | unit · integration | not proven (M3: `signup-create-user.test.ts`, `signup.test.ts` and the stack-locked `signup-hook.integration.test.ts` are green; the `auth-redirect-check.test.ts` check-4 cases are blocked, see plan Decisions) |
| R16 | `termsAcceptance.test.ts`: an invited email account needs no body; an unstamped Google-born account gets 400, then 200 with a stamp; a stamp failure → 500, no row; a user-read failure → 500, no row; an already-stamped account → 200. `profile.test.ts`: `ageConfirmationRequired` for each case, plus an omitted field on a read failure. `google-signin.spec.ts` "terms gate asks 18+": the box shows and Accept stays disabled until it is ticked; the POST body has `ageConfirmed: true`; a 400 from a gate that started without the flag reveals the box. | unit · e2e | proven (M3, `terms-acceptance-age.test.ts`: invited needs no body, Google-born 400 with the exact iOS body then 200 and a stamp before the row, stamp and read failures 500 with no row, stamped 200, GET field per case and omitted on a read failure; `google-signin.spec.ts` "terms gate asks 18+" both ways. The rule adds "a Google identity", see plan Decisions) |
| R17 | `linkError.test.ts` with GoTrue's real shapes, `#error=access_denied&error_code=signup_disabled&error_description=…`, the hook's message, and Google's consent denial (no `error_code`). Each gets its own sentence, never `expiredMessage`. `google-signin.spec.ts` covers the access_denied landing. | unit · e2e | proven (M3, `linkError-google.test.ts` with GoTrue's fragment shapes, each its own sentence and never the expired one; `google-signin.spec.ts` declined-consent and signups-closed landings) |
| R18 | The stack-locked SQL test: `full_name` 'Ada Lovelace' → that name; `'  '` and `''` → the email prefix; 200 characters → 80. | integration | proven (M3, `signup-hook.integration.test.ts` "names a new account…": full_name, name, padded, blank, empty, 200 → 80, explicit display_name wins) |
| R19 | `DEPLOY_MULTI_USER.md` names the test-key path, and the integration test runs `/api/signup` with Cloudflare's always-pass test secret. An `AuthContext` unit test covers the hook-message mapping. | integration · unit | proven (M3, DEPLOY_MULTI_USER.md §7 Local; `signup-hook.integration.test.ts` runs `/api/signup` with Cloudflare's always-pass secret; `linkError-google.test.ts` `signUpRefusalMessage`) |
| R20 | The `reviewer` agent's report on each milestone's diff names Article V and finds no new banner, toast, badge, post-sign-in sheet, default-on control or tip id. Proven at M1; M2 and M3 repeat the check in their own boxes. | review | proven (M1 reviewer report, R20: PASS) |

## Beyond the gate
- **The real passkey ceremony.** Neither CI nor a simulator can run it against
  apex-training.app (it needs the AASA and a device). After rollout step 1,
  Shane runs it on the resubmission TestFlight build. This also shows the AASA `webcredentials` path for real:
  1. Add a passkey on the iPhone.
  2. Sign out, then sign in with it.
  3. Sign in on the Mac in Safari and in Chrome with the synced passkey.
  4. Remove it.
- **The real Google round trip.** This is production rollout step 2.9, by
  Shane:
  1. A fresh Google account creates an account and sees the terms gate with
     the 18+ box.
  2. `raw_app_meta_data.age_confirmed_at` is set.
  3. His own Gmail account lands in his existing account, which shows Supabase's identity linking.
- **The `app-verifier` agent** drives the web card at the lane's port after M1
  and after M3, and reports with screenshots.

## Done means
Every milestone box in `plan.md` checked, every proof above proven, every PR
merged, `scripts/git-tidy.sh --yes` run, the Next brief filled in, and the
replan opened (`docs/workflow-essentials.md`, "Replanning").
