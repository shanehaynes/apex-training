import type { Page, Route } from '@playwright/test';
import { test, expect, shot, supabaseRef, apexState } from '../lib/fixtures';
// @ts-expect-error plain-JS module shared with scripts/drive.mjs
import { fabricatedSession } from '../lib/session.mjs';

// Google on the web (docs/specs/google-passkey-signin, M3: R14, R16, R17).
//
// The shared intercept answers every /auth/v1/* it does not know with a
// fabricated session, so this spec routes GoTrue's settings and the OAuth
// authorize navigation itself (a page route outranks the context's). The
// authorize route stands in for GoTrue and Google together: it answers the
// navigation with the 302 GoTrue would send back to redirect_to, carrying a
// session in the fragment (implicit flow) or a refusal.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': '*',
};

/** GoTrue's settings document, shaped like the real one (v2.196). */
const settings = ({ google, signupOpen }: { google: boolean; signupOpen: boolean }) => ({
  external: { anonymous_users: false, apple: false, google, email: true, phone: false },
  disable_signup: !signupOpen,
  mailer_autoconfirm: false,
  phone_autoconfirm: false,
  sms_provider: '',
  saml_enabled: false,
  passkeys_enabled: false,
});

async function routeSettings(page: Page, opts: { google: boolean; signupOpen: boolean }) {
  await page.route('**/auth/v1/settings', async (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    await route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(settings(opts)) });
  });
}

/** The positive signal before any absence: the app has applied GoTrue's answer (dev bridge). */
async function settingsApplied(page: Page, google: boolean) {
  await expect.poll(async () => {
    const auth = await apexState<{ authSettingsLoaded?: boolean; authSettings?: { google: boolean } }>(page, 'auth');
    return auth?.authSettingsLoaded === true ? auth.authSettings?.google : 'not yet';
  }, { timeout: 20000 }).toBe(google);
}

/** Answers the authorize navigation with GoTrue's redirect back to the app. */
async function routeAuthorize(page: Page, fragment: () => string) {
  const asked: URL[] = [];
  await page.route('**/auth/v1/authorize**', async route => {
    const url = new URL(route.request().url());
    asked.push(url);
    await route.fulfill({ status: 302, headers: { location: `${url.searchParams.get('redirect_to')}/#${fragment()}` } });
  });
  return asked;
}

const googleButton = (page: Page) => page.getByTestId('signin-google');
const toCreate = (page: Page) => page.locator('.auth-toggle__option', { hasText: 'Create account' }).click();
const toSignIn = (page: Page) => page.locator('.auth-toggle__option', { hasText: 'Sign in' }).click();

test.describe('continue with Google', () => {
  test.use({ sessionSeed: false, freshProfile: false });

  test.beforeEach(() => {
    test.skip(!supabaseRef(), 'offline mode has no auth gate');
  });

  test('shows in both modes when Google is on and sign-ups are open', async ({ page }) => {
    await routeSettings(page, { google: true, signupOpen: true });
    await page.goto('/');
    await expect(googleButton(page)).toBeVisible({ timeout: 20000 });
    await expect(googleButton(page)).toHaveText('Continue with Google');
    await expect(googleButton(page)).toHaveClass('auth-provider');
    // Google's multicolour mark, unmodified: four filled paths.
    await expect(googleButton(page).locator('svg path[fill^="#"]')).toHaveCount(4);
    await expect(page.locator('.auth-divider')).toHaveText('or');
    await shot(page, 'auth-card-google-desktop');
    await page.setViewportSize({ width: 375, height: 812 });
    await shot(page, 'auth-card-google-phone');

    await toCreate(page);
    await expect(googleButton(page)).toBeVisible();
  });

  test('is absent from Create account while sign-ups are closed', async ({ page }) => {
    await routeSettings(page, { google: true, signupOpen: false });
    await page.goto('/');
    // Visible in Sign in first: the answer has arrived and allows Google.
    await expect(googleButton(page)).toBeVisible({ timeout: 20000 });
    await toCreate(page);
    await expect(page.locator('.legal-accept__box')).toBeVisible();
    await expect(googleButton(page)).toHaveCount(0);
    await expect(page.locator('.auth-divider')).toHaveCount(0);
    await toSignIn(page);
    await expect(googleButton(page)).toBeVisible();
  });

  test('is absent everywhere when GoTrue says Google is off', async ({ page }) => {
    await routeSettings(page, { google: false, signupOpen: true });
    await page.goto('/');
    await expect(page.locator('.auth-card')).toBeVisible({ timeout: 20000 });
    await settingsApplied(page, false);
    await expect(googleButton(page)).toHaveCount(0);
    await toCreate(page);
    await expect(page.locator('.legal-accept__box')).toBeVisible();
    await expect(googleButton(page)).toHaveCount(0);
  });

  test('leaves for GoTrue\'s Google authorize, and the fragment it comes back with signs in', async ({ page }) => {
    await routeSettings(page, { google: true, signupOpen: true });
    const session = fabricatedSession() as Record<string, string | number>;
    const asked = await routeAuthorize(page, () => new URLSearchParams({
      access_token: String(session.access_token),
      expires_at: String(session.expires_at),
      expires_in: String(session.expires_in),
      refresh_token: String(session.refresh_token),
      token_type: 'bearer',
      provider_token: 'google-provider-token',
    }).toString());

    await page.goto('/');
    const origin = new URL(page.url()).origin;
    await googleButton(page).click();

    // The same signed-in app a password produces.
    await expect(page.locator('.top-nav__avatar')).toBeVisible({ timeout: 20000 });
    expect(asked).toHaveLength(1);
    expect(asked[0].pathname).toBe('/auth/v1/authorize');
    expect(asked[0].searchParams.get('provider')).toBe('google');
    expect(asked[0].searchParams.get('redirect_to')).toBe(origin);
    // Implicit flow: no PKCE challenge, so the return is never a ?code=.
    expect(asked[0].searchParams.has('code_challenge')).toBe(false);
    expect(new URL(page.url()).search).toBe('');
  });

  // Back from Google's page restores the card from the back/forward cache,
  // state and all. Playwright's Chromium does not restore from that cache
  // (a goBack() reloads: a marker set on the page is gone afterwards), so the
  // page is kept by answering the authorize navigation 204 (the browser stays
  // put, as it does on any 204), and the test delivers what a restore
  // delivers: a pageshow with persisted set.
  test('Back from Google\'s page leaves the card usable, and forgets the Google start', async ({ page }) => {
    await routeSettings(page, { google: true, signupOpen: true });
    let asked = 0;
    await page.route('**/auth/v1/authorize**', route => { asked += 1; return route.fulfill({ status: 204 }); });
    await page.goto('/');
    await expect(googleButton(page)).toBeEnabled({ timeout: 20000 });
    await page.evaluate(() => { (window as unknown as { __beforeGoogle?: boolean }).__beforeGoogle = true; });
    await googleButton(page).click();
    await expect.poll(() => asked, { timeout: 20000 }).toBe(1);
    // The state Back would restore: busy, and the tab marked as gone to Google.
    await expect(googleButton(page)).toBeDisabled();
    expect(await page.evaluate(() => sessionStorage.getItem('apex:google-signin-started'))).toBe('1');

    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    expect(await page.evaluate(() => (window as unknown as { __beforeGoogle?: boolean }).__beforeGoogle),
      'the same document, not a reload').toBe(true);
    await expect(googleButton(page)).toBeEnabled();
    expect(await page.evaluate(() => sessionStorage.getItem('apex:google-signin-started'))).toBeNull();
  });

  test('a declined Google consent screen comes back to its own sentence', async ({ page }) => {
    await routeSettings(page, { google: true, signupOpen: true });
    // GoTrue's shape for Google's error=access_denied: no code, no description.
    await routeAuthorize(page, () => 'error=access_denied&sb=');
    await page.goto('/');
    await googleButton(page).click();

    const banner = page.getByTestId('auth-link-error');
    await expect(banner).toHaveText('Google sign-in was cancelled, so nothing changed. Try again, or sign in with your email.', { timeout: 20000 });
    await expect(banner).not.toContainText('expired');
    await expect(page.locator('input[name="password"]')).toBeVisible();
  });

  test('a Google identity refused because sign-ups are closed is told so', async ({ page }) => {
    await routeSettings(page, { google: true, signupOpen: false });
    await routeAuthorize(page, () => 'error=access_denied&error_code=signup_disabled'
      + '&error_description=Signups+not+allowed+for+this+instance&sb=');
    await page.goto('/');
    await googleButton(page).click();

    const banner = page.getByTestId('auth-link-error');
    await expect(banner).toContainText('No Apex account uses that Google address', { timeout: 20000 });
    await expect(banner).not.toContainText('expired');
  });
});

// R19: with the hook on, anything that reaches GoTrue's public /signup gets
// the hook's 403. The card's Create account (no Turnstile key in the mock
// build, so AuthContext.signUp calls supabase.auth.signUp) reads it as the
// invitation sentence, never GoTrue's wording.
test.describe('Create account against the Before User Created hook', () => {
  test.use({ sessionSeed: false, freshProfile: false });

  test.beforeEach(() => {
    test.skip(!supabaseRef(), 'offline mode has no auth gate');
  });

  test('the hook\'s 403 from /auth/v1/signup reads as the invitation sentence', async ({ page, consoleErrors }) => {
    const log = recordConsole(page);
    await routeSettings(page, { google: true, signupOpen: true });
    const posted: unknown[] = [];
    await page.route('**/auth/v1/signup**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      posted.push(route.request().postDataJSON());
      // GoTrue v2.196's body for the hook's refusal (probed on the local stack).
      await route.fulfill({
        status: 403, headers: CORS, contentType: 'application/json',
        body: JSON.stringify({ code: 403, error_code: 'unknown', msg: 'Accounts are created at apex-training.app.' }),
      });
    });
    await page.goto('/');
    await expect(page.locator('.auth-card')).toBeVisible({ timeout: 20000 });
    await toCreate(page);
    await page.locator('input[name="email"]').fill('someone@example.com');
    await page.locator('input[name="password"]').fill('a-long-enough-password');
    await page.locator('#accept-legal-signup').check();
    await page.locator('.auth-submit').click();

    await expect(page.locator('.auth-card .auth-error'))
      .toHaveText('Accounts are created by invitation — check your inbox for an invite link.');
    await expect(page.locator('.auth-card')).not.toContainText('apex-training.app.');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ email: 'someone@example.com' });

    // The routed 403 is the one console error this test may leave.
    const expected = log.filter(e => /status of 403\b/.test(e.text)
      && new URL(e.url, 'http://x').pathname === '/auth/v1/signup');
    expect(expected, 'exactly one 403 from /auth/v1/signup').toHaveLength(1);
    const at = consoleErrors.indexOf(expected[0].text);
    expect(at, 'the fixture saw that 403').toBeGreaterThanOrEqual(0);
    consoleErrors.splice(at, 1);
  });
});

/** Each console error with its URL, so the one stubbed 400 can be told from any other. */
function recordConsole(page: Page) {
  const log: { text: string; url: string }[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') log.push({ text: msg.text(), url: msg.location()?.url ?? '' });
  });
  return log;
}

test.describe('the terms gate asks an account Google created for 18+', () => {
  test.use({ staleTerms: 'never' });

  /** GET /api/profile as the server answers a Google-born account (or one it could not read). */
  async function routeProfile(page: Page, ageConfirmationRequired: boolean | undefined) {
    await page.route('**/api/profile', async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      await route.fulfill({
        status: 200, headers: CORS, contentType: 'application/json',
        body: JSON.stringify({
          hasAnthropicKey: true, anthropicKeyLast4: 'abcd', termsAccepted: null, termsCurrent: false,
          ...(ageConfirmationRequired === undefined ? {} : { ageConfirmationRequired }),
        }),
      });
    });
  }

  /** POST /api/terms-acceptance: the bodies sent, answered by `answer`. */
  async function routeAcceptance(page: Page, answer: (body: unknown) => { status: number; body: unknown }) {
    const posted: unknown[] = [];
    await page.route('**/api/terms-acceptance', async route => {
      const req = route.request();
      if (req.method() !== 'POST') return route.fallback();
      const body = req.postData() ? req.postDataJSON() : null;
      posted.push(body);
      const reply = answer(body);
      await route.fulfill({ status: reply.status, headers: CORS, contentType: 'application/json', body: JSON.stringify(reply.body) });
    });
    return posted;
  }

  const ACCEPTED = { accepted: { termsVersion: 'terms-v2', privacyVersion: 'privacy-v2', acceptedAt: '2026-12-02T00:00:00.000Z' }, current: true };

  test('shows the box unticked, keeps Accept off until it is ticked, and posts ageConfirmed', async ({ page }) => {
    await routeProfile(page, true);
    const posted = await routeAcceptance(page, () => ({ status: 200, body: ACCEPTED }));
    await page.goto('/');
    await expect(page.locator('#terms-gate-title')).toHaveText('Before you start', { timeout: 20000 });

    const terms = page.locator('#accept-legal-gate');
    const age = page.locator('#confirm-age-gate');
    const accept = page.locator('.welcome__action');
    await expect(age).toBeVisible();
    await expect(age, 'never pre-ticked').not.toBeChecked();
    await terms.check();
    await expect(accept, 'the terms alone are not enough').toBeDisabled();
    await shot(page, 'terms-gate-age');
    await age.check();
    await expect(accept).toBeEnabled();
    await age.uncheck();
    await expect(accept).toBeDisabled();
    await age.check();
    await accept.click();

    await expect(page.locator('#terms-gate-title')).toHaveCount(0, { timeout: 20000 });
    expect(posted).toEqual([{ ageConfirmed: true }]);
  });

  test('an account the GET did not flag gets the box from the server\'s 400', async ({ page, consoleErrors }) => {
    const log = recordConsole(page);
    await routeProfile(page, undefined);
    const posted = await routeAcceptance(page, body => (
      (body as { ageConfirmed?: boolean } | null)?.ageConfirmed === true
        ? { status: 200, body: ACCEPTED }
        : { status: 400, body: { error: 'age-confirmation-required' } }
    ));
    await page.goto('/');
    await expect(page.locator('#terms-gate-title')).toBeVisible({ timeout: 20000 });
    // Every toast message the app raises from here on, read off its bus.
    const raised: string[] = [];
    await page.exposeFunction('__recordToast', (m: string) => { raised.push(m); });
    await page.evaluate(async () => {
      const bus = await import(/* @vite-ignore */ '/src/lib/notify.ts' as string) as typeof import('../../src/lib/notify');
      const seen = new Set<number>();
      bus.subscribe(() => {
        for (const t of bus.getToasts()) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          (window as unknown as { __recordToast(m: string): void }).__recordToast(t.message);
        }
      });
    });
    const age = page.locator('#confirm-age-gate');
    const accept = page.locator('.welcome__action');
    await expect(age).toHaveCount(0);

    await page.locator('#accept-legal-gate').check();
    await accept.click();
    await expect(age).toBeVisible();
    await expect(age).not.toBeChecked();
    await expect(page.locator('.welcome .auth-error')).toHaveText('Please confirm you are 18 or older to continue.');
    await expect(accept).toBeDisabled();

    await age.check();
    await accept.click();
    await expect(page.locator('#terms-gate-title')).toHaveCount(0, { timeout: 20000 });
    expect(posted).toEqual([null, { ageConfirmed: true }]);

    // The gate's own sentence was the whole answer: no "Recording acceptance
    // failed" toast on top of it. Toasts sit on a module-level bus that only
    // the app shell renders (a toast raised under the gate shows once the
    // shell mounts, if its 5 s are not up), so the bus itself is asked: the
    // dev server's copy of src/lib/notify.ts is the app's own module instance.
    expect(raised, 'no toast at any point').toEqual([]);
    await expect(page.locator('.top-nav__avatar')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.toast')).toHaveCount(0);

    // The stubbed 400 is the one console error this test may leave: exactly
    // one, from POST /api/terms-acceptance. Only that one entry is taken out
    // of the fixture's list, so any other error (a 400 from anywhere else
    // reads the same) still fails the run.
    const expected = log.filter(e => /status of 400\b/.test(e.text)
      && new URL(e.url, 'http://x').pathname === '/api/terms-acceptance');
    expect(expected, 'exactly one 400 from /api/terms-acceptance').toHaveLength(1);
    const at = consoleErrors.indexOf(expected[0].text);
    expect(at, 'the fixture saw that 400').toBeGreaterThanOrEqual(0);
    consoleErrors.splice(at, 1);
  });
});
