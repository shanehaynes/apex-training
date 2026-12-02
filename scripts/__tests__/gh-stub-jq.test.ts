// The gh stubs' jq call cannot hang: jq never gets a stdin to wait on, and a
// jq that hangs anyway is killed on the timeout. Each case runs a stub that
// is the helper alone, with a shim `jq` first on PATH where the case needs one.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STUB_JQ } from './gh-stub-jq';

const STUB = `#!/usr/bin/env node
const out = jq(process.argv[2], JSON.parse(process.argv[3] ?? 'null') ?? undefined);
process.stdout.write(out.stdout);
process.stderr.write(out.stderr);
process.exit(out.status);
${STUB_JQ}`;

let work: string;
let stub: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'apex-gh-stub-jq-'));
  stub = join(work, 'stub');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
});

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

/** A `jq` on PATH ahead of the real one, running `body` as bash. */
function shim(name: string, body: string): string {
  const dir = join(work, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'jq'), `#!/bin/bash\n${body}\n`);
  chmodSync(join(dir, 'jq'), 0o755);
  return dir;
}

/** Runs the stub; `input` arrives on a pipe, which spawnSync otherwise closes at once. */
function run(args: string[], env: NodeJS.ProcessEnv = {}, input?: string) {
  const started = Date.now();
  const r = spawnSync(stub, args, { encoding: 'utf8', env: { ...process.env, ...env }, input, timeout: 20_000, killSignal: 'SIGKILL' });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - started };
}

describe('the gh stubs’ jq call', () => {
  it('answers as gh --jq does: raw output of the filter over the data', () => {
    const r = run(['.[] | .name', JSON.stringify([{ name: 'check' }, { name: 'evals' }])]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('check\nevals\n');
  });

  it('no data (an undefined answer) prints nothing and succeeds, as an empty stdin did', () => {
    const r = run(['.name']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('');
  });

  it("a filter jq rejects carries jq's status and message", () => {
    const r = run(['.[', '{}']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/jq: error/);
  });

  it('gives jq no stdin to wait on: its stdin is /dev/null, and its data a file', () => {
    // The 2026-12-01 hang: jq's stdin was a socket that never reached EOF.
    // The stub itself gets a live pipe, so inheriting it would fail here too.
    const path = shim('checks-stdin', `[ /dev/stdin -ef /dev/null ] || { echo "stdin is not /dev/null" >&2; exit 3; }\nexec ${JSON.stringify(realJq())} "$@"`);
    const r = run(['.n', '{"n":7}'], { PATH: `${path}:${process.env.PATH}` }, 'live stdin');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('7\n');
  });

  it("jq's error text names data.json, not the call's random directory", () => {
    const r = run(['error("boom")', '{}']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/^jq: error \(at data\.json:\d+\): boom$/m);
  });

  it('a jq that hangs anyway is killed on the timeout and answers 124', () => {
    const path = shim('hangs', 'exec sleep 60');
    const r = run(['.', '{}'], { PATH: `${path}:${process.env.PATH}`, GH_STUB_JQ_TIMEOUT_MS: '300' });
    expect(r.status).toBe(124);
    expect(r.stderr).toBe('gh stub: jq ETIMEDOUT\n');
    expect(r.ms).toBeLessThan(5_000);
  });
});

function realJq(): string {
  const r = spawnSync('/bin/sh', ['-c', 'command -v jq'], { encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
  const path = r.stdout.trim();
  if (r.status !== 0 || !path) throw new Error('jq is not on PATH; the gh stubs need it');
  return path;
}
