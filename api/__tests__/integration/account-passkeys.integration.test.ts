// R6 against the LOCAL Supabase stack: a passkey row in GoTrue's own
// auth.webauthn_credentials is listed by the export through the real admin
// client, and is gone once DELETE /api/account has run. The unit tests mock
// the admin API, so they cannot see either: whether the admin list really
// reads that table, or whether the row cascades from auth.users.
//
// The row is written with psql inside the stack's database container, as
// rls-coverage.integration.test.ts reads the catalog: PostgREST does not
// expose the auth schema, and there is no Postgres driver in package.json.
// No ceremony is run, so the key bytes are placeholders.
//
// Requires: supabase start, then
//   scripts/with-stack-lock.sh sh -c 'APEX_LOCAL_SUPABASE=1 vitest run api/__tests__/integration/account-passkeys'
// Skipped instantly when APEX_LOCAL_SUPABASE is unset.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import accountHandler from '../../_lib/handlers/account';
// @ts-expect-error plain-JS helper shared with the seed scripts
import { localSupabaseEnv } from '../../../scripts/lib/localEnv.mjs';

const RUN = !!process.env.APEX_LOCAL_SUPABASE;
const EMAIL = 'itest-passkeys@apex.local';
const PASSWORD = 'apex-agent-password';

let container = '';

function sql(query: string): string[] {
  const out = execFileSync(
    'docker',
    ['exec', '-i', container, 'psql', '-qAtX', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-c', query],
    { encoding: 'utf8' },
  );
  return out.split('\n').map(l => l.trim()).filter(Boolean);
}

function makeRes() {
  const captured: { status: number; body: unknown } = { status: 200, body: undefined };
  const written: Buffer[] = [];
  const res = {
    setHeader: () => res,
    status(code: number) { captured.status = code; return res; },
    json(body: unknown) { captured.body = body; return res; },
    send(body: unknown) { captured.body = body; return res; },
    write(chunk: string | Buffer) { written.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return true; },
    end() { if (written.length) captured.body = Buffer.concat(written).toString('utf8'); return res; },
  } as unknown as VercelResponse;
  return { res, captured };
}

const req = (method: string, token: string, body?: unknown) => ({
  method, headers: { authorization: `Bearer ${token}` }, query: {}, body, cookies: {},
}) as unknown as VercelRequest;

describe.skipIf(!RUN)('account export and deletion — passkeys, local stack', () => {
  let admin: SupabaseClient;
  let userId = '';
  let token = '';

  async function removeLeftover() {
    const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
    const stale = data?.users.find(u => u.email === EMAIL);
    if (stale) await admin.auth.admin.deleteUser(stale.id);
  }

  beforeAll(async () => {
    container = execFileSync('bash', ['-c', '. scripts/lib/project-id.sh && apex_container db'], { encoding: 'utf8' }).trim();
    expect(container, 'the local Supabase database container is not running').not.toBe('');
    expect(sql(`SELECT to_regclass('auth.webauthn_credentials') IS NOT NULL`)).toEqual(['t']);

    const env = localSupabaseEnv();
    process.env.VITE_SUPABASE_URL = env.url;
    process.env.SUPABASE_SERVICE_ROLE_KEY = env.serviceKey;
    admin = createClient(env.url, env.serviceKey, { auth: { persistSession: false } });
    await removeLeftover();

    const { data: created, error } = await admin.auth.admin.createUser({ email: EMAIL, password: PASSWORD, email_confirm: true });
    if (error || !created.user) throw new Error(`create failed: ${error?.message}`);
    userId = created.user.id;
    const res = await fetch(`${env.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: env.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    token = (await res.json() as { access_token: string }).access_token;
  });

  afterAll(async () => {
    if (RUN && admin) await removeLeftover();
  });

  it('lists the passkey without key material, and the delete leaves no row', async () => {
    const [passkeyId] = sql(`
      INSERT INTO auth.webauthn_credentials (user_id, credential_id, public_key, friendly_name, last_used_at)
      VALUES ('${userId}', '\\x637265642d697465737431', '\\x0102030405', 'iTest Keychain', '2026-12-02T07:30:00Z')
      RETURNING id`);

    const exported = makeRes();
    await accountHandler(req('GET', token), exported.res);
    expect(exported.captured.status).toBe(200);
    const body = JSON.parse(exported.captured.body as string) as Record<string, unknown>;
    expect(body.passkeysUnavailable).toBeUndefined();
    expect(body.passkeys).toEqual([
      expect.objectContaining({ id: passkeyId, friendly_name: 'iTest Keychain' }),
    ]);
    const [listed] = body.passkeys as Record<string, unknown>[];
    expect(Object.keys(listed).sort()).toEqual(['created_at', 'friendly_name', 'id', 'last_used_at']);
    expect(new Date(String(listed.last_used_at)).toISOString()).toBe('2026-12-02T07:30:00.000Z');

    const deleted = makeRes();
    await accountHandler(req('DELETE', token, { confirm: 'DELETE' }), deleted.res);
    expect(deleted.captured.status).toBe(200);
    expect(sql(`SELECT count(*) FROM auth.webauthn_credentials WHERE user_id = '${userId}'`)).toEqual(['0']);
  });
});
