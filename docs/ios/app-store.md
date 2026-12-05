# App Store submission — the console answers, the review notes, the demo account

W13's App Store readiness, in one place. The code side is done (`ios/Apex/PrivacyInfo.xcprivacy`,
in-app account deletion since W11, the invite link on the sign-in screen — or, from open-signup
M3, in-app Create account); everything below is
filled in by hand in [App Store Connect](https://appstoreconnect.apple.com) by Shane, because
the console has no API for most of it and the demo account needs a real key.

> **Which build goes back.** 1.0.0 (509), invite-only, was rejected on 2026-10-09 and will not
> be resubmitted: Shane chose (2026-11-01) a 1.1.0 build with in-app Create account
> (docs/specs/open-signup.md M3). Everything below up to §7 was written for 509; for the
> resubmission use it with the replacements in [§7](#7-builds-with-create-account), in the
> order §7's checklist gives.

> Who can mint an App Store Connect API key, where each secret is escrowed, and how to recover
> the Apple Account without the release machine: [ops-runbook.md](../ops-runbook.md).

## 1. App Privacy (App Store Connect → App → App Privacy)

These answers must match `PrivacyInfo.xcprivacy`, which App Store Connect reads from the
uploaded build. Answer **"Yes, we collect data from this app"**, then:

| Data type | Collected? | Linked to identity | Used for tracking | Purpose |
|---|---|---|---|---|
| Contact Info → Email Address | Yes | Yes | No | App Functionality (the sign-in identity) |
| Contact Info → Name | Yes | Yes | No | App Functionality (the optional display name) |
| Health & Fitness → Fitness | Yes | Yes | No | App Functionality (workouts, sets, meals, HR zones, a connected watch's activities) |
| User Content → Other User Content | Yes | Yes | No | App Functionality (coach chat, goal and context text) |
| Identifiers → User ID | Yes | Yes | No | App Functionality (the account id every row is keyed by) |
| Identifiers → Device ID | Yes | Yes | No | App Functionality (fraud prevention: Create account's Cloudflare Turnstile check, in an in-app web view, sends Cloudflare the IP address and browser signals, which Cloudflare keeps to refine its bot detection) and Other Purposes (the IP address and User-Agent stored with every terms acceptance, `terms_acceptances`, as the record of it). From 1.1.0 |
| Usage Data → Product Interaction | Yes | Yes | No | App Functionality (fraud prevention: Turnstile's challenges probe for "human behavior" on the sign-up check page). From 1.1.0 |
| Health & Fitness → Health | **No** | | | From 1.1 the app *writes* finished workouts to HealthKit (W16 M1, D-056) but reads nothing from it, so nothing is collected. Flips to Yes when W16 M2 reads workouts |
| User Content → Audio Data | **No** | | | W17 logs sets by voice with on-device speech recognition (D-059); audio is processed on the device only, never recorded, stored or sent; the logged set is the fitness data already declared |
| Location | **No** | | | A watch activity's route is stored as the provider sent it; the app never asks for location |
| Diagnostics, Usage Data (other than Product Interaction), Purchases, Financial Info, Browsing, Search | **No** | | | None collected; no analytics SDK, no crash reporter |

Why the two rows from 1.1.0 (proposed 2026-11-03; Shane's `shipit` on the PR that added them
is the decision):
- **Declared at all.** Data a web view collects "must be declared, unless you are enabling the
  user to navigate the open web", and the sign-up check is Apex's own page. "Collect" is keeping
  data longer than serving the request needs, which Cloudflare's own-detection use is. The
  optional-disclosure exemption fails on its fourth criterion: the signals are not entered by
  the user in the app's interface, nor chosen each time.
- **Device ID.** Apple's guidance on IP addresses: declare them by how they are used, "such as
  precise location, coarse location, device ID, or diagnostics". Apex's two uses, the bot check
  and the acceptance record, are neither location nor diagnostics. Google Fonts on the same page
  receives the IP address and keeps it for security (privacy-v2's Google row); the same row
  covers it, and self-hosting the fonts would remove it.
- **Linked.** Apple: "'Personal Information' and 'Personal Data', as defined under relevant
  privacy laws, are considered linked to the user." A raw IP address is both, and neither
  Cloudflare nor Apex anonymizes it before it is kept.
- **Product Interaction.** Cloudflare's addendum lists its signals as "such as" IP address, TLS
  fingerprint, User-Agent and sitekey, an open list, and its docs say the challenges detect
  "human behavior". Google maps reCAPTCHA's equivalent to Product Interaction. Undeclared
  collection is the failure Apple acts on; this row costs a line on the label.
- **Other Purposes.** Keeping the IP address and User-Agent as proof of acceptance is a legal
  record, not app functionality as Apple lists it.

The lighter reading, if Shane prefers it: Device ID not linked (common for bot checks), no
Product Interaction row, App Functionality only. It rests on Cloudflare's addendum naming no
interaction data and on industry practice, against Apple's own note on personal data.

"Data used to track you": **none**. `NSPrivacyTracking` is `false` and the manifest lists no
tracking domains.

Privacy policy URL (App Information): `https://apex-training.app/privacy` — the
same page the About screen links to. Terms: `/terms`.

## 2. App Information

- **Name** Apex Training · **Subtitle** Plan, log, and coach your training
- **Category** Health & Fitness · **Secondary** none
- **Age rating** 9+ — the questionnaire's *Health or Wellness Topics* is Yes (set 2026-10-06);
  regulated medical device No
- **Availability** every territory except **China mainland** (removed 2026-10-12): generative-AI
  apps there need a government permit and Anthropic's API is not offered there
- **Copyright** © 2026 Shane Haynes
- **Support URL** `https://github.com/shanehaynes/apex-training` (README + WELCOME.md)
- **Invite contact** (build 509 and earlier; §7 builds show Create account instead) the
  sign-in screen's "Request an invite" link comes from
  `APEX_INVITE_CONTACT` in `ios/Config/Base.xcconfig` — the one line to change, and the only
  place the address lives. It is `support@apex-training.app`, a forwarding alias; it ships in
  the binary and is frozen there once archived (#214). No screenshot is affected; the address is
  never drawn on screen and the set below has no sign-in shot.
- **Marketing URL** `https://apex-training.app`
- **Hostname** frozen into the archive (D-049): `APEX_API_BASE`, both associated domains and the
  reset redirect all say `apex-training.app`. `apextrainingcalendar.vercel.app` stays a second
  associated domain for TestFlight builds archived before the cut-over — never redirect it, and
  keep it in the Supabase allow-list.
- **Sign in with Apple** not required, because guideline 4.8 covers third-party and social
  login only, and the app has none. Builds 509 and 659 offer only Apex's own email + password.
  From the build after docs/specs/google-passkey-signin M2 (§7), a passkey joins them, and it is
  still Apex's own account: a WebAuthn credential for `apex-training.app` that Supabase Auth
  verifies, kept in the user's iCloud Keychain, never an identity from another company. Google
  sign-in exists on the web only; adding it to iOS would bring 4.8 in (that feature's Next brief).
- **Export compliance** answered in the build: `ITSAppUsesNonExemptEncryption = false`
  (`ios/Apex/Info.plist`) — HTTPS only.
- **Account deletion** (5.1.1(v)): You → Data → Delete account → `DELETE /api/account`
  (W11), typed confirmation, signs out. Mention it in the review notes; reviewers look for it.

### Before the archive: prove production's schema

Archiving freezes `APEX_API_BASE` and the Supabase project into the binary, so a shipped build
can only ever talk to the database production has *today* — and production's migrations are
pasted into the SQL editor by hand, where a skipped one is invisible from the app. In September
2026 production ran four days missing phase38, phase41 and `phase32_quarantine`, so
`GET /api/profile` and `DELETE /api/account` 500'd while `/api/version` reported current code.
A 500 on account deletion is the 5.1.1(v) rejection above, arriving by a different door.

So before every archive (it reads `VITE_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` out of
`~/.config/apex-training/prod.env`; the key goes into request headers only and
`limit=0` means no row is ever read):

```bash
node scripts/prod-schema-check.mjs     # exit 0 in sync · 1 drift · 2 could not check
```

On exit 1 it names each missing table, column or function together with the
`supabase/migrations/phaseN_*.sql` that creates it. Paste those files into Supabase → SQL Editor
in `sort -V` order, then re-run until it exits 0 — do not archive on a 1. `ios/scripts/testflight.sh`
runs the same check before it archives and stops there too (`APEX_SKIP_SCHEMA_CHECK=1` overrides
it), so this is a second pair of eyes on the same gate, not a different one. What it cannot see:
triggers, RLS policies, grants, constraints, defaults, column types, function signatures and
realtime publication membership — a migration that only changes those can still be missing.

Last hand-run: **2026-09-26, exit 0** — all 33 tables (377 columns) and 2 functions `main` expects
are present in production (phase46 and phase47 confirmed applied; the 2026-09-19 run saw 30 tables,
344 columns).

## 3. App Review Information

### Sign-in required: the demo account

The app is invite-only, so App Review needs an account that already exists, with an Anthropic
key saved so the coach can be exercised. **Shane creates it once**; it is a real account on
the production project:

1. Supabase → Authentication → Users → **Invite user** with a dedicated address (e.g.
   `apex-review@<your domain>` or a plus-address you control). Open the invite email on a
   laptop, set a password, accept the terms. Write both down for the form below.
2. Sign in to that account in the app (or the web) and, under **You → AI coach → Anthropic
   key**, save a key from a Console workspace that carries a small spend cap — the reviewer's
   chats bill it. `sk-ant-…` keys are validated live on save; the You row reads "Saved · …last4"
   when it took.
3. Give the account something to look at: **You → Training** is empty for a fresh account, so
   copy the starter plan (the welcome flow's "Copy the starter plan", or the setup card on
   Schedule) and log one workout through the tracker so Analytics and the exercise library
   are not blank.
4. Do not connect COROS on it (nothing to connect to), and do not mint a connector token.
5. Enter in App Store Connect → App Review Information → **Sign-in required**: the email and
   password from step 1.

Rotate the key (Console → API keys → revoke) after approval, and again if the account is ever
reused for a later review.

### Notes to the reviewer (paste into the Notes field)

Apple's 2.1 *Information Needed* request (2026-10-09, below in §5) asks for six answers, both in
the reply and in this field "for reference on future submissions", so the Notes and the reply
are the same text. Keep it under 4,000 characters (the field's limit). Fill the two
`<…>` placeholders from the recording before pasting.

```text
Apex is a personal training planner and log with an optional AI coach.

1. SCREEN RECORDING
Recorded on an iPhone 15 Pro running iOS <version>, build 1.0.0 (509): <link, or "attached to the App Review reply">. It starts at launch and shows sign-in, the schedule, the workout tracker and its Live Activity, meals, training blocks, the exercise library, analytics, the AI coach, sign-out, and account deletion (You > Data > Delete account) on a second account.
- Registration: there is none in the app. Accounts are by invitation only; the sign-in screen says so and links "Request an invite" (support@apex-training.app).
- User-generated content: none is shared between users. Every plan, log and coach conversation is private to its owner, so there is nothing to report or block.
- Paid content: none. No in-app purchases, subscriptions, prices or ads.

2. PURPOSE AND AUDIENCE
For self-coached athletes (climbers, alpinists, runners, strength trainees) who plan their own training. It replaces a spreadsheet, a calendar and a notes app: schedule workouts, log sets in a tracker, follow multi-week training blocks, record meals, and see progress in analytics. The optional coach answers questions about the user's own training and proposes schedule changes that the user confirms.

3. SETUP
Sign in with the demo account in Sign-In Information. It already has a training plan, a logged workout and an Anthropic key saved. No sample files are needed.
- Coach tab: ask "What did I do this week?"
- Workout tracker: open any workout on Schedule > Start Workout. A Live Activity shows the elapsed time; Finish ends it.
- Account deletion: You > Data > Delete account. It permanently removes the account, so deleting the demo account ends access to it; the recording shows deletion on a separate account.

4. EXTERNAL SERVICES
- Supabase: sign-in and database
- Vercel: hosts the app's API
- Anthropic Claude API: the optional AI coach. It runs on the user's own Anthropic API key, entered under You > AI coach. The key is a credential the user already holds with Anthropic; Apex sells nothing, takes no payment, and every other feature works without a key.
- COROS Open API: optional sync from a COROS watch (You > Integrations); needs a COROS account and is not needed for review
- Apple Push Notification service: Live Activity updates
- Resend: delivers invitation emails
- Cloudflare: DNS and support email routing

5. REGIONS
The app works the same in every country where it is offered. It is not offered in China mainland. The optional coach depends on Anthropic's API being available in the user's country.

6. REGULATED INDUSTRY / THIRD-PARTY MATERIAL
Not applicable. Apex is a fitness log, not a medical device: it makes no diagnosis and contains no licensed third-party content. From 1.1 it saves workouts the user finishes to Apple Health, only after the user turns that on under You › Apple Health; it reads nothing from HealthKit.
```

Contact: Shane Haynes, the phone number and email in the form.

### The physical-device recording

Apple wants a recording from a physical device on the latest iOS, starting at launch. Use
Control Center → Screen Recording on a TestFlight install of the submitted build, one take:

1. Cold launch → sign-in screen; let the invite-only line and "Request an invite" show.
2. Sign in as the demo account. Schedule day and month, open a workout, **Start Workout**, lock
   the phone to show the Live Activity, unlock, log a set, **Finish**. On a build that carries
   W17 with You → Training → *Log sets by voice* on, log the set by voice: the first mic tap
   shows the Speech sheet and then the Microphone sheet (the `Info.plist` wording — recognition
   is on-device, nothing is uploaded); allow both, say "bench 225 for 5", and let the strip's
   Undo show.
3. Meals, Blocks, Library, Analytics — a few seconds each.
4. Coach: "What did I do this week?", then a request that produces a confirmation card. Then
   You → AI coach → Anthropic key: the user's own credential, no price.
5. You → Integrations → COROS: show the screen, do not connect.
6. Sign out. Sign in as a **throwaway** account (Supabase → Invite user, a plus-address), You →
   Data → Delete account, type the confirmation, land on sign-in, try signing in again and fail.
   Never delete the demo account on camera — the review form points at it.

Attach the `.mov` to the App Review reply; if it is too large, a link-shared Drive file works.

## 4. Screenshots

Apple wants one set at the 6.9" size (iPhone 17 Pro Max: 1320 × 2868, portrait); smaller
sizes are derived. `ios/scripts/screenshots.sh` produces the smoke's attachments on any
simulator, with the mock backend's fixture data:

```bash
ios/scripts/screenshots.sh 'iPhone 17 Pro Max'     # → ios/build/screens/iPhone-17-Pro-Max/*.png
```

The set worth uploading, in this order (the file names the script writes):

| # | File | Screen |
|---|---|---|
| 1 | `02-day.png` | Schedule, Day view — four workouts, the meals line |
| 2 | `03-month.png` | Schedule, Month view |
| 3 | `05-event.png` | A workout's sheet, with the synced-run badge |
| 4 | `07-tracker.png` | The tracker mid-workout |
| 5 | `12-coach-card.png` | The Coach thread with a confirmation card |
| 6 | `29-analytics.png` | Analytics tiles |
| 7 | `w11-01-you.png` | The You tab |
| 8 | `w10-07-block-detail.png` | A training block's by-week attainment |

The fixture data says "Fixture Push Day"; for the store, the same screens from Shane's own
account on a device are better copy. Take them on an iPhone 17 Pro Max (Settings → Display →
screenshot lands in Photos at the exact size) and never mix the two sets — the fixture ones
carry a 2026-09-08 date. No text overlays, no device frames: Apple's own frame is added for you.

## 5. What could get it rejected, and the answer

| Risk | Where it is handled |
|---|---|
| 5.1.1 — sign-up required but no way to get an account | the sign-in screen states invite-only and links "Request an invite"; the demo account is in the review form |
| 5.1.1(v) — no in-app account deletion | You → Data → Delete account, since W11; from 1.1.0 also on the updated-terms screen, under *Export or delete your data instead*, without accepting (D-060) |
| 3.1.1 — "paying" for a feature outside IAP | the key is a credential, not a purchase; no price, no purchase flow, the app works without it — the notes say so |
| 2.1 — a crash or an empty screen on review | the demo account has a starter plan and one logged workout (§3 step 3) |
| 2.3.3 — screenshots that do not match the app | the fixture screenshots are the app; prefer device shots from a real account |
| 2.1 — *Information Needed* for a new developer account (**happened 2026-10-09**, submission `9a4347ed`) | the reply and Notes in §3 answer Apple's six items; the recording in §3 covers launch, login, the flow and deletion |
| Missing privacy manifest / required-reason API reason | `ios/Apex/PrivacyInfo.xcprivacy` declares UserDefaults (CA92.1) and file timestamps (C617.1); GRDB ships its own; `ios/ApexWidgets/PrivacyInfo.xcprivacy` declares the extension's nothing, because the scan is per binary (ITMS-91053) |
| App Privacy answers disagree with the manifest | §1 is the manifest, row for row |

If a rejection arrives, record the exact guideline number and Apple's wording in
[STATUS.md](STATUS.md) and the W13 brief, and the fix plan under it, before touching code.

## 6. Release safety — phased release, an expedited fix, and the first week

The backend addresses are frozen into the binary (`APEX_API_BASE`, `SUPABASE_URL`,
`SUPABASE_ANON_KEY` in `ios/Apex/Info.plist`, filled from `ios/Config/*.xcconfig`), so a bad
build cannot be fixed from the server: the only rollback is another build through App Review.
Everything below is the plan for that, and it is App Store Connect work, not code.

### Phased Release does not apply to 1.0 — plan around it

Apple's help is explicit that phased release is for **version updates**: "When you release a
version update of your app, you can choose to release the new version to the App Store in
stages", and it rolls out to users with automatic updates on over seven days (1%, 2%, 5%, 10%,
20%, 50%, 100%). A first version has no installed base to update, so there is no phased-release
control on 1.0 and nothing to enable on it. The ceiling on a bad 1.0 is therefore however many
people install it on day one — which, for an invite-only app, is the invite list.

So for **1.0**, the day-one controls are these, in the order you would reach for them:

1. **Release it yourself, not automatically.** App Store Connect → **Apps** → Apex Training →
   the version in the **sidebar** → **App Store Version Release** → select **"Manually release
   this version"** → **Save** (top right). Approval then parks the version at *Pending Developer
   Release* instead of shipping it while you are asleep. Release it with **Release This Version**
   → **Confirm** on the version page; it can take up to 24 hours to appear on the App Store.
   The public listing is `https://apps.apple.com/app/id6808637152` (the App Store Connect app
   id; `APEX_APP_STORE_URL` in `ios/Config/Base.xcconfig` carries it for the update screen).
2. **Smoke the released build yourself before telling anyone.** Install from the public App
   Store listing on a device that has never had a TestFlight build, sign in, open Coach, log a
   set. The frozen config is exactly what a TestFlight build cannot prove — a Release build
   points at production, and the first real proof that the shipped `APEX_API_BASE` is right is a
   fresh install from the store.
3. **If the build is broken, pull the listing while you fix it.** Apps → Apex Training →
   **Pricing and Availability** → bottom of the page → **Remove App From Sale** → **Remove**.
   Removal takes up to 24 hours and only stops *new* downloads: people who already installed it
   keep the broken build and can redownload it, so this buys quiet, not a rollback. The fix is
   still 1.0.1.
4. **Submit 1.0.1 and request an expedited review** (below).

### From 1.0.1 on, turn phased release on with the version

Every update after 1.0 gets it, and it is free:

> Apps → Apex Training → the version in the **sidebar** → scroll to **Phased Release for
> Automatic Updates** → select **"Release update over a 7-day period using phased release"** →
> **Save**.

**The rule, from 1.0.1 on: every version sets phased release the moment it is created, while
it reads *Prepare for Submission*, before a build is attached or anything else on the page is
filled in.** Apple's help does list *Waiting for Review* and *In Review* among the statuses
where the option is still available, but a submission is a bad moment to be discovering which
statuses Apple honours. The same moment is when "Manually release this version" is set (step 1
above); the App Store Connect API reports both on the version — `releaseType` is `MANUAL`,
not `AFTER_APPROVAL` — so a read-only `GET /v1/apps/6808637152/appStoreVersions` with the
escrowed API key is the check that neither was forgotten.

Two controls exist once it is live, on the *Ready for Distribution* version's page:
**Pause Phased Release** (up to 30 days total, and it resumes on the day it paused) and
**Release to All Users** (top right) when a release is proven good and you want the rest of the
installed base on it. Note the hole in it: phased release only throttles *automatic* updates.
Anyone who opens the App Store and taps Update gets the new build immediately, so a phased
rollout reduces exposure, it does not gate it.

### Requesting an expedited review

Apple reviews about 90% of submissions in under 24 hours, so the normal path is usually fast
enough. Expedite only when users are stuck on a broken build.

1. Upload and submit the fix version normally first — the request references a submission.
2. Go to <https://developer.apple.com/contact/app-store/?topic=expedite> (Apple Developer
   sign-in required; it is also linked from the
   [App Review page](https://developer.apple.com/distribute/app-review/)) and pick the
   **critical bug fix** reason.
3. Write, in the request: what the bug does to users ("every launch on iOS 26 crashes before the
   sign-in screen"), **the steps to reproduce it on the version currently on the App Store** —
   Apple asks for these by name — the version number of the fix waiting in review, and what
   changed in it. Keep it to a paragraph and make it checkable.
4. Do not stack requests. Apple grants expedites on a limited basis and says outright that
   repeated requests may stop being prioritised, so spending one on a cosmetic bug costs the
   next real outage. One a release at the very most.

If the fix is only a guideline dispute rather than a crash, do not expedite: for apps already on
the App Store, Apple no longer holds bug fixes over non-legal guideline violations — ship the
fix and answer the guideline in the next submission.

### Crash checks for the first week

Crash reports for an App Store build come from users who have opted into sharing diagnostics
(TestFlight users always share, App Store users only if they said yes), and there is no crash
SDK in this app, so Xcode's Organizer is the whole picture. **Xcode → Window → Organizer →
Crashes**, with **Apex Training** and the shipped version selected.

| When | What to look at | What makes it an incident |
|---|---|---|
| Day 0, ~2h after release and again that evening | Crashes, sorted by count | Any crash at all in a build with a handful of users — one report means one of very few installs |
| Days 1–7, once each morning | Crashes for the released version; the trend, not the total | A crash rising with installs, or anything in `ApexClient`/`ApexAuth` (a config or token bug hits everyone) |
| Day 7 | Crashes, plus Organizer → **Metrics** for launch time and hangs | Anything still open decides whether 1.0.1 is a fix release or a planned one |
| After that | Weekly, and always within a day of releasing a version | — |

Expect the list to be thin and lagging: reports arrive in Apple's own batches rather than live,
so an empty Organizer on release day is not evidence of a healthy build. Treat the signal you
control as primary — the fresh-install smoke in step 2 above, and Supabase's API logs, where a
build that cannot reach the backend shows up as the absence of requests from new accounts.
Record anything you act on in [STATUS.md](STATUS.md), as with a rejection.

Sources, current as of 2026-09-19:
[phased release](https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases/) ·
[version release options](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/select-an-app-store-version-release-option/) ·
[app availability](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/manage-availability-for-your-app-on-the-app-store/) ·
[App Review and the expedite form](https://developer.apple.com/distribute/app-review/) ·
[crash reports in Organizer](https://developer.apple.com/documentation/xcode/acquiring-crash-reports-and-diagnostic-logs).

## 7. Builds with Create account

From the first build carrying docs/specs/open-signup.md M3. These lines **replace** their
counterparts above; everything else stands. Before submitting such a build, `terms-v2` (#527)
must be live: `terms-v1` §2 says "Accounts are currently created by invitation", and the Create
account screen links to the Terms.

- **Registration line** (review notes): "The sign-in screen has a Create account mode. The user
  enters an email, accepts the Terms of Service and Privacy Policy, confirms they are 18 or
  older, and passes a Cloudflare check. We then email a link: it opens a page on
  apex-training.app where the user chooses a password, or hands off to the app with Open in the
  Apex app. Please use the demo account for review; a new account needs an inbox."
- **Recording step 1**: "Cold launch → sign-in screen; tap Create account to show the email,
  terms and 18+ toggles, then back to Sign in."
- **5.1.1 row**: Create account on the sign-in screen (email, terms, 18+, Cloudflare check →
  emailed link → set password on the web or in the app); the demo account is in the review form.
- The demo account section's first sentence becomes: "Create account sends an email the
  reviewer cannot read, so App Review needs an account that already exists, with an Anthropic
  key saved…"
- §6's phased-release note: the day-one ceiling is no longer the invite list but anyone with
  the listing.
- **App Privacy (§1):** Create account runs Cloudflare Turnstile in an in-app web view, and every
  terms acceptance stores its IP address, so §1 and `PrivacyInfo.xcprivacy` gain Identifiers →
  Device ID and Usage Data → Product Interaction, both linked, neither tracking (§1 says why). `privacy-v2` (#527), the policy the Create account toggle links
  at the moment of assent, already describes Turnstile and Google Fonts.
- **Order**: production must be running PR #477 (the server's 18+ check and stamp) before any
  build with M3 goes to TestFlight. Main's handler before #477 ignores `ageConfirmed`, so an app
  sign-up would go through with nothing recorded.
- **Build line** (review notes item 1 and the recording): "build 1.1.0 (659)" in place of
  "build 1.0.0 (509)".
- **External services** (review notes item 4): "Resend: delivers account emails (sign-up links
  and password resets)" and "Cloudflare: DNS, support email routing, and the bot check on
  Create account (Turnstile)".
- **Item 6** (review notes): drop "From 1.1"; the build is 1.1. It still reads nothing from
  HealthKit (`HKHealthStoreAdapter` asks for `read: []`) until W16 M2i ships. Add: "The app also
  carries a HealthKit read purpose string, because Apple refuses a HealthKit upload without one
  (ITMS-90683); this version asks only to write, so the read prompt never appears."
- **Recording**: after the tracker's Finish, You › Apple Health: turn it on, allow the write
  sheet, and show the finished workout in the Health app. Step 6's throwaway account is the real
  sign-up from step 5 of the order below, not a Supabase invite.
- **§6**: read "1.0" as the first App Store version (1.1.0) and "1.0.1" as the next (1.1.1).

**Passkeys** (docs/specs/google-passkey-signin M2), from the next TestFlight build after that
PR (step 4a below). The app shows the option only when Supabase reports passkeys on
(`GET /auth/v1/settings` → `passkeys_enabled`), so these lines apply only if production has
passkeys switched on when the build is submitted. That switch waits for a privacy version that
covers passkeys (the feature's Open questions); with it off, the button is hidden and the notes
and recording leave passkeys out.

- **Registration line** (review notes), one more sentence: "The sign-in screen also offers
  Sign in with a passkey. It signs in to the same Apex account with Face ID, using a passkey the
  user added under You > Account > Passkeys or on apex-training.app. It is Apex's own account,
  not a third-party login."
- **Recording step 2**, after signing in as the demo account: You › Account › Passkeys → *Add a
  passkey* (the Face ID sheet) → sign out → *Sign in with a passkey* → the schedule. Then You ›
  Account › Passkeys → remove it, so the demo account goes back to the review with none.
- **Build line**: the new build's number in place of "1.1.0 (659)", read from App Store Connect
  once it is uploaded.

### The resubmission, in order

1. **The legal text. Done 2026-11-02: #527 merged, terms-v2 and privacy-v2 live.** Web sign-up had been open since 2026-10-17
   (#452). Until then strangers accepted terms-v1 §2, "Accounts are currently created by
   invitation", and privacy-v1 §1, "no third-party scripts of any kind", while sign-up loaded
   Cloudflare Turnstile (`TurnstileWidget.tsx`, and the app's web view). **Shane chose a version
   bump on 2026-11-02: `terms-v2` and `privacy-v2`, #527.** Both versions move together, so every
   user re-accepts once. The web and builds from 561 on (W16 MT) prompt in place. Builds 509 and
   earlier cannot: every signed-in call fails with "Accept the updated terms to continue." until
   the user accepts on the web. Queued writes refused meanwhile are not resent on their own: a
   tracker op waits on the tracker bar for a manual Retry (Discard deletes it), an offline Builder
   save is toasted ("Open its day to fix it"), and an offline new library exercise is discarded
   with a toast. Shane merged #527 on 2026-11-02, before W16 MT's last box (most testers on 561
   or later). W16's Health text, approved as
   `privacy-v2`, is now `privacy-v3` and still flips §1 Health to Yes when it ships. The pages
   are served from the web (`/terms`, `/privacy`), so no build waits on them.
2. **App Privacy (§1):** the Device ID and Product Interaction rows, in the build's manifest
   (`PrivacyInfo.xcprivacy`, held for Shane). Enter §1's table in App Store Connect at step 6,
   row for row.
3. **Apple's agreement, before any build. Done 2026-11-08: Shane accepted it (the banner on
   developer.apple.com → Account is gone, and step 4's run signed with no "PLA Update" line);
   attempts 1 and 2 of run 41830146297, from 51718353 on 2026-11-04, had failed the same way
   before then.** The Program License Agreement update is accepted at developer.apple.com →
   Account, with its *Review agreement* button, not on App Store Connect's Business page. Until it is, Apple
   refuses signing profiles, so CI cannot archive a build: the 2026-11-03 TestFlight run from `main` at 6fe45505 (Actions run
   41706007034) failed at the archive with "Shane Haynes, must agree to the latest Program
   License Agreement" and "No profiles for 'com.shanehaynes.apextraining'". Nothing was
   uploaded, so no build number was burned; the build that followed is 659 (step 4).
4. **A TestFlight build from `main`, on Shane's go** (`ios/CLAUDE.md`: uploading publishes).
   **Done 2026-11-08: 1.1.0 (659)**, `testflight.yml` run 41830146297 (attempt 3) from `main` at
   51718353, a production Release export, processed by App Store Connect with its What to Test
   note set. `ios/` is unchanged from there to f3b9b3cc. It is
   the first 1.1.0 build carrying #493, since 604 predates it. #477 has been on `main`, and so
   in production, since 2026-10-20, so the order rule above holds. Beyond 604, the build adds
   Create account (#493), the write-queue fixes #455 and #495 (never on a device yet), and
   W17's You › Training rows *Share voice log* and *Clear voice log*, which show even with
   voice off, and export plus delete on the updated-terms screen (terms §12, D-060), with
   *Export my data* in You › Data. Shane gave the go on 2026-11-03, and 659 used it. A rebuild
   (step 5's sign-up or App Review finds a defect) needs a new go from him, then
   `gh workflow run testflight.yml --ref main -f changelog="…"` from a green `main`.
4a. **The next TestFlight build after docs/specs/google-passkey-signin M2 merges (Shane's go)**,
   from a green `main` (`gh workflow run testflight.yml --ref main -f changelog="…"`). It adds
   *Sign in with a passkey* and You › Account › Passkeys, both hidden until production reports
   passkeys on, and the updated-terms screen's sentence for an account that still needs its 18+
   step on the web. If passkeys are to be shown to App Review, the feature's Rollout step 1
   (passkeys enabled with RP ID `apex-training.app`) comes first, and it waits for a privacy
   version covering passkeys. Steps 5–8 then run on this build, not 659.
5. **One real sign-up on that build** (open-signup M3's last box): a fresh inbox; the Cloudflare
   check passes; the email comes from invites@; its link's *Open in the Apex app* lands on
   set-password; the password signs in on the app and the web; `age_confirmed_at` is set in
   `raw_app_meta_data`.
6. **App Store Connect:** the version number matches the build (1.1.0), the new build is
   selected, App Privacy matches §1 (Device ID and Product Interaction are new), and China mainland stays
   unticked (decided 2026-10-12).
7. **The demo account and the recording** (§3, with the replacements above) on the new build.
8. **Reply and submit:** answer the 2.1 request in the Resolution Center with §3's notes and the
   replacements above, paste the same text into Notes, and submit. Manual release stays set (§6).
