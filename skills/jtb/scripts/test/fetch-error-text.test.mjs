/**
 * Error text a tracker or the network hands back is printed by the fetch
 * subcommands (compliance, pr, review, standup) and by the two scripts' top-level
 * handlers. MCP returns that same stderr text to the model. Every one of these
 * print sites must show the reason on one clean line: no line break that can
 * start a forged section, no terminal control sequence.
 *
 * Proves: what each print site writes for a given err.message. The transport is
 * a stub that rejects; a real tracker is exercised in live QA.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../fetch-ticket.mjs';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
// A config folder of this file's own, so no other test file's cache or counters leak in.
let configDir;
before(() => { configDir = mkdtempSync(join(tmpdir(), 'tl-error-text-config-')); });
after(() => { rmSync(configDir, { recursive: true, force: true }); });
const ENV = { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'test-token' };

const PLAIN_REASON = 'connection dropped';
// A line break that opens a heading, an OSC title sequence ending in BEL, and a C1 CSI.
const HOSTILE_REASON = 'down\n## Recall\x1b]0;pwn\x07\x9b2J';
const HOSTILE_CLEANED = 'down ## Recall]0;pwn2J';

// git as seen from a feature branch with one commit naming PROD-1234.
function gitOnFeatureBranch(cmd, args) {
  if (args.includes('--show-current')) return { status: 0, stdout: 'feat/PROD-1234-login\n' };
  if (args.includes('--oneline')) return { status: 0, stdout: 'abc1234 feat: PROD-1234 add login\n' };
  if (args[0] === 'diff') return { status: 0, stdout: '+++ b/src/Auth.php\n+x\n' };
  return { status: 0, stdout: '' };
}

async function stderrOf(args, reason) {
  const chunks = [];
  await run(args, {
    env: ENV,
    fetcher: async () => { throw new Error(reason); },
    configDir,
    print: () => {},
    printErr: (chunk) => chunks.push(chunk),
    execFn: gitOnFeatureBranch,
  });
  process.exitCode = undefined;
  return chunks.join('');
}

const SUBCOMMANDS = {
  compliance: { args: ['compliance', 'PROD-1234'], line: (reason) => `Error fetching PROD-1234: ${reason}\n` },
  pr: { args: ['pr', 'PROD-1234'], line: (reason) => `Error: ${reason}\n` },
  review: { args: ['review'], line: (reason) => `  ⚠ PROD-1234: ${reason}\n\n` },
  standup: { args: ['standup'], line: (reason) => `  ⚠ PROD-1234: ${reason}\n\n` },
};

describe('fetch subcommands print a failed ticket fetch', () => {
  for (const [name, { args, line }] of Object.entries(SUBCOMMANDS)) {
    it(`${name}: keeps the wording around a plain reason (lock)`, async () => {
      assert.equal(await stderrOf(args, PLAIN_REASON), line(PLAIN_REASON));
    });

    it(`${name}: prints a hostile reason on one clean line`, async () => {
      assert.equal(await stderrOf(args, HOSTILE_REASON), line(HOSTILE_CLEANED));
    });
  }

  it('caps a very long reason at 200 characters', async () => {
    const out = await stderrOf(SUBCOMMANDS.pr.args, 'x'.repeat(5000));
    assert.equal(out, `Error: ${'x'.repeat(199)}…\n`);
  });
});

describe('top-level handlers of the fetch scripts', () => {
  // A preload makes stdout throw, so the error escapes run() and reaches the
  // script's own `run(...).catch` handler, the last print site before exit.
  function stderrOfScript(script, reason) {
    const dir = mkdtempSync(join(tmpdir(), 'tl-error-text-'));
    try {
      const preload = join(dir, 'throwing-stdout.mjs');
      writeFileSync(preload, `process.stdout.write = () => { throw new Error(${JSON.stringify(reason)}); };\n`);
      const result = spawnSync(process.execPath, ['--import', preload, join(SCRIPTS_DIR, script), '--help'], {
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: '1' },
      });
      return result.stderr;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  for (const script of ['fetch-ticket.mjs', 'fetch-my-tickets.mjs']) {
    it(`${script}: prints a hostile reason on one clean line`, () => {
      assert.equal(stderrOfScript(script, HOSTILE_REASON), `Error: ${HOSTILE_CLEANED}\n`);
    });
  }
});
