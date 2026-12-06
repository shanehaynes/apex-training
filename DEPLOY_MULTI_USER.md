# Multi-User Rollout Runbook

Ordered steps to take Apex Training from single-user to multi-user. The code
in this repo is ready; these are the Supabase-dashboard and Vercel steps only
you can do. **Order matters** — each phase keeps the app working for you
throughout.

## 1. Dashboard prep (before anything else)

1. Supabase Dashboard → Authentication → Users → **Add user**:
   `shanehaynes.sah@gmail.com`, set a password, check **Auto Confirm User**.
   (phase9 aborts if this user doesn't exist — it backfills all existing data
   to your account by this email.)
2. Authentication → Sign In / Up: turn **off** "Allow new users to sign up"
   (invite-only; email+password sign-in keeps working). `/api/*` has no user
   allowlist behind this toggle and `handle_new_user()` provisions a profile
   for every new `auth.users` row, so with it on a stranger gets a working
   account — and docs/ios/app-store.md rests App Review guideline 5.1.1 on it
   being off. `scripts/auth-redirect-check.sh` reads it back (it needs the anon
   key from `.env.local` for that check) and refuses to call it closed on
   anything but GoTrue's `422 signup_disabled`. §7 turns it back on for
   Google, behind a Before User Created hook; the check then proves the hook
   instead.
3. Authentication → URL Configuration. **Read this twice — it is the one step
   that has actually gone wrong.** "Your production Vercel URL" is ambiguous,
   and the wrong reading breaks every invite you will ever send:
   - **Site URL:** `https://apex-training.app` — the public
     custom domain. **Not** `apex-training-<something>.vercel.app`. Those are
     Vercel's generated project aliases, they sit behind Deployment Protection,
     and every mailed link is built from Site URL — so an invitee clicking one
     gets Vercel's login page demanding they create a *Vercel* account, and
     never reaches Apex at all.
   - **Redirect URLs:** `https://apex-training.app/**`,
     `http://localhost:5173/**`, and `http://localhost:*/**` (worktree dev
     ports from `dev/port.mjs`). The production domain must be here as well as
     in Site URL: anything the app passes as `redirect_to` and that is not on
     this list is *silently* swapped for Site URL, with no error anywhere —
     which is how "Forgot password?" can break in production while invites
     look fine. Do not add preview domains; previews are SSO-walled by design.
   - **For the iOS app** (docs/ios/architecture.md §4), two more entries:
     `https://apex-training.app/auth/callback` (the app's
     password-reset `redirectTo`; the `/**` glob covers it, listed so it is
     not removed by accident) and `apextraining://auth` (the app's own scheme,
     used by the invite hand-off below). A scheme is dropped as silently as a
     path when it is missing.

   Prove it, rather than trusting the form:

   ```bash
   scripts/auth-redirect-check.sh
   ```
4. Copy your new auth user's UUID (Users list → click the row). In Vercel →
   Project → Settings → Environment Variables, add
   `SEED_SOURCE_USER_ID=<that uuid>` (all environments). Add it to
   `.env.local` too.

## 2. Run phase9 (non-breaking)

SQL Editor → paste `supabase/migrations/phase9_multi_user.sql` → run.

Everything existing is assigned to your account, with a temporary
`DEFAULT <your uid>` on `user_id` so the currently-deployed (pre-auth) code
keeps writing correctly as you. Verify the live site still works exactly as
before.

## 3. Deploy the code in this repo

`git push` → Vercel deploy. Then sign in as yourself. Verify:

- Login persists across reloads (close the tab, reopen — still signed in).
- Your calendar, tracker, library, and coach all behave as before.
- The avatar button shows left of APEX; the profile page opens; password
  change works; the ICS URL in the profile loads in a browser.

## 4. Run phase10 (lockdown) — only after step 3 is confirmed

SQL Editor → `supabase/migrations/phase10_rls_lockdown.sql` → run.

Drops the temporary defaults and every anon read-all policy. Sanity check:
an incognito window on the site shows the login screen, and the old
`/api/calendar-feed` URL **without** a token now returns 401 (update your
calendar subscription to the tokened URL from your profile page).

## 5. Invite the others

Run `scripts/auth-redirect-check.sh` first — a green check here is what makes
the rest of this section true, and step 1.3 is easy to get wrong.

Authentication → Users → **Invite user**. This is the only invite: the email
carries the iOS app's TestFlight public link, so nobody is added in App Store
Connect. Supabase is the gate, and TestFlight's public link only hands out the
binary, which is useless without an account.

One-time setup:

- App Store Connect → TestFlight → an **external** group → enable **Public
  Link**. External builds pass Beta App Review (the first build of each
  version; usually about a day) before the link installs them.
- Custom SMTP, which Supabase requires before it lets you edit a template.
  Auth mail goes out through [Resend](https://resend.com) as
  `invites@apex-training.app`: the domain is registered at Cloudflare and
  verified in Resend (its DKIM `resend._domainkey` and SPF/MX `send` records
  live in Cloudflare DNS). Authentication → Emails → **SMTP Settings**:
  host `smtp.resend.com`, port `465`, username `resend`, password a Resend
  API key with *Sending access* limited to that domain. Supabase's own
  hourly cap then sits under Authentication → Rate Limits.
- Replies: Cloudflare → Email Routing forwards `invites@` and `support@`
  `apex-training.app` to Shane's Gmail. Aliases only receive; sending is
  Resend's job.
- Authentication → Emails → Templates → **Invite user**: subject
  `You're invited to Apex Training`, body from
  [supabase/templates/invite.html](supabase/templates/invite.html) with
  `TESTFLIGHT_PUBLIC_LINK` replaced by the real link. The file keeps the
  placeholder because the repo is public. Send yourself an invite and check
  Gmail's "Show original" for SPF, DKIM and DMARC PASS.

Each invitee:

1. Clicks the email link → lands on the set-password screen. On an iPhone
   with the Apex app installed, that screen also offers **Open in the Apex
   app**, which finishes set-password in the app (the same link opened on a
   laptop simply continues on the web). A password reset *requested from the
   app* works only on that phone: the reset code is bound to the device that
   asked for it, so opening that email on a desktop is a dead end by design —
   ask for the reset from the web instead.
2. Gets a random animal avatar automatically.
3. Sees the "Copy Shane's recurring workouts" banner — one click copies your
   recurring events + the exercises they reference. It's one-time and safe to
   double-click.

Password managers (iCloud Keychain / Google) will offer to save the password
at set-password time — that's what enables Face ID / Touch ID sign-in later.

## 6. Open sign-up (optional, web)

Anyone can then create an account from the web's **Create account** tab.
GoTrue's own sign-up stays **off** (step 1.2 and `scripts/auth-redirect-check.sh`
are unchanged): Supabase's CAPTCHA setting would also gate password sign-in,
which every shipped iOS build does without a token. Instead the tab posts to
`/api/signup` ([handlers/signup.ts](api/_lib/handlers/signup.ts)), which
verifies a Cloudflare Turnstile token and sends the address a Supabase
*invite* over Resend from `invites@` — at most 3 per address and 50 in all
per UTC day. It takes no password: the link lands on the set-password screen
like any invite, so nobody can squat an address with a password of their
own before its owner proves it. Leave Authentication → Attack Protection →
CAPTCHA **off**.

1. Cloudflare → Turnstile → **Add widget**: hostname `apex-training.app`,
   mode Managed.
2. Vercel → Environment Variables (Production): `VITE_TURNSTILE_SITE_KEY`
   (the site key) and `TURNSTILE_SECRET_KEY` (the secret), then redeploy —
   the site key is baked into the bundle at build time.
3. Create an account on the web with a fresh address: the mail arrives,
   its link lands on the set-password screen, and the account works on the
   web and in the iOS app.

Unset both variables to close it again; the tab goes back to saying
"invite only". The iOS app stays sign-in only until it gets its own
create-account screen.

## 7. Google sign-in and passkeys (web; passkeys on iOS too)

[docs/specs/google-passkey-signin](docs/specs/google-passkey-signin/plan.md).
Both buttons read GoTrue's public settings, so the code ships with nothing
visible; each dashboard switch below is the go-live. Google may create
accounts, so GoTrue's sign-up has to come **on** for it, and a Before User
Created hook (`phase61_signup_hook.sql`) then refuses every other way GoTrue
could create one: public `/signup`, `/otp` for a new address, `/invite`.
`/api/signup` keeps working because it creates users with the admin API,
which the hook does not see. A Google-born account is asked to confirm it is
18+ at the terms gate.

In this order (reversed, there is a window where `/signup` is open):

1. **Passkeys** (before the iOS resubmission build is archived). A privacy
   version that covers passkeys must be live first. Authentication →
   Passkeys: enable; RP display name `Apex`; RP ID `apex-training.app`
   (it can never change once anyone enrolls); origin `https://apex-training.app`.
   Confirm `GET https://<ref>.supabase.co/auth/v1/settings` shows
   `"passkeys_enabled": true`.
2. **Google**:
   1. Publish the privacy text that covers Google sign-in (draft in the plan's Rollout).
   2. Apply `phase61_signup_hook.sql` (`node scripts/prod-schema-check.mjs`
      before and after). This comes before the merge: the babysitter holds a
      migration PR until production already has its migration (DDL first,
      then the merge). It is safe ahead of the code: the hook does nothing
      until step 4 attaches it, and the trigger's name rule touches only
      users created from now on.
   3. Add `shipit` to the M3 PR; the babysitter merges it. Wait for the deploy.
   4. Authentication → Auth Hooks → Before User Created → Postgres function
      `public.hook_before_user_created`.
   5. Prove the hook answers while sign-ups are still **off**. The nightly's
      `/otp` probe cannot do it yet: with sign-ups off GoTrue answers it 422
      `signup_disabled` before the hook runs. An admin invite for a new
      address reaches the hook whatever the toggle says. From a shell, with
      the **service-role** key (Project Settings → API; never commit it or
      paste it anywhere else):

      ```bash
      curl -s -w '\n%{http_code}\n' -X POST "https://<ref>.supabase.co/auth/v1/admin/generate_link" \
        -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
        -H 'Content-Type: application/json' \
        -d "{\"type\":\"invite\",\"email\":\"apex-hook-probe-$(date -u +%s)@example.invalid\"}"
      ```

      Success is `403` with `"msg":"Accounts are created at apex-training.app."`:
      the hook refused, and nothing was created or mailed (generate_link
      mails nothing in any case). Anything else is a failure. If it answers
      `200` with a user and an `action_link`, the hook is **not attached** and
      the probe created a user: delete it by its address in Authentication →
      Users, attach the hook (step 4), and repeat this step. Do not go on to
      step 6 until it answers 403.
   6. Turn **on** "Allow new users to sign up", then run
      `scripts/auth-redirect-check.sh`. This is the post-flip proof: check 4
      now sends the nightly's `/otp` probe (`create_user: true`, no password,
      an `.invalid` address) and passes only on the hook's exact 403, so the
      nightly stays green. If the hook is ever missing, the probe gets past
      it: the check fails saying the hook is MISSING, with the fix (step 4),
      and if GoTrue answered 2xx it also names the one unconfirmed `.invalid`
      user it created, for deletion (Authentication → Users).
   7. Google Cloud → OAuth client, type Web: origin `https://apex-training.app`,
      redirect `https://<ref>.supabase.co/auth/v1/callback`.
   8. Enable the Google provider in Supabase with that client.
   9. One real sign-up with a fresh Google account: the terms gate shows the
      18+ box, and `raw_app_meta_data.age_confirmed_at` is set after it.

Known and accepted: with sign-ups on, GoTrue's public `/signup` for an
address that already has a pending `/api/signup` invite mails it a
confirmation and rotates its link, and `/otp` does the same and also swaps
its random password for another one nobody holds (no user is created, so the
hook cannot see either; `/resend` already allows the same). And the dashboard's **Invite
user** goes through `/invite`, which the hook refuses: invite from
apex-training.app's Create account form instead, or "Add user" followed by
"Send invite".

The 18+ rule is "no `age_confirmed_at`, no `invited_at`, and a Google
identity". An account made with "Add user" and never invited is not asked.

### Local

`supabase/config.toml` turns the hook on (sign-ups were already on locally) and passkeys on for
`http://localhost:5173` (RP ID `localhost`), and leaves Google off. Restart the
stack after pulling it (`supabase stop && supabase start`, under
`scripts/with-stack-lock.sh`), then `npm run db:reset-local`.

- **Create account** goes through `/api/signup`, as in production: with the
  hook on, the form's fallback to GoTrue's `/signup` is refused (and says
  "Accounts are created by invitation"). Put Cloudflare's always-pass test
  pair in `.env.local`, `VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA` and
  `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA`, and run the
  functions with `vercel dev` (plain `vite` does not serve `/api`). The invite
  mail needs `RESEND_API_KEY`; without it the account is created and stamped,
  and the request answers "We could not send the email".
- **Google** locally: set `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and
  `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` (a Web client whose redirect URI is
  `http://127.0.0.1:54321/auth/v1/callback`), flip `enabled` under
  `[auth.external.google]` in an uncommitted edit, and restart the stack.
  `enabled` cannot read `env()` itself: the CLI refuses the whole file when
  that variable is unset.

## Phase 11 — Per-user Anthropic API keys

The coach chat and post-workout summaries now run on each user's own
Anthropic key instead of the shared server key.

1. SQL Editor → run `supabase/migrations/phase11_user_api_keys.sql`
   (safe to run before the deploy — nothing reads the table yet).
2. Deploy the code.
3. **Breaking step: the coach is down for EVERY user — you included —
   until each person saves a key** via Profile (circle avatar) → AI Coach.
   Keys come from console.anthropic.com → Settings → API keys; they're
   verified against Anthropic on save and stored server-side (the browser
   only ever sees the last 4 characters).
4. After your key works, delete `ANTHROPIC_API_KEY` (and any legacy
   `VITE_ANTHROPIC_API_KEY`) from Vercel → Settings → Environment
   Variables — nothing reads them anymore.

## Notes

- **Free tier**: 5 users is nowhere near any limit (500 MB DB / 50K MAU).
  The one real caveat: free projects **pause after ~7 days with no traffic**
  and need a manual restore in the dashboard. Regular use prevents it.
- **Password reset**: "Forgot password?" on the login screen emails a
  recovery link; it lands on the same set-password screen. Links are
  single-use and expire in ~24h. The link is built from `redirectTo:
  publicOrigin()`, so it depends on the same allow-list as step 1.3.
- **Links already sent** are baked with whatever Site URL was current when
  they were mailed. Fixing step 1.3 does not repair an email already in
  someone's inbox — delete the invited user and invite again. (The token
  itself is unspent, so appending
  `&redirect_to=https://apex-training.app` to the
  `…/auth/v1/verify?token=…` URL also works, once the allow-list is right.)
- Delete this file once the rollout is done.
