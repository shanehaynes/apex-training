import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { test, expect, shot, supabaseRef, apexState } from '../lib/fixtures';
// @ts-expect-error plain-JS module shared with scripts/drive.mjs
import { fabricatedSession } from '../lib/session.mjs';

// Passkeys on the web (docs/specs/google-passkey-signin, M1: R1, R3, R4, R5).
//
// The shared intercept answers every /auth/v1/* it does not know with a
// fabricated session, so this spec routes GoTrue's settings and passkey
// endpoints itself (a page route outranks the context's). The browser half of
// each ceremony is real: Chromium's CDP virtual authenticator holds a
// resident credential for rpId "localhost" and signs the routed challenge,
// so supabase-js runs its actual navigator.credentials path. Only the
// NotAllowedError case stubs credentials.get, because that error is the
// browser's own sheet being dismissed, which a virtual authenticator has no
// way to do.
//
// The user agent is set on every test: headless Chromium on a Mac reports
// "Macintosh", and the rule under test is the user agent.

const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': '*',
};

const reply = (route: Route, status: number, body?: unknown) => route.fulfill({
  status,
  headers: CORS,
  ...(body === undefined ? {} : { contentType: 'application/json', body: JSON.stringify(body) }),
});

/** GoTrue's settings document, shaped like the real one (v2.196). */
const settings = (passkeys: boolean) => ({
  external: { anonymous_users: false, apple: false, google: false, email: true, phone: false },
  disable_signup: true,
  mailer_autoconfirm: false,
  phone_autoconfirm: false,
  sms_provider: '',
  saml_enabled: false,
  passkeys_enabled: passkeys,
});

const b64url = (buf: Buffer) => buf.toString('base64url');

async function routeSettings(page: Page, passkeys: boolean) {
  await page.route('**/auth/v1/settings', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    await reply(route, 200, settings(passkeys));
  });
}

/**
 * The positive signal every absence assertion waits for: the app has applied
 * GoTrue's answer, read off the dev bridge (src/dev/agentBridge.ts). The
 * bridge re-registers after React commits, so once it reports the answer the
 * screen already shows what that answer allows; an absent button then means
 * the gate hid it, not that the answer has not arrived.
 */
async function settingsApplied(page: Page, passkeys: boolean) {
  await expect.poll(async () => {
    const auth = await apexState<{ authSettingsLoaded?: boolean; authSettings?: { passkeys: boolean } }>(page, 'auth');
    return auth?.authSettingsLoaded === true ? auth.authSettings?.passkeys : 'not yet';
  }, { timeout: 20000 }).toBe(passkeys);
}

/** A platform authenticator, optionally already holding a passkey for localhost. */
async function virtualAuthenticator(page: Page, { withCredential }: { withCredential: boolean }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  if (withCredential) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    await cdp.send('WebAuthn.addCredential', {
      authenticatorId,
      credential: {
        credentialId: Buffer.from('apex-e2e-credential').toString('base64'),
        isResidentCredential: true,
        rpId: 'localhost',
        privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
        userHandle: Buffer.from('driver-user').toString('base64'),
        signCount: 0,
      },
    });
  }
}

/** GoTrue's sign-in pair: options, then verify (answered by `verify`). */
async function routeAuthentication(page: Page, verify: (body: Record<string, unknown>) => { status: number; body: unknown }) {
  const verified: Record<string, unknown>[] = [];
  await page.route('**/auth/v1/passkeys/authentication/**', async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fallback();
    if (req.url().endsWith('/options')) {
      return reply(route, 200, {
        challenge_id: 'challenge-signin',
        options: { challenge: b64url(randomBytes(32)), rpId: 'localhost', allowCredentials: [], userVerification: 'preferred', timeout: 60000 },
        expires_at: Math.floor(Date.now() / 1000) + 300,
      });
    }
    const body = req.postDataJSON() as Record<string, unknown>;
    verified.push(body);
    const answer = verify(body);
    return reply(route, answer.status, answer.body);
  });
  return verified;
}

const passkeyButton = (page: Page) => page.getByTestId('signin-passkey');

test.describe('sign in with a passkey', () => {
  test.use({ sessionSeed: false, freshProfile: false, userAgent: MAC_CHROME });

  test.beforeEach(() => {
    test.skip(!supabaseRef(), 'offline mode has no auth gate');
  });

  test('shows on a Mac, below the email form, and never on Create account', async ({ page }) => {
    await routeSettings(page, true);
    await page.goto('/');
    await expect(page.locator('.auth-card')).toBeVisible({ timeout: 20000 });
    await settingsApplied(page, true);

    await expect(passkeyButton(page)).toBeVisible();
    await expect(passkeyButton(page)).toHaveText('Sign in with a passkey');
    await expect(page.locator('.auth-divider')).toHaveText('or');
    // Below the form, not above it.
    const formBottom = (await page.locator('.auth-form').boundingBox())!;
    const buttonTop = (await passkeyButton(page).boundingBox())!;
    expect(buttonTop.y).toBeGreaterThan(formBottom.y + formBottom.height - 1);
    await shot(page, 'auth-card-providers-desktop');
    await page.setViewportSize({ width: 375, height: 812 });
    await shot(page, 'auth-card-providers-phone');

    await page.locator('.auth-toggle__option', { hasText: 'Create account' }).click();
    await expect(passkeyButton(page)).toHaveCount(0);
    await expect(page.locator('.auth-divider')).toHaveCount(0);
    await page.locator('.auth-toggle__option', { hasText: 'Sign in' }).click();
    await expect(passkeyButton(page)).toBeVisible();
  });

  test('is absent when GoTrue says passkeys are off', async ({ page }) => {
    await routeSettings(page, false);
    await page.goto('/');
    await expect(page.locator('.auth-card')).toBeVisible({ timeout: 20000 });
    await settingsApplied(page, false);
    await expect(passkeyButton(page)).toHaveCount(0);
    await expect(page.locator('.auth-divider')).toHaveCount(0);
  });

  test('is absent in a browser without WebAuthn', async ({ page }) => {
    await page.addInitScript(() => { delete (window as { PublicKeyCredential?: unknown }).PublicKeyCredential; });
    await routeSettings(page, true);
    await page.goto('/');
    await expect(page.locator('.auth-card')).toBeVisible({ timeout: 20000 });
    await settingsApplied(page, true);
    await expect(passkeyButton(page)).toHaveCount(0);
  });

  test('signs in through options → the authenticator → verify', async ({ page }) => {
    await virtualAuthenticator(page, { withCredential: true });
    const verified = await routeAuthentication(page, () => ({ status: 200, body: fabricatedSession() }));
    await routeSettings(page, true);

    await page.goto('/');
    await passkeyButton(page).click();

    // The same signed-in app a password produces.
    await expect(page.locator('.top-nav__avatar')).toBeVisible({ timeout: 20000 });
    expect(verified).toHaveLength(1);
    expect(verified[0].challenge_id).toBe('challenge-signin');
    const credential = verified[0].credential as { id: string; type: string; response: Record<string, unknown> };
    expect(credential.type).toBe('public-key');
    expect(credential.id).toBe(b64url(Buffer.from('apex-e2e-credential')));
    expect(credential.response).toHaveProperty('signature');
  });

  test('a refused verification says so and points to the password form', async ({ page }) => {
    await virtualAuthenticator(page, { withCredential: true });
    await routeAuthentication(page, () => ({
      status: 400, body: { code: 400, error_code: 'validation_failed', msg: 'Passkey verification failed' },
    }));
    await routeSettings(page, true);

    await page.goto('/');
    await passkeyButton(page).click();

    const error = page.getByTestId('passkey-error');
    await expect(error).toHaveText('That passkey could not sign you in. Try again, or sign in with your email and password.');
    await expect(error).toHaveClass(/auth-error/);
    await expect(page.locator('input[name="password"]')).toBeVisible();
    await expect(passkeyButton(page)).toBeEnabled();
  });

  test('a dismissed sheet (NotAllowedError) gets no Apex error', async ({ page }) => {
    await page.addInitScript(() => {
      navigator.credentials.get = () => Promise.reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'));
    });
    const verified = await routeAuthentication(page, () => ({ status: 500, body: {} }));
    await routeSettings(page, true);

    await page.goto('/');
    await passkeyButton(page).click();
    // Back to idle: the attempt finished, and said nothing.
    await expect(passkeyButton(page)).toHaveText('Sign in with a passkey');
    await expect(passkeyButton(page)).toBeEnabled();
    await expect(page.locator('.auth-error')).toHaveCount(0);
    expect(verified).toHaveLength(0);
  });
});

test.describe('sign in with a passkey — off an Apple OS', () => {
  test.use({ sessionSeed: false, freshProfile: false, userAgent: WINDOWS_CHROME });

  test('is absent on Windows, with passkeys on', async ({ page }) => {
    test.skip(!supabaseRef(), 'offline mode has no auth gate');
    await routeSettings(page, true);
    await page.goto('/');
    await expect(page.locator('.auth-card')).toBeVisible({ timeout: 20000 });
    await settingsApplied(page, true);
    await expect(passkeyButton(page)).toHaveCount(0);
  });
});

interface StoredPasskey { id: string; friendly_name: string; created_at: string; last_used_at?: string }

/** What the routed DELETE does besides the server's own behaviour. */
interface DeleteFaults {
  /** Remove it, then answer with this status instead: the answer is lost. */
  lostAnswer?: number;
}

/** GoTrue's management endpoints over an in-memory list, as the server behaves. */
async function routePasskeys(page: Page, initial: StoredPasskey[], faults: DeleteFaults = {}) {
  const store = [...initial];
  await page.route(/\/auth\/v1\/passkeys(\/|$)/, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*\/auth\/v1\/passkeys/, '');
    if (req.method() === 'OPTIONS') return route.fallback();
    if (path === '/registration/options') {
      return reply(route, 200, {
        challenge_id: 'challenge-register',
        options: {
          challenge: b64url(randomBytes(32)),
          rp: { id: 'localhost', name: 'Apex' },
          user: { id: b64url(Buffer.from('driver-user')), name: 'driver@example.com', displayName: 'driver@example.com' },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
          attestation: 'none',
          timeout: 60000,
        },
        expires_at: Math.floor(Date.now() / 1000) + 300,
      });
    }
    if (path === '/registration/verify') {
      const added = { id: 'pk-new', friendly_name: 'Chrome on Mac', created_at: '2026-09-07T08:00:00Z' };
      store.push(added);
      return reply(route, 200, added);
    }
    if (path === '' || path === '/') {
      return reply(route, 200, store);
    }
    const id = path.slice(1);
    const at = store.findIndex(p => p.id === id);
    if (at < 0) return reply(route, 404, { code: 404, error_code: 'not_found', msg: 'Passkey not found' });
    if (req.method() === 'PATCH') {
      store[at] = { ...store[at], friendly_name: (req.postDataJSON() as { friendly_name: string }).friendly_name };
      return reply(route, 200, store[at]);
    }
    if (req.method() === 'DELETE') {
      store.splice(at, 1);
      if (faults.lostAnswer) return reply(route, faults.lostAnswer, { code: faults.lostAnswer, error_code: 'unexpected_failure', msg: 'Lost' });
      return reply(route, 204);
    }
    return route.fallback();
  });
  return store;
}

test.describe('Profile → Passkeys', () => {
  test.use({ userAgent: MAC_CHROME });

  test('lists, adds, renames, and removes only after a confirmation that names it', async ({ page }) => {
    test.skip(!supabaseRef(), 'offline mode has no profile');
    await virtualAuthenticator(page, { withCredential: false });
    const store = await routePasskeys(page, [
      { id: 'pk-phone', friendly_name: 'iCloud Keychain', created_at: '2026-08-01T09:00:00Z', last_used_at: '2026-09-06T07:00:00Z' },
      { id: 'pk-yubikey', friendly_name: 'YubiKey', created_at: '2026-08-15T09:00:00Z' },
    ]);
    await routeSettings(page, true);

    await page.goto('/');
    await page.locator('.top-nav__avatar').click();
    await expect(page.locator('.profile-view')).toBeVisible();

    const fold = page.locator('.profile-fold', { hasText: 'Passkeys' });
    await expect(fold.locator('.profile-fold__status')).toHaveText('2 passkeys');
    await fold.locator('.profile-fold__toggle').click();
    await expect(fold.locator('.profile-hint').first()).toHaveText(/also signs you in to the Apex iPhone app \(version 1\.1\s+or later\)\./);
    const rows = fold.getByTestId('passkey-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('iCloud Keychain');
    await expect(rows.nth(0)).toContainText('last used');
    await expect(rows.nth(1)).toContainText('never used');
    await shot(page, 'profile-passkeys');

    // Add: the virtual authenticator creates it, GoTrue's verify lists it.
    await fold.getByRole('button', { name: 'Add a passkey' }).click();
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(2)).toContainText('Chrome on Mac');
    await expect(fold.locator('.profile-fold__status')).toHaveText('3 passkeys');

    // Rename.
    await fold.getByRole('button', { name: 'Rename YubiKey' }).click();
    const input = fold.getByRole('textbox', { name: 'New name for YubiKey' });
    await expect(input).toHaveValue('YubiKey');
    await input.fill('Desk key');
    await fold.getByRole('button', { name: 'Save' }).click();
    await expect(rows.nth(1)).toContainText('Desk key');
    expect(store.find(p => p.id === 'pk-yubikey')?.friendly_name).toBe('Desk key');

    // Remove asks first, by name, and a Cancel removes nothing.
    await fold.getByRole('button', { name: 'Remove iCloud Keychain' }).click();
    const confirm = fold.getByRole('group', { name: 'Remove iCloud Keychain?' });
    await expect(confirm).toContainText('Remove “iCloud Keychain”?');
    await shot(page, 'profile-passkeys-remove');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(rows).toHaveCount(3);
    expect(store).toHaveLength(3);

    await fold.getByRole('button', { name: 'Remove iCloud Keychain' }).click();
    await fold.getByRole('group', { name: 'Remove iCloud Keychain?' }).getByRole('button', { name: 'Remove passkey' }).click();
    await expect(rows).toHaveCount(2);
    await expect(fold.getByTestId('passkey-list')).not.toContainText('iCloud Keychain');
    expect(store.map(p => p.id)).toEqual(['pk-yubikey', 'pk-new']);
  });
});

test.describe('Profile → Passkeys — a remove that does not answer cleanly', () => {
  test.use({ userAgent: MAC_CHROME });

  const twoPasskeys = (): StoredPasskey[] => [
    { id: 'pk-phone', friendly_name: 'iCloud Keychain', created_at: '2026-08-01T09:00:00Z' },
    { id: 'pk-yubikey', friendly_name: 'YubiKey', created_at: '2026-08-15T09:00:00Z' },
  ];

  async function openSection(page: Page) {
    await page.goto('/');
    await page.locator('.top-nav__avatar').click();
    await expect(page.locator('.profile-view')).toBeVisible();
    const fold = page.locator('.profile-fold', { hasText: 'Passkeys' });
    await expect(fold.locator('.profile-fold__status')).toHaveText('2 passkeys');
    await fold.locator('.profile-fold__toggle').click();
    await expect(fold.getByTestId('passkey-row')).toHaveCount(2);
    return fold;
  }

  test('one already removed elsewhere (GoTrue 404) just leaves the list', async ({ page }) => {
    test.skip(!supabaseRef(), 'offline mode has no profile');
    const store = await routePasskeys(page, twoPasskeys());
    await routeSettings(page, true);
    const fold = await openSection(page);

    // Another device removes it while this page still lists it.
    store.splice(store.findIndex(p => p.id === 'pk-phone'), 1);
    await fold.getByRole('button', { name: 'Remove iCloud Keychain' }).click();
    await fold.getByRole('group', { name: 'Remove iCloud Keychain?' }).getByRole('button', { name: 'Remove passkey' }).click();

    await expect(fold.getByTestId('passkey-row')).toHaveCount(1);
    await expect(fold.getByTestId('passkey-list')).not.toContainText('iCloud Keychain');
    await expect(fold.getByTestId('passkeys-error')).toHaveCount(0);
    await expect(fold).not.toContainText('Nothing was removed');
  });

  test('a failed answer reloads the list and claims only what it knows', async ({ page }) => {
    test.skip(!supabaseRef(), 'offline mode has no profile');
    // GoTrue removed it, but the answer that says so is a 500.
    const store = await routePasskeys(page, twoPasskeys(), { lostAnswer: 500 });
    await routeSettings(page, true);
    const fold = await openSection(page);

    await fold.getByRole('button', { name: 'Remove iCloud Keychain' }).click();
    await fold.getByRole('group', { name: 'Remove iCloud Keychain?' }).getByRole('button', { name: 'Remove passkey' }).click();

    await expect(fold.getByTestId('passkeys-error'))
      .toHaveText('Could not confirm the passkey was removed. If it is still listed, try again.');
    // The reloaded list shows what the server holds.
    await expect(fold.getByTestId('passkey-row')).toHaveCount(1);
    await expect(fold.getByTestId('passkey-list')).not.toContainText('iCloud Keychain');
    await expect(fold).not.toContainText('Nothing was removed');
    expect(store.map(p => p.id)).toEqual(['pk-yubikey']);
  });
});

test.describe('Profile → Passkeys — off an Apple OS', () => {
  test.use({ userAgent: WINDOWS_CHROME });

  test('is absent on Windows, with passkeys on', async ({ page }) => {
    test.skip(!supabaseRef(), 'offline mode has no profile');
    await routeSettings(page, true);
    await page.goto('/');
    await page.locator('.top-nav__avatar').click();
    await expect(page.locator('.profile-view')).toBeVisible();
    await settingsApplied(page, true);
    await expect(page.locator('.profile-fold', { hasText: 'Passkeys' })).toHaveCount(0);
    // The section it would sit beside is there.
    await expect(page.locator('.profile-fold', { hasText: 'Change password' })).toBeVisible();
  });
});
