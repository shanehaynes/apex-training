// R15, R18 and R19 against the LOCAL Supabase stack (docs/specs/google-passkey-signin).
//
// With the Before User Created hook on (supabase/config.toml) and sign-ups
// enabled, GoTrue refuses every self-service way to create an account except
// Google: public /signup, /otp with create_user, and generate_link for a new
// address. /api/signup still creates one, because it uses the admin API, which
// the hook does not see, and only then invites the user it made. A password
// sign-in to an existing account is untouched. The unit tests mock GoTrue, so
// none of that is proven there.
//
// /api/signup runs for real against GoTrue, with Cloudflare's published
// always-pass test secret (R19's local path, DEPLOY_MULTI_USER.md). The test
// stays hermetic: siteverify (challenges.cloudflare.com, and only it) is
// answered in-process as Cloudflare answers that secret, and the mail is
// stubbed.
//
// R18 is proven on direct auth.users inserts with psql, as rls-coverage does:
// the local stack cannot mint a Google identity.
//
// Requires: supabase start with this branch's config.toml, phase61 applied, then
//   scripts/with-stack-lock.sh sh -c 'APEX_LOCAL_SUPABASE=1 vitest run api/__tests__/integration/signup-hook'
// Skipped instantly when APEX_LOCAL_SUPABASE is unset.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import signupHandler from '../../_lib/handlers/signup';
import termsAcceptanceHandler from '../../_lib/handlers/termsAcceptance';
import { sendAccountEmail } from '../../_lib/mailer';
// @ts-expect-error plain-JS helper shared with the seed scripts
import { localSupabaseEnv } from '../../../scripts/lib/localEnv.mjs';

vi.mock('../../_lib/mailer.js', () => ({ sendAccountEmail: vi.fn(async () => undefined) }));

const RUN = !!process.env.APEX_LOCAL_SUPABASE;
const HOOK_MESSAGE = 'Accounts are created at apex-training.app.';
/** Cloudflare's always-pass Turnstile secret (developers.cloudflare.com/turnstile/troubleshooting/testing). */
const TURNSTILE_TEST_SECRET = '1x0000000000000000000000000000000AA';
const PREFIX = 'itest-hook-';
const PASSWORD = 'apex-agent-password';

let container = '';

// The iOS fixture contract (docs/ios/testing-and-ci.md §2), written the way
// ios-read.integration.test.ts's fixture() writes it: two-space JSON and a
// newline, created with APEX_FIXTURES_WRITE=1 and compared byte for byte
// otherwise. The one body this emits has nothing volatile to normalize.
const WRITE_FIXTURES = !!process.env.APEX_FIXTURES_WRITE;
const FIXTURE_DIR = join(__dirname, '..', '..', '..', 'ios', 'Fixtures');

function fixture(name: string, payload: unknown): void {
  const path = join(FIXTURE_DIR, name);
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  if (WRITE_FIXTURES) {
    mkdirSync(FIXTURE_DIR, { recursive: true });
    writeFileSync(path, text);
    return;
  }
  expect(existsSync(path), `${name} missing — run with APEX_FIXTURES_WRITE=1 to create it`).toBe(true);
  expect(readFileSync(path, 'utf8'), `${name} drifted — re-run with APEX_FIXTURES_WRITE=1 and commit if deliberate`).toBe(text);
}

function sql(query: string): string[] {
  const out = execFileSync(
    'docker',
    ['exec', '-i', container, 'psql', '-qAtX', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-c', query],
    { encoding: 'utf8' },
  );
  return out.split('\n').map(l => l.trim()).filter(Boolean);
}

const address = (tag: string) => `${PREFIX}${tag}-${Date.now()}@apex.local`;

function makeRes() {
  const out = { status: 0, body: undefined as unknown };
  const res = {
    status(c: number) { out.status = c; return res; },
    json(b: unknown) { out.body = b; return res; },
    send(b: unknown) { out.body = b; return res; },
    setHeader() { return res; },
  } as unknown as VercelResponse;
  return { res, out };
}

describe.skipIf(!RUN)('the Before User Created hook, local stack', () => {
  let env: { url: string; anonKey: string; serviceKey: string };
  let admin: SupabaseClient;
  let anon: SupabaseClient;

  async function sweep() {
    sql(`DELETE FROM auth.users WHERE email LIKE '${PREFIX}%'`);
  }

  const userCount = (email: string) => sql(`SELECT count(*) FROM auth.users WHERE email = '${email}'`)[0];

  beforeAll(async () => {
    container = execFileSync('bash', ['-c', '. scripts/lib/project-id.sh && apex_container db'], { encoding: 'utf8' }).trim();
    expect(container, 'the local Supabase database container is not running').not.toBe('');
    env = localSupabaseEnv();
    process.env.VITE_SUPABASE_URL = env.url;
    process.env.SUPABASE_SERVICE_ROLE_KEY = env.serviceKey;
    admin = createClient(env.url, env.serviceKey, { auth: { persistSession: false } });
    anon = createClient(env.url, env.anonKey, { auth: { persistSession: false } });
    await sweep();

    // The preconditions, said out loud: sign-ups on (so the hook runs at all;
    // it sits behind DisableSignup) and the function in place.
    const settings = await (await fetch(`${env.url}/auth/v1/settings`, { headers: { apikey: env.anonKey } })).json() as { disable_signup?: boolean };
    expect(settings.disable_signup, 'enable_signup must be true in config.toml').toBe(false);
    expect(sql(`SELECT to_regprocedure('public.hook_before_user_created(jsonb)') IS NOT NULL`)).toEqual(['t']);
  });

  afterAll(async () => {
    if (RUN && container) await sweep();
  });

  it('lets only a Google identity with an email through, and only GoTrue may call it', () => {
    const call = (event: object) => sql(`SELECT public.hook_before_user_created('${JSON.stringify(event)}'::jsonb)`)[0];
    const refusal = JSON.stringify({ error: { message: HOOK_MESSAGE, http_code: 403 } });
    expect(call({ user: { email: 'a@example.com', app_metadata: { provider: 'google', providers: ['google'] }, identities: [] } })).toBe('{}');
    expect(JSON.parse(call({ user: { email: 'a@example.com', app_metadata: { provider: 'email' } } }))).toEqual(JSON.parse(refusal));
    expect(JSON.parse(call({ user: { email: '', app_metadata: { provider: 'google' } } }))).toEqual(JSON.parse(refusal));
    expect(JSON.parse(call({ user: { app_metadata: { provider: 'google' } } }))).toEqual(JSON.parse(refusal));
    expect(JSON.parse(call({ user: { email: 'a@example.com', app_metadata: { provider: 'github' } } }))).toEqual(JSON.parse(refusal));

    const can = (role: string) => sql(`SELECT has_function_privilege('${role}', 'public.hook_before_user_created(jsonb)', 'EXECUTE')`)[0];
    expect(can('supabase_auth_admin')).toBe('t');
    expect(can('anon')).toBe('f');
    expect(can('authenticated')).toBe('f');
  });

  it('refuses a public sign-up with the hook\'s 403, and creates nobody', async () => {
    const email = address('signup');
    const { data, error } = await anon.auth.signUp({ email, password: PASSWORD });
    expect(error?.status).toBe(403);
    expect(error?.message).toBe(HOOK_MESSAGE);
    expect(data.user).toBeNull();
    expect(userCount(email)).toBe('0');
  });

  it('refuses a magic link that would create the address', async () => {
    const email = address('otp');
    const { error } = await anon.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    expect(error?.status).toBe(403);
    expect(error?.message).toBe(HOOK_MESSAGE);
    expect(userCount(email)).toBe('0');
  });

  it('refuses generate_link for a new address, which is why /api/signup creates first', async () => {
    const email = address('invite');
    const { error } = await admin.auth.admin.generateLink({ type: 'invite', email });
    expect(error?.status).toBe(403);
    expect(error?.message).toBe(HOOK_MESSAGE);
    expect(userCount(email)).toBe('0');
  });

  // DEPLOY_MULTI_USER.md §7 step 5, the pre-flip proof, in the documented
  // shape: a raw service-role POST to generate_link, an invite for a new
  // .invalid address. Production runs it with sign-ups still off; the local
  // stack has them on (beforeAll), which generate_link ignores either way
  // (mail.go never checks DisableSignup for an invite), so this is the same
  // path production takes.
  it('refuses the pre-flip probe (service-role generate_link invite, new .invalid address) with the hook\'s 403', async () => {
    const email = `apex-hook-probe-${Date.now()}@example.invalid`;
    try {
      const res = await fetch(`${env.url}/auth/v1/admin/generate_link`, {
        method: 'POST',
        headers: { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'invite', email }),
      });
      const body = await res.json() as { msg?: string };
      expect(res.status).toBe(403);
      expect(body.msg).toBe(HOOK_MESSAGE);
      expect(userCount(email)).toBe('0');
    } finally {
      // Outside the itest- prefix the sweep clears, so cleaned here if it ever got through.
      sql(`DELETE FROM auth.users WHERE email = '${email}'`);
    }
  });

  it('/api/signup still creates the account, stamped, then invites it', async () => {
    const email = address('api');
    process.env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRET;
    // Hermetic: Cloudflare's siteverify is answered here as it answers the
    // always-pass test secret; every other request (GoTrue) goes through.
    const realFetch = globalThis.fetch;
    const verified: URLSearchParams[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url).hostname === 'challenges.cloudflare.com') {
        verified.push(new URLSearchParams(String(init?.body)));
        return new Response(JSON.stringify({ success: true, 'error-codes': [] }), { headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input, init);
    });
    try {
      const { res, out } = makeRes();
      await signupHandler({
        method: 'POST',
        headers: { host: 'localhost:5173' },
        query: {},
        body: { email, captchaToken: 'XXXX.DUMMY.TOKEN.XXXX', ageConfirmed: true },
      } as unknown as VercelRequest, res);
      expect(out).toEqual({ status: 200, body: { status: 'pending' } });
    } finally {
      spy.mockRestore();
      delete process.env.TURNSTILE_SECRET_KEY;
    }
    expect(verified).toHaveLength(1);
    expect(verified[0].get('secret')).toBe(TURNSTILE_TEST_SECRET);
    expect(verified[0].get('response')).toBe('XXXX.DUMMY.TOKEN.XXXX');

    const [row] = sql(`SELECT raw_app_meta_data->>'age_confirmed_at' IS NOT NULL, invited_at IS NOT NULL, email_confirmed_at IS NULL FROM auth.users WHERE email = '${email}'`);
    // Stamped at creation, invited by the no-hook generate_link branch, and
    // unconfirmed until the mailbox owner opens the link. (GoTrue gives a
    // user created with no password a random one of its own, which nobody
    // holds; the request itself sends none, as signup-create-user.test.ts pins.)
    expect(row).toBe('t|t|t');
    expect(vi.mocked(sendAccountEmail)).toHaveBeenCalledOnce();
    expect(vi.mocked(sendAccountEmail).mock.calls[0][0].to).toBe(email);
  });

  it('leaves a password sign-in to an existing account alone', async () => {
    const email = address('password');
    const { error: createErr } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    expect(createErr).toBeNull();
    const { data, error } = await anon.auth.signInWithPassword({ email, password: PASSWORD });
    expect(error).toBeNull();
    expect(data.session?.access_token).toBeTruthy();
  });

  it('refuses a Google-born account\'s acceptance without the 18+ attestation, and pins the iOS body (R16, R12)', async () => {
    // A Google identity with no stamp and no invite. The local stack cannot
    // mint a Google sign-in, so a password account is given Google's
    // app_metadata.providers, which is what GoTrue records for one.
    const email = address('google-born');
    const { data: created, error: createErr } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    expect(createErr).toBeNull();
    const id = created.user!.id;
    sql(`UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || '{"provider":"google","providers":["google"]}'::jsonb WHERE id = '${id}'`);
    const { data: signedIn, error: signInErr } = await anon.auth.signInWithPassword({ email, password: PASSWORD });
    expect(signInErr).toBeNull();
    const token = signedIn.session!.access_token;

    const { res, out } = makeRes();
    await termsAcceptanceHandler({
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      query: {},
      body: {},
      cookies: {},
    } as unknown as VercelRequest, res);
    expect(out.status).toBe(400);
    expect(out.body).toEqual({ error: 'age-confirmation-required' });
    fixture('terms-acceptance-age-required.json', out.body);
    expect(sql(`SELECT count(*) FROM public.terms_acceptances WHERE user_id = '${id}'`)[0]).toBe('0');
    expect(sql(`SELECT raw_app_meta_data->>'age_confirmed_at' IS NULL FROM auth.users WHERE id = '${id}'`)[0]).toBe('t');
  });

  it('names a new account from Google\'s full_name or name, trimmed and bounded, else the email prefix (R18)', () => {
    const nameFor = (tag: string, meta: Record<string, string>) => {
      const email = `${PREFIX}name-${tag}@apex.local`;
      const [id] = sql(`
        INSERT INTO auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
        VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                '${email}', '${JSON.stringify(meta).replace(/'/g, "''")}'::jsonb, '{"provider":"google"}'::jsonb, now(), now())
        RETURNING id`);
      // As JSON, so sql()'s line trim cannot hide whitespace the rule kept.
      const name = JSON.parse(sql(`SELECT to_json(display_name) FROM public.profiles WHERE id = '${id}'`)[0] ?? 'null') as string;
      expect(patchAccepts(name), `${tag}: ${JSON.stringify(name)} is a name PATCH /api/profile takes as it is`).toBe(true);
      return name;
    };
    // PATCH /api/profile's display_name rule (profile.ts), and it stores trim().
    const patchAccepts = (v: string) => Boolean(v.trim()) && v.length <= 80 && v.trim() === v;
    expect(nameFor('ada', { full_name: 'Ada Lovelace', name: 'Ada' })).toBe('Ada Lovelace');
    expect(nameFor('padded', { full_name: '  Ada Lovelace \t' })).toBe('Ada Lovelace');
    expect(nameFor('name-only', { name: 'Grace Hopper' })).toBe('Grace Hopper');
    expect(nameFor('blank-full', { full_name: '   ', name: 'Grace Hopper' })).toBe('Grace Hopper');
    expect(nameFor('blank', { full_name: '  ' })).toBe(`${PREFIX}name-blank`);
    expect(nameFor('empty', { full_name: '' })).toBe(`${PREFIX}name-empty`);
    expect(nameFor('none', {})).toBe(`${PREFIX}name-none`);
    expect(nameFor('long', { full_name: 'x'.repeat(200) })).toBe('x'.repeat(80));
    // JS trim()'s whitespace, not just ASCII: NBSP alone (or with its kin) is
    // blank, and falls back past name to the email prefix.
    expect(nameFor('nbsp', { full_name: '\u00a0\u00a0' })).toBe(`${PREFIX}name-nbsp`);
    expect(nameFor('js-space', { full_name: '\u3000\u2003Ada\u00a0\ufeff', name: 'x' })).toBe('Ada');
    expect(nameFor('js-space-only', { full_name: '\u2028\u202f\u205f\u1680\u000b', name: '\u00a0' })).toBe(`${PREFIX}name-js-space-only`);
    // 50 emoji are 100 UTF-16 units (JS .length): cut to 40, never half a pair.
    const emoji = '\u{1F3D4}'; // one code point, two UTF-16 units
    const stored = nameFor('emoji', { full_name: emoji.repeat(50) });
    expect(stored).toBe(emoji.repeat(40));
    expect(patchAccepts(stored)).toBe(true);
    // Cut at 80 units and trimmed again: a space at the cut is not kept.
    expect(nameFor('cut-space', { full_name: 'a'.repeat(79) + ' b' })).toBe('a'.repeat(79));
    // An emoji straddling the 80th unit is dropped whole.
    expect(nameFor('straddle', { full_name: 'a'.repeat(79) + emoji })).toBe('a'.repeat(79));
    // An explicit display_name (a direct sign-up's `data`) still wins.
    expect(nameFor('explicit', { display_name: 'Chosen', full_name: 'Ada Lovelace' })).toBe('Chosen');
  });
});
