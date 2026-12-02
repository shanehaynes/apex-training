// The jq call the gh stubs share, as source text a stub embeds. A stub hands
// jq its data in a file instead of on stdin: on 2026-12-01 a stub piping
// through `spawnSync('jq', …, { input })` left jq's stdin socket open, so jq
// waited for EOF, the stub waited for jq, and agent:check sat for four hours.
// With a file there is no stdin to wait on, and the timeout fails the call
// in seconds if anything else hangs.
export const JQ_TIMEOUT_MS = 10_000;

/**
 * Defines `jq(filter, data)` → `{ stdout, stderr, status }`, as `gh --jq` would
 * answer; a jq that outlives the timeout (GH_STUB_JQ_TIMEOUT_MS, for the test)
 * is killed and answers status 124.
 */
export const STUB_JQ = `
function jq(filter, data) {
  const { spawnSync } = require('node:child_process');
  const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'gh-stub-jq-'));
  try {
    // JSON.stringify(undefined) is no JSON at all: jq reads an empty input and prints nothing.
    writeFileSync(join(dir, 'data.json'), JSON.stringify(data) ?? '');
    // A relative name, so jq's error text names data.json, not a random directory.
    const out = spawnSync('jq', ['-r', filter, 'data.json'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: Number(process.env.GH_STUB_JQ_TIMEOUT_MS ?? ${JQ_TIMEOUT_MS}),
      killSignal: 'SIGKILL',
    });
    if (out.error) return { stdout: '', stderr: 'gh stub: jq ' + (out.error.code ?? out.error.message) + '\\n', status: 124 };
    return { stdout: out.stdout, stderr: out.stderr, status: out.status ?? 1 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
`;
