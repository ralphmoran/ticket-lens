import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { run } from '../fetch-ticket.mjs';
import { runConsensusCheck } from '../lib/consensus-checker.mjs';
import { writeNote } from '../lib/recall-vault.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, '..', '..', '..', '..', 'fixtures', 'jira-fixtures');
const cloudFixture = JSON.parse(readFileSync(join(fixturesDir, 'PROD-1234-cloud.json'), 'utf8'));

const validEnv = {
  JIRA_BASE_URL: 'https://test.atlassian.net',
  JIRA_PAT: 'test-token',
};

// Use a nonexistent configDir so profile-resolver falls back to env vars
const NO_CONFIG = '/tmp/ticketlens-no-config';

function captureOutput() {
  let stdout = '';
  let stderr = '';
  const origWrite = process.stdout.write;
  const origErr = process.stderr.write;
  // Force non-TTY regardless of how the test runner's own stdout happens to be
  // connected — commands that style output based on process.stdout.isTTY (pr,
  // compliance) would otherwise leak real ANSI codes into these captures when
  // `node --test` is run directly in an interactive terminal, silently masking
  // exactly the leak class this must never allow into a piped/redirected result.
  const origIsTTY = process.stdout.isTTY;
  process.stdout.isTTY = false;
  process.stdout.write = (s) => { stdout += s; };
  process.stderr.write = (s) => { stderr += s; };
  const restore = () => {
    process.stdout.write = origWrite;
    process.stderr.write = origErr;
    process.stdout.isTTY = origIsTTY;
    process.exitCode = undefined;
  };
  return { get stdout() { return stdout; }, get stderr() { return stderr; }, restore };
}

describe('fetch-ticket integration', () => {
  it('full pipeline with mocked fetch produces valid TicketBrief on stdout', async () => {
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--depth=0'], validEnv, mockFetch, NO_CONFIG);
      assert.ok(out.stdout.includes('# PROD-1234: Fix payment validation on checkout'));
      assert.ok(out.stdout.includes('## Description'));
      assert.ok(out.stdout.includes('## Comments'));
      assert.ok(out.stdout.includes('## Code References'));
      assert.ok(out.stdout.includes('`validateCart`'));
    } finally {
      out.restore();
    }
  });

  it('rejects invalid ticket key format with clear error', async () => {
    const out = captureOutput();
    try {
      await run(['not-a-ticket'], validEnv, undefined, NO_CONFIG);
      assert.ok(out.stderr.includes('not a valid ticket key'), `should reject invalid format, got: ${out.stderr}`);
      assert.ok(out.stderr.includes('PROJ-123'), 'should show expected format');
      assert.equal(process.exitCode, 1);
    } finally {
      out.restore();
    }
  });

  it('normalizes a lowercase ticket key and proceeds instead of rejecting it', async () => {
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await run(['prod-1234', '--depth=0'], validEnv, mockFetch, NO_CONFIG);
      assert.ok(!out.stderr.includes('not a valid ticket key'), `should not reject, got: ${out.stderr}`);
      assert.ok(out.stderr.includes('normalized "prod-1234" to "PROD-1234"'), `should notice the normalization, got: ${out.stderr}`);
      assert.ok(out.stdout.includes('# PROD-1234: Fix payment validation on checkout'));
      assert.equal(process.exitCode, undefined);
    } finally {
      out.restore();
    }
  });

  it('missing ticket ID outputs error to stderr and sets exit code 1', async () => {
    const out = captureOutput();
    try {
      await run([], validEnv, undefined, NO_CONFIG);
      assert.ok(out.stderr.includes('TICKET-KEY'), 'Should show help with usage info');
      assert.equal(process.exitCode, 1);
      assert.equal(out.stdout, '');
    } finally {
      out.restore();
    }
  });

  it('missing env vars outputs error to stderr and sets exit code 1', async () => {
    const out = captureOutput();
    try {
      await run(['PROD-1234'], {}, undefined, NO_CONFIG);
      assert.ok(out.stderr.includes('JIRA_BASE_URL'));
      assert.equal(process.exitCode, 1);
    } finally {
      out.restore();
    }
  });

  it('suggests ticketlens init when no profile and no env vars are configured', async () => {
    const out = captureOutput();
    try {
      await run(['PROD-1234'], {}, undefined, NO_CONFIG);
      assert.ok(
        out.stderr.includes('ticketlens init'),
        `Expected stderr to mention 'ticketlens init', got: ${out.stderr}`
      );
    } finally {
      out.restore();
    }
  });

  it('API failure outputs error to stderr and sets exit code 1', async () => {
    const mockFetch = async () => ({ ok: false, status: 500, statusText: 'Internal Server Error' });
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--no-cache'], validEnv, mockFetch, NO_CONFIG);
      assert.ok(out.stderr.includes('500'));
      assert.equal(process.exitCode, 1);
    } finally {
      out.restore();
    }
  });

  it('connection failure in non-TTY exits without retry prompt', async () => {
    // Simulates a network error — non-TTY should exit with code 1, no menu shown
    const mockFetch = async () => { throw new Error('connect ECONNREFUSED'); };
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--no-cache'], validEnv, mockFetch, NO_CONFIG);
      assert.equal(process.exitCode, 1);
      // No retry menu characters should appear — stderr is non-TTY
      assert.ok(!out.stderr.includes('Retry'), 'no retry menu in non-TTY');
    } finally {
      out.restore();
    }
  });

  it('uses first matching profile when multiple profiles share a prefix (non-TTY)', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-'));
    // Both profiles have 'PROD' prefix — non-TTY skips picker, first match wins
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: {
        alpha: { baseUrl: 'https://alpha.atlassian.net', auth: 'cloud', email: 'a@test.com', ticketPrefixes: ['PROD'] },
        beta:  { baseUrl: 'https://beta.atlassian.net',  auth: 'cloud', email: 'b@test.com', ticketPrefixes: ['PROD'] },
      },
      default: 'alpha',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      alpha: { apiToken: 'token-a' },
      beta:  { apiToken: 'token-b' },
    }));

    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push(url);
      return { ok: true, json: async () => cloudFixture };
    };
    const out = captureOutput();
    try {
      // non-TTY → promptMultipleMatches not triggered → resolveConnection picks alpha (first)
      await run(['PROD-1234', '--depth=0'], {}, mockFetch, configDir);
      assert.ok(calls[0].startsWith('https://alpha.atlassian.net'), 'should use first matching profile in non-TTY');
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('shows prefix mismatch warning when resolved profile lacks the ticket prefix', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: {
        profile1: { baseUrl: 'https://p1.atlassian.net', auth: 'cloud', email: 'a@test.com', ticketPrefixes: ['PROJ'] },
        profile2: { baseUrl: 'https://p2.atlassian.net', auth: 'cloud', email: 'b@test.com', ticketPrefixes: ['WORK'] },
      },
      default: 'profile1',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      profile1: { apiToken: 'token1' },
      profile2: { apiToken: 'token2' },
    }));

    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      // ACME is in neither profile's ticketPrefixes → mismatch prompt fires
      // non-TTY → returns null → fetch continues with profile1 (default)
      await run(['ACME-100', '--depth=0'], {}, mockFetch, configDir);
      assert.ok(out.stderr.includes('ACME'), 'mismatch warning should mention the unrecognised prefix');
      assert.ok(out.stderr.includes('profile1') || out.stderr.includes('profile2'),
        'mismatch warning should list available profiles');
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('skips prefix mismatch prompt when --profile flag is explicit', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: {
        profile1: { baseUrl: 'https://p1.atlassian.net', auth: 'cloud', email: 'a@test.com', ticketPrefixes: ['PROJ'] },
        profile2: { baseUrl: 'https://p2.atlassian.net', auth: 'cloud', email: 'b@test.com', ticketPrefixes: ['WORK'] },
      },
      default: 'profile1',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      profile1: { apiToken: 'token1' },
      profile2: { apiToken: 'token2' },
    }));

    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      // --profile= is explicit → skip mismatch check entirely
      await run(['ACME-100', '--depth=0', '--profile=profile1'], {}, mockFetch, configDir);
      assert.ok(!out.stderr.includes('not configured in any profile'),
        'no mismatch warning when --profile is explicit');
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('skips prefix mismatch prompt when only one profile is configured', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: {
        solo: { baseUrl: 'https://solo.atlassian.net', auth: 'cloud', email: 'a@test.com' },
      },
      default: 'solo',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      solo: { apiToken: 'token' },
    }));

    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await run(['ACME-100', '--depth=0'], {}, mockFetch, configDir);
      assert.ok(!out.stderr.includes('not configured in any profile'),
        'no mismatch warning when there is only one profile');
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('uses profile when config exists and prefix matches', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: {
        testprofile: { baseUrl: 'https://profiled.atlassian.net', auth: 'cloud', email: 'p@test.com', ticketPrefixes: ['WRK'] },
      },
      default: 'testprofile',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      testprofile: { apiToken: 'profile-token' },
    }));

    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, auth: opts.headers.Authorization });
      return { ok: true, json: async () => cloudFixture };
    };
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--depth=0'], {}, mockFetch, configDir);
      assert.ok(calls[0].url.startsWith('https://profiled.atlassian.net'));
      assert.ok(out.stderr.includes('testprofile'), 'Banner should include profile name');
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('injects the Recall capture strictness line when the resolved profile sets one', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: {
        testprofile: { baseUrl: 'https://profiled.atlassian.net', auth: 'cloud', email: 'p@test.com', ticketPrefixes: ['PROD'], recallStrictness: 'strict' },
      },
      default: 'testprofile',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      testprofile: { apiToken: 'profile-token' },
    }));

    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--depth=0'], {}, mockFetch, configDir);
      assert.ok(out.stdout.includes('**Recall capture:** strict'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('omits the Recall capture strictness line when the resolved profile never set one (regression)', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: {
        testprofile: { baseUrl: 'https://profiled.atlassian.net', auth: 'cloud', email: 'p@test.com', ticketPrefixes: ['PROD'] },
      },
      default: 'testprofile',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      testprofile: { apiToken: 'profile-token' },
    }));

    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--depth=0'], {}, mockFetch, configDir);
      assert.ok(!out.stdout.includes('**Recall capture:**'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('--depth=1 does not trigger upgrade prompt', async () => {
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--depth=1'], validEnv, mockFetch, NO_CONFIG);
      // Depth 1 is free — should not show upgrade prompt
      assert.ok(!out.stderr.includes('requires Pro'), 'depth=1 must not trigger upgrade prompt');
    } finally {
      out.restore();
    }
  });
});

describe('Recall injection', () => {
  function withRecallConfigDir() {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-recall-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: { work: { baseUrl: 'https://test.atlassian.net', auth: 'server', ticketPrefixes: ['PROD'] } },
      default: 'work',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      work: { pat: 'test-token' },
    }));
    return configDir;
  }

  function withProLicense(run) {
    const prev = process.env.TICKETLENS_SKIP_LICENSE;
    process.env.TICKETLENS_SKIP_LICENSE = 'true';
    return run().finally(() => {
      if (prev === undefined) delete process.env.TICKETLENS_SKIP_LICENSE;
      else process.env.TICKETLENS_SKIP_LICENSE = prev;
    });
  }

  it('a Pro user with a matching saved note sees it injected into the brief', async () => {
    const configDir = withRecallConfigDir();
    writeNote(
      { title: 'Payment validation gotcha', ticketKeys: ['PROD-1234'], tags: [], author: 'ralph', body: 'Empty carts need a special case.' },
      { configDir },
    );
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await withProLicense(() => run(['PROD-1234', '--depth=0', '--no-cache'], {}, mockFetch, configDir));
      assert.ok(out.stdout.includes('Recall'), `expected a Recall section, got: ${out.stdout.slice(0, 400)}`);
      assert.ok(out.stdout.includes('Payment validation gotcha'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('the same note also appears in styled (--styled) output', async () => {
    const configDir = withRecallConfigDir();
    writeNote(
      { title: 'Payment validation gotcha', ticketKeys: ['PROD-1234'], tags: [], author: 'ralph', body: 'Empty carts need a special case.' },
      { configDir },
    );
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await withProLicense(() => run(['PROD-1234', '--depth=0', '--no-cache', '--styled'], {}, mockFetch, configDir));
      assert.ok(out.stdout.includes('Recall'));
      assert.ok(out.stdout.includes('Payment validation gotcha'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('a non-Pro user never sees a saved note, even with an exact ticket match', async () => {
    const configDir = withRecallConfigDir();
    writeNote(
      { title: 'Payment validation gotcha', ticketKeys: ['PROD-1234'], tags: [], author: 'ralph', body: 'Empty carts need a special case.' },
      { configDir },
    );
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--depth=0', '--no-cache'], {}, mockFetch, configDir);
      assert.ok(!out.stdout.includes('Payment validation gotcha'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('a Recall-injected brief increments the briefs_with_recall_injection counter', async () => {
    const configDir = withRecallConfigDir();
    writeNote(
      { title: 'Payment validation gotcha', ticketKeys: ['PROD-1234'], tags: [], author: 'ralph', body: 'Empty carts need a special case.' },
      { configDir },
    );
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await withProLicense(() => run(['PROD-1234', '--depth=0', '--no-cache'], {}, mockFetch, configDir));
      const activity = JSON.parse(readFileSync(join(configDir, 'activity.json'), 'utf8'));
      assert.equal(activity.briefs_with_recall_injection, 1);
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('a ticket with no matching notes never renders a Recall section, even for a Pro user', async () => {
    const configDir = withRecallConfigDir();
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await withProLicense(() => run(['PROD-1234', '--depth=0', '--no-cache'], {}, mockFetch, configDir));
      assert.ok(!out.stdout.includes('## Recall'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('more than 3 matching notes: only 3 are injected in full, plus a pointer to `ticketlens recall` for the rest', async () => {
    const configDir = withRecallConfigDir();
    for (let i = 1; i <= 5; i++) {
      writeNote(
        { title: `Gotcha ${i}`, ticketKeys: ['PROD-1234'], tags: [], author: 'ralph', body: `Body ${i}.` },
        { configDir },
      );
    }
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await withProLicense(() => run(['PROD-1234', '--depth=0', '--no-cache'], {}, mockFetch, configDir));
      const gotchaCount = (out.stdout.match(/Gotcha \d/g) ?? []).length;
      assert.equal(gotchaCount, 3, `expected exactly 3 notes injected in full, got: ${out.stdout}`);
      assert.match(out.stdout, /2 more Recall notes linked to PROD-1234/);
      assert.match(out.stdout, /ticketlens recall PROD-1234/);
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('with a cliToken, pulls team notes using a short timeout (brief-fetch is a passive path, never the full 15s)', async () => {
    const configDir = withRecallConfigDir();
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    let capturedTimeout;
    const out = captureOutput();
    try {
      await withProLicense(() => run(
        ['PROD-1234', '--depth=0', '--no-cache'],
        {
          fetcher: mockFetch,
          configDir,
          readCliToken: () => 'tl_key',
          pullNotes: (opts) => { capturedTimeout = opts.timeoutMs; return Promise.resolve({ ok: true, count: 0 }); },
        },
      ));
      assert.ok(typeof capturedTimeout === 'number', 'a timeoutMs must be explicitly passed');
      assert.ok(capturedTimeout < 15_000, `brief-fetch must use a short timeout, got ${capturedTimeout}ms`);
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('without a cliToken, never attempts a pull', async () => {
    const configDir = withRecallConfigDir();
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    let pullCalls = 0;
    const out = captureOutput();
    try {
      await withProLicense(() => run(
        ['PROD-1234', '--depth=0', '--no-cache'],
        { fetcher: mockFetch, configDir, readCliToken: () => null, pullNotes: () => { pullCalls++; return Promise.resolve({ ok: true, count: 0 }); } },
      ));
      assert.equal(pullCalls, 0);
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('a pull failure never blocks the brief from rendering already-local notes', async () => {
    const configDir = withRecallConfigDir();
    writeNote(
      { title: 'Local-only gotcha', ticketKeys: ['PROD-1234'], tags: [], author: 'ralph', body: 'Already on disk.' },
      { configDir },
    );
    const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });
    const out = captureOutput();
    try {
      await withProLicense(() => run(
        ['PROD-1234', '--depth=0', '--no-cache'],
        { fetcher: mockFetch, configDir, readCliToken: () => 'tl_key', pullNotes: () => Promise.reject(new Error('network down')) },
      ));
      assert.ok(out.stdout.includes('Local-only gotcha'), 'local notes must still render even if the pull rejects');
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});

describe('Gap-diff injection', () => {
  function withRecallConfigDir() {
    const configDir = mkdtempSync(join(tmpdir(), 'ticketlens-gapdiff-'));
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
      profiles: { work: { baseUrl: 'https://test.atlassian.net', auth: 'server', ticketPrefixes: ['PROD'] } },
      default: 'work',
    }));
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
      work: { pat: 'test-token' },
    }));
    return configDir;
  }

  function withProLicense(run) {
    const prev = process.env.TICKETLENS_SKIP_LICENSE;
    process.env.TICKETLENS_SKIP_LICENSE = 'true';
    return run().finally(() => {
      if (prev === undefined) delete process.env.TICKETLENS_SKIP_LICENSE;
      else process.env.TICKETLENS_SKIP_LICENSE = prev;
    });
  }

  const stubGaps = [{ requirement: 'must support exponential backoff', sourceType: 'ticket', sourceKey: 'PROD-9', sourceSummary: 'Related work' }];
  const mockFetch = async () => ({ ok: true, json: async () => cloudFixture });

  it('a Pro user sees gaps injected into the brief when computeGaps returns entries', async () => {
    const configDir = withRecallConfigDir();
    const out = captureOutput();
    try {
      await withProLicense(() => run(
        ['PROD-1234', '--depth=0', '--no-cache'],
        { env: {}, fetcher: mockFetch, configDir, gapDiff: { computeGaps: () => stubGaps } },
      ));
      assert.ok(out.stdout.includes('## Gaps'), `expected a Gaps section, got: ${out.stdout.slice(0, 400)}`);
      assert.ok(out.stdout.includes('must support exponential backoff'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('the same gaps also appear in styled (--styled) output', async () => {
    const configDir = withRecallConfigDir();
    const out = captureOutput();
    try {
      await withProLicense(() => run(
        ['PROD-1234', '--depth=0', '--no-cache', '--styled'],
        { env: {}, fetcher: mockFetch, configDir, gapDiff: { computeGaps: () => stubGaps } },
      ));
      assert.ok(out.stdout.includes('Gaps'));
      assert.ok(out.stdout.includes('must support exponential backoff'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('a non-Pro user never sees a Gaps section, and computeGaps is never even called', async () => {
    const configDir = withRecallConfigDir();
    const out = captureOutput();
    try {
      await run(
        ['PROD-1234', '--depth=0', '--no-cache'],
        { env: {}, fetcher: mockFetch, configDir, gapDiff: { computeGaps: () => { throw new Error('must not be called for a non-Pro user'); } } },
      );
      assert.ok(!out.stdout.includes('## Gaps'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('an empty gaps array renders no Gaps section, even for a Pro user', async () => {
    const configDir = withRecallConfigDir();
    const out = captureOutput();
    try {
      await withProLicense(() => run(
        ['PROD-1234', '--depth=0', '--no-cache'],
        { env: {}, fetcher: mockFetch, configDir, gapDiff: { computeGaps: () => [] } },
      ));
      assert.ok(!out.stdout.includes('## Gaps'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('a throwing computeGaps does not abort the brief — output still renders without a Gaps section', async () => {
    const configDir = withRecallConfigDir();
    const out = captureOutput();
    try {
      await withProLicense(() => run(
        ['PROD-1234', '--depth=0', '--no-cache'],
        { env: {}, fetcher: mockFetch, configDir, gapDiff: { computeGaps: () => { throw new Error('boom'); } } },
      ));
      assert.ok(out.stdout.includes('# PROD-1234'), `brief must still render, got: ${out.stdout.slice(0, 300)}`);
      assert.ok(!out.stdout.includes('## Gaps'));
    } finally {
      out.restore();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});

const mockEnv = {
  JIRA_BASE_URL: 'https://test.atlassian.net',
  JIRA_PAT: 'test-token',
};
const mockFetcher = async () => ({ ok: true, json: async () => cloudFixture });

describe('--check flag', () => {
  it('appends diff output to brief when git VCS detected', async () => {
    const output = [];
    await run(['PROJ-1', '--check'], {
      env: mockEnv,
      fetcher: mockFetcher,
      detectVcs: () => 'git',
      getDiff: () => 'diff --git a/foo.php b/foo.php\n+added line\n',
      print: (chunk) => output.push(chunk),
    });
    const combined = output.join('');
    assert.ok(combined.includes('--- DIFF ---'), 'DIFF section missing');
    assert.ok(combined.includes('+added line'), 'diff content missing');
  });

  it('appends diff output when svn VCS detected', async () => {
    const output = [];
    await run(['PROJ-1', '--check'], {
      env: mockEnv,
      fetcher: mockFetcher,
      detectVcs: () => 'svn',
      getDiff: () => 'Index: foo.php\n+added line\n',
      print: (chunk) => output.push(chunk),
    });
    assert.ok(output.join('').includes('+added line'));
  });

  it('prints no-VCS notice when vcs is none', async () => {
    const output = [];
    await run(['PROJ-1', '--check'], {
      env: mockEnv,
      fetcher: mockFetcher,
      detectVcs: () => 'none',
      getDiff: () => null,
      print: (chunk) => output.push(chunk),
    });
    assert.ok(output.join('').includes('No VCS detected'), 'no-VCS notice missing');
  });

  it('does not interpolate diff into any shell command', async () => {
    const maliciousDiff = 'diff\n; rm -rf /\n';
    const output = [];
    await run(['PROJ-1', '--check'], {
      env: mockEnv,
      fetcher: mockFetcher,
      detectVcs: () => 'git',
      getDiff: () => maliciousDiff,
      print: (chunk) => output.push(chunk),
    });
    assert.ok(output.join('').includes('; rm -rf /'));
  });
});

describe('--summarize flag', () => {
  it('appends AI Summary block when --summarize provided with byok credentials', async () => {
    const output = [];
    await run(['PROJ-1', '--summarize'], {
      env: mockEnv,
      fetcher: mockFetcher,
      credentials: { anthropicApiKey: 'sk-ant-test' },
      summarizer: async () => 'This ticket fixes cart validation. Key AC: return 400.',
      isLicensed: () => true,
      print: (chunk) => output.push(chunk),
    });
    const combined = output.join('');
    assert.ok(combined.includes('AI Summary'), 'AI Summary block missing');
    assert.ok(combined.includes('return 400'), 'summary content missing');
  });

  it('shows Pro upgrade prompt when not licensed', async () => {
    const prompts = [];
    await run(['PROJ-1', '--summarize'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => false,
      showUpgradePrompt: (tier, flag) => prompts.push({ tier, flag }),
    });
    process.exitCode = undefined;
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].tier, 'pro');
  });

  // RED: unlicensed --summarize must exit before any Jira API call is made
  // --no-cache forces the non-cache path so the Jira fetch runs before the license gate (F2 bug)
  it('RED: unlicensed --summarize exits before fetcher is called', async () => {
    let fetcherCalled = false;
    const trackingFetcher = async (...a) => { fetcherCalled = true; return mockFetcher(...a); };
    await run(['PROJ-1', '--summarize', '--no-cache'], {
      env: mockEnv,
      fetcher: trackingFetcher,
      isLicensed: () => false,
      showUpgradePrompt: () => {},
    });
    process.exitCode = undefined;
    assert.equal(fetcherCalled, false, 'fetcher must NOT be called for unlicensed --summarize');
  });

  it('uses cloud path when --summarize --cloud both present', async () => {
    const calls = [];
    await run(['PROJ-1', '--summarize', '--cloud'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async ({ mode }) => { calls.push(mode); return 'cloud summary'; },
      print: () => {},
    });
    assert.ok(calls.includes('cloud'));
  });

  it('shows styled error box when no API key configured for byok', async () => {
    const errors = [];
    await run(['PROJ-1', '--summarize'], {
      env: mockEnv,
      fetcher: mockFetcher,
      credentials: {},
      isLicensed: () => true,
      onError: (msg) => errors.push(msg),
      summarizer: async () => { throw new Error('No API key found. Add ANTHROPIC_API_KEY'); },
    });
    assert.ok(errors.some(e => e.includes('No API key')));
  });

  it('passes --provider= flag value to summarizer', async () => {
    const calls = [];
    await run(['PROJ-1', '--summarize', '--provider=groq'], {
      env: mockEnv,
      fetcher: mockFetcher,
      credentials: { groqApiKey: 'gsk_test' },
      isLicensed: () => true,
      summarizer: async ({ provider }) => { calls.push(provider); return 'groq summary'; },
      print: () => {},
    });
    assert.equal(calls[0], 'groq');
  });

  it('uses aiProvider from credentials when no --provider= flag', async () => {
    const calls = [];
    await run(['PROJ-1', '--summarize'], {
      env: mockEnv,
      fetcher: mockFetcher,
      credentials: { anthropicApiKey: 'sk-ant', aiProvider: 'anthropic' },
      isLicensed: () => true,
      summarizer: async ({ provider }) => { calls.push(provider); return 'anthropic summary'; },
      print: () => {},
    });
    assert.equal(calls[0], 'anthropic');
  });

  it('--provider= flag overrides aiProvider in credentials', async () => {
    const calls = [];
    await run(['PROJ-1', '--summarize', '--provider=groq'], {
      env: mockEnv,
      fetcher: mockFetcher,
      credentials: { anthropicApiKey: 'sk-ant', groqApiKey: 'gsk_test', aiProvider: 'anthropic' },
      isLicensed: () => true,
      summarizer: async ({ provider }) => { calls.push(provider); return 'groq summary'; },
      print: () => {},
    });
    assert.equal(calls[0], 'groq');
  });

  it('passes the fetched ticket key to the summarizer (backlog #48)', async () => {
    const calls = [];
    await run(['PROD-1234', '--summarize'], {
      env: mockEnv,
      fetcher: mockFetcher,
      credentials: { anthropicApiKey: 'sk-ant-test' },
      isLicensed: () => true,
      summarizer: async ({ ticketKey }) => { calls.push(ticketKey); return 'summary'; },
      print: () => {},
    });
    assert.equal(calls[0], 'PROD-1234');
  });
});

describe('compliance subcommand', () => {
  const mockFetcher = async () => ({ ok: true, json: async () => cloudFixture });

  it('errors when no ticket key provided', async () => {
    const out = captureOutput();
    try {
      await run(['compliance'], validEnv, mockFetcher, NO_CONFIG);
      assert.equal(process.exitCode, 1);
      assert.ok(out.stderr.includes('requires a ticket key'));
    } finally {
      out.restore();
    }
  });

  it('errors on invalid ticket key format', async () => {
    const out = captureOutput();
    try {
      await run(['compliance', 'not-a-key'], validEnv, mockFetcher, NO_CONFIG);
      assert.equal(process.exitCode, 1);
      assert.ok(out.stderr.includes('not a valid ticket key'));
    } finally {
      out.restore();
    }
  });

  it('exits 1 with credential error when no Jira env vars set', async () => {
    const out = captureOutput();
    try {
      await run(['compliance', 'PROD-1234'], {}, mockFetcher, NO_CONFIG);
      assert.equal(process.exitCode, 1);
      assert.ok(out.stderr.includes('No Jira credentials'));
    } finally {
      out.restore();
    }
  });

  it('prints compliance report to stdout', async () => {
    const output = [];
    await run(['compliance', 'PROD-1234'], {
      env: validEnv,
      fetcher: mockFetcher,
      configDir: NO_CONFIG,
      print: (chunk) => output.push(chunk),
      runComplianceCheck: async () => ({ report: '  Compliance Check — PROD-1234\n  Coverage: 90%', coveragePercent: 90 }),
    });
    process.exitCode = undefined;
    const combined = output.join('');
    assert.ok(combined.includes('Compliance Check'));
    assert.ok(combined.includes('Coverage: 90%'));
  });

  it('exits 0 when coverage meets default threshold (80%)', async () => {
    await run(['compliance', 'PROD-1234'], {
      env: validEnv,
      fetcher: mockFetcher,
      configDir: NO_CONFIG,
      print: () => {},
      runComplianceCheck: async () => ({ report: '  Coverage: 80%', coveragePercent: 80 }),
    });
    assert.notEqual(process.exitCode, 1);
    process.exitCode = undefined;
  });

  it('exits 1 when coverage is below default threshold (80%)', async () => {
    await run(['compliance', 'PROD-1234'], {
      env: validEnv,
      fetcher: mockFetcher,
      configDir: NO_CONFIG,
      print: () => {},
      runComplianceCheck: async () => ({ report: '  Coverage: 50%', coveragePercent: 50 }),
    });
    assert.equal(process.exitCode, 1);
    process.exitCode = undefined;
  });

  it('exits 1 when runComplianceCheck returns null (license/usage gate)', async () => {
    await run(['compliance', 'PROD-1234'], {
      env: validEnv,
      fetcher: mockFetcher,
      configDir: NO_CONFIG,
      print: () => {},
      runComplianceCheck: async () => null,
    });
    assert.equal(process.exitCode, 1);
    process.exitCode = undefined;
  });

  it('exits 0 when no acceptance criteria found in ticket', async () => {
    await run(['compliance', 'PROD-1234'], {
      env: validEnv,
      fetcher: mockFetcher,
      configDir: NO_CONFIG,
      print: () => {},
      runComplianceCheck: async () => ({
        report: '  No acceptance criteria found in ticket description.',
        coveragePercent: 0,
        noCriteria: true,
      }),
    });
    assert.notEqual(process.exitCode, 1);
    process.exitCode = undefined;
  });

  it('reads threshold from .ticketlens-hooks.json and passes with custom threshold', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'tl-compliance-'));
    writeFileSync(join(tmpDir, '.ticketlens-hooks.json'), JSON.stringify({ complianceThreshold: 60 }) + '\n');
    try {
      await run(['compliance', 'PROD-1234'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        cwdForHooks: tmpDir,
        print: () => {},
        // 65% is above 60% but below default 80% — should pass with custom threshold
        runComplianceCheck: async () => ({ report: '  Coverage: 65%', coveragePercent: 65 }),
      });
      assert.notEqual(process.exitCode, 1);
    } finally {
      process.exitCode = undefined;
      rmSync(tmpDir, { recursive: true });
    }
  });

  it('exits 1 when coverage below custom threshold from .ticketlens-hooks.json', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'tl-compliance-'));
    writeFileSync(join(tmpDir, '.ticketlens-hooks.json'), JSON.stringify({ complianceThreshold: 90 }) + '\n');
    try {
      await run(['compliance', 'PROD-1234'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        cwdForHooks: tmpDir,
        print: () => {},
        runComplianceCheck: async () => ({ report: '  Coverage: 80%', coveragePercent: 80 }),
      });
      assert.equal(process.exitCode, 1);
    } finally {
      process.exitCode = undefined;
      rmSync(tmpDir, { recursive: true });
    }
  });

  it('routes no-ticket-key error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['compliance'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        printErr: (chunk) => errChunks.push(chunk),
      });
      assert.ok(errChunks.join('').includes('requires a ticket key'));
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
    } finally {
      out.restore();
      process.exitCode = undefined;
    }
  });

  it('routes invalid-key error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['compliance', 'not-a-key'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        printErr: (chunk) => errChunks.push(chunk),
      });
      assert.ok(errChunks.join('').includes('not a valid ticket key'));
      assert.equal(out.stderr, '');
    } finally {
      out.restore();
      process.exitCode = undefined;
    }
  });

  it('routes no-credentials error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['compliance', 'PROD-1234'], {
        env: {},
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        printErr: (chunk) => errChunks.push(chunk),
      });
      assert.ok(errChunks.join('').includes('No Jira credentials'));
      assert.equal(out.stderr, '');
    } finally {
      out.restore();
      process.exitCode = undefined;
    }
  });

  it('passes an isTTY-aware stream to runComplianceCheck so its Pro-gate upgrade prompt honors injected printErr, not real stderr', async () => {
    let receivedStream;
    const errChunks = [];
    await run(['compliance', 'PROD-1234'], {
      env: validEnv,
      fetcher: mockFetcher,
      configDir: NO_CONFIG,
      print: () => {},
      printErr: (chunk) => errChunks.push(chunk),
      isTTY: true,
      runComplianceCheck: async ({ stream }) => {
        receivedStream = stream;
        stream.write('upgrade prompt text\n');
        return null;
      },
    });
    process.exitCode = undefined;
    assert.equal(typeof receivedStream.write, 'function');
    assert.equal(receivedStream.isTTY, true, 'stream must carry isTTY — showUpgradePrompt reads it to decide styling');
    assert.ok(errChunks.join('').includes('upgrade prompt text'), 'stream.write must route through the injected printErr');
  });

  // Regression lock — the bare `compliance` path (no --consensus) must never touch
  // runConsensusCheck. All prior tests in this describe block exercise that path
  // already; this test makes the invariant explicit and would fail loudly if a
  // future change accidentally always routed through consensus.
  it('never calls runConsensusCheck when --consensus is not passed', async () => {
    const runConsensusCheck = () => { throw new Error('must not be called without --consensus'); };
    await run(['compliance', 'PROD-1234'], {
      env: validEnv,
      fetcher: mockFetcher,
      configDir: NO_CONFIG,
      print: () => {},
      runComplianceCheck: async () => ({ report: '  Coverage: 90%', coveragePercent: 90 }),
      runConsensusCheck,
    });
    process.exitCode = undefined;
  });

  describe('--consensus flag', () => {
    it('routes to runConsensusCheck instead of runComplianceCheck', async () => {
      const runComplianceCheck = () => { throw new Error('must not be called with --consensus'); };
      const output = [];
      await run(['compliance', 'PROD-1234', '--consensus'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: (chunk) => output.push(chunk),
        runComplianceCheck,
        runConsensusCheck: async () => ({ report: '  Consensus Compliance Check — PROD-1234\n  Coverage: 90%', coveragePercent: 90 }),
      });
      process.exitCode = undefined;
      assert.ok(output.join('').includes('Consensus Compliance Check'));
    });

    it('passes forceYes: true when --yes is present', async () => {
      let receivedForceYes;
      await run(['compliance', 'PROD-1234', '--consensus', '--yes'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: () => {},
        runConsensusCheck: async ({ forceYes }) => {
          receivedForceYes = forceYes;
          return { report: '  Coverage: 90%', coveragePercent: 90 };
        },
      });
      process.exitCode = undefined;
      assert.equal(receivedForceYes, true);
    });

    it('passes forceYes: true when -y is present', async () => {
      let receivedForceYes;
      await run(['compliance', 'PROD-1234', '--consensus', '-y'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: () => {},
        runConsensusCheck: async ({ forceYes }) => {
          receivedForceYes = forceYes;
          return { report: '  Coverage: 90%', coveragePercent: 90 };
        },
      });
      process.exitCode = undefined;
      assert.equal(receivedForceYes, true);
    });

    it('defaults forceYes to false when -y/--yes is absent', async () => {
      let receivedForceYes;
      await run(['compliance', 'PROD-1234', '--consensus'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: () => {},
        runConsensusCheck: async ({ forceYes }) => {
          receivedForceYes = forceYes;
          return { report: '  Coverage: 90%', coveragePercent: 90 };
        },
      });
      process.exitCode = undefined;
      assert.equal(receivedForceYes, false);
    });

    it('exits 1 when coverage is below threshold, same as the non-consensus path', async () => {
      await run(['compliance', 'PROD-1234', '--consensus', '-y'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: () => {},
        runConsensusCheck: async () => ({ report: '  Coverage: 50%', coveragePercent: 50 }),
      });
      assert.equal(process.exitCode, 1);
      process.exitCode = undefined;
    });

    it('exits 1 when runConsensusCheck returns null (license gate or declined confirmation)', async () => {
      await run(['compliance', 'PROD-1234', '--consensus'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: () => {},
        runConsensusCheck: async () => null,
      });
      assert.equal(process.exitCode, 1);
      process.exitCode = undefined;
    });

    // Row 102: a coverage figure that is not a finite number must fail the gate.
    const runWithCoverage = async (coveragePercent, extra = {}) => {
      const out = [];
      const errChunks = [];
      await run(['compliance', 'PROD-1234', '--consensus', '-y'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: (chunk) => out.push(chunk),
        printErr: (chunk) => errChunks.push(chunk),
        runConsensusCheck: async () => ({ report: '  Coverage report', coveragePercent, ...extra }),
      });
      const exitCode = process.exitCode;
      process.exitCode = undefined;
      return { exitCode, stdout: out.join(''), stderr: errChunks.join('') };
    };

    it('exits 1 with a message when coverage is NaN', async () => {
      const { exitCode, stdout, stderr } = await runWithCoverage(NaN);
      assert.equal(exitCode, 1);
      assert.match(stderr, /coverage/i);
      assert.doesNotMatch(stdout, /Coverage report/, 'an unscored report must not reach stdout');
    });

    it('exits 1 when the runner returns no coveragePercent', async () => {
      const { exitCode } = await runWithCoverage(undefined);
      assert.equal(exitCode, 1);
    });

    it('exits 1 when the non-consensus runner also returns a non-finite coverage', async () => {
      const errChunks = [];
      await run(['compliance', 'PROD-1234'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: () => {},
        printErr: (chunk) => errChunks.push(chunk),
        runComplianceCheck: async () => ({ report: '  Coverage report', coveragePercent: NaN }),
      });
      const exitCode = process.exitCode;
      process.exitCode = undefined;
      assert.equal(exitCode, 1);
      assert.match(errChunks.join(''), /coverage/i);
    });

    it('still exits 0 for no acceptance criteria, whatever the coverage value', async () => {
      for (const coveragePercent of [0, NaN, undefined]) {
        const { exitCode, stdout } = await runWithCoverage(coveragePercent, { noCriteria: true });
        assert.equal(exitCode, undefined, String(coveragePercent));
        assert.match(stdout, /Coverage report/);
      }
    });

    it('exits 1 end to end when the real checker gets an empty results reply', async () => {
      const server = async (url) => {
        const body = String(url).includes('/v1/ai-provider-roles')
          ? { roles: [{ kind: 'consensus', providers: [{ id: 1 }, { id: 2 }] }] }
          : { results: [], perAgent: [], disagreedCount: 0, warnings: [] };
        return { ok: true, status: 200, json: async () => body };
      };
      const out = [];
      const errChunks = [];
      await run(['compliance', 'PROD-1234', '--consensus', '-y'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: (chunk) => out.push(chunk),
        printErr: (chunk) => errChunks.push(chunk),
        runConsensusCheck: (o) => runConsensusCheck({
          ...o,
          fetcher: server,
          cliToken: 'tl_test_token',
          isLicensedFn: () => true,
          extractRequirementsFn: () => ['Must validate email', 'Must handle empty fields'],
          findLinkedCommitsFn: () => ({ commits: [], branches: [], diff: '+validate(email)' }),
        }),
      });
      const exitCode = process.exitCode;
      process.exitCode = undefined;
      assert.equal(exitCode, 1);
      assert.doesNotMatch(out.join(''), /NaN/);
      assert.match(errChunks.join(''), /unusable reply/);
    });
  });
});

describe('pr subcommand', () => {
  const mockFetcher = async () => ({ ok: true, json: async () => cloudFixture });

  it('errors when no ticket key provided', async () => {
    const out = captureOutput();
    try {
      await run(['pr'], validEnv, mockFetcher, NO_CONFIG);
      assert.ok(out.stderr.includes('"pr" requires a ticket key'));
      assert.equal(process.exitCode, 1);
    } finally { out.restore(); }
  });

  it('errors on invalid ticket key format', async () => {
    const out = captureOutput();
    try {
      await run(['pr', 'not-a-key'], validEnv, mockFetcher, NO_CONFIG);
      assert.ok(out.stderr.includes('not a valid ticket key'));
      assert.equal(process.exitCode, 1);
    } finally { out.restore(); }
  });

  it('exits 1 with credential error when no Jira env vars set', async () => {
    const out = captureOutput();
    try {
      await run(['pr', 'PROD-1234'], {}, mockFetcher, NO_CONFIG);
      assert.ok(out.stderr.includes('No Jira credentials found'));
      assert.equal(process.exitCode, 1);
    } finally { out.restore(); }
  });

  it('prints markdown PR description to stdout using resolved env', async () => {
    const out = captureOutput();
    try {
      await run(['pr', 'PROD-1234'], validEnv, mockFetcher, NO_CONFIG);
      assert.ok(out.stdout.includes('PROD-1234'), 'output should include ticket key');
      assert.ok(out.stdout.includes('### What changed'), 'output should include What changed section');
      assert.equal(process.exitCode, undefined);
    } finally { out.restore(); }
  });

  it('never emits ANSI escape codes through the real dispatch path — critical since this is piped into a real PR description', async () => {
    const out = captureOutput();
    try {
      await run(['pr', 'PROD-1234'], validEnv, mockFetcher, NO_CONFIG);
      assert.doesNotMatch(out.stdout, /\x1b\[/, 'the real fetch-ticket.mjs dispatch must never leak ANSI codes into piped/redirected output');
    } finally { out.restore(); }
  });

  it('uses alphanumeric project keys (CNV1-2 style)', async () => {
    const out = captureOutput();
    try {
      const fixture = { ...cloudFixture, key: 'CNV1-2' };
      const fetcher = async () => ({ ok: true, json: async () => fixture });
      await run(['pr', 'CNV1-2'], validEnv, fetcher, NO_CONFIG);
      assert.ok(out.stdout.includes('CNV1-2'), 'output should include alphanumeric ticket key');
    } finally { out.restore(); }
  });

  it('routes no-ticket-key error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['pr'], { env: validEnv, fetcher: mockFetcher, configDir: NO_CONFIG, printErr: (chunk) => errChunks.push(chunk) });
      assert.ok(errChunks.join('').includes('"pr" requires a ticket key'));
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
    } finally { out.restore(); }
  });

  it('routes invalid-key error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['pr', 'not-a-key'], { env: validEnv, fetcher: mockFetcher, configDir: NO_CONFIG, printErr: (chunk) => errChunks.push(chunk) });
      assert.ok(errChunks.join('').includes('not a valid ticket key'));
      assert.equal(out.stderr, '');
    } finally { out.restore(); }
  });

  it('routes no-credentials error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['pr', 'PROD-1234'], { env: {}, fetcher: mockFetcher, configDir: NO_CONFIG, printErr: (chunk) => errChunks.push(chunk) });
      assert.ok(errChunks.join('').includes('No Jira credentials found'));
      assert.equal(out.stderr, '');
    } finally { out.restore(); }
  });

  it('passes an isTTY-aware stream to the internal runComplianceCheck so its Pro-gate upgrade prompt honors injected printErr, not real stderr', async () => {
    const out = captureOutput();
    let receivedStream;
    const errChunks = [];
    try {
      await run(['pr', 'PROD-1234'], {
        env: validEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        isTTY: true,
        print: () => {},
        printErr: (chunk) => errChunks.push(chunk),
        runComplianceCheck: async ({ stream }) => {
          receivedStream = stream;
          stream.write('upgrade prompt text\n');
          return null;
        },
      });
      assert.equal(typeof receivedStream.write, 'function');
      assert.equal(receivedStream.isTTY, true, 'stream must carry isTTY — showUpgradePrompt reads it to decide styling');
      assert.ok(errChunks.join('').includes('upgrade prompt text'), 'stream.write must route through the injected printErr');
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
    } finally { out.restore(); }
  });

  describe('--open (backlog #27)', () => {
    it('unlicensed: routes the upgrade prompt to injected printErr, never prints the markdown', async () => {
      const printed = [];
      const errChunks = [];
      await run(['pr', 'PROD-1234', '--open'], {
        env: validEnv, fetcher: mockFetcher, configDir: NO_CONFIG,
        print: (s) => printed.push(s), printErr: (s) => errChunks.push(s),
      });
      assert.equal(printed.length, 0, 'must not print/open when the license gate blocks the call');
      assert.ok(errChunks.join('').length > 0);
      assert.equal(process.exitCode, 1);
    });

    it('licensed: calls openPr with the assembled markdown and prints the returned URL', async () => {
      const { writeLicense } = await import('../lib/license.mjs');
      const tmpDir = mkdtempSync(join(tmpdir(), 'tl-pr-open-'));
      writeLicense({ key: 'AAAA-BBBB-CCCC-DDDD', tier: 'pro', email: 'dev@example.com', validatedAt: new Date().toISOString(), provider: 'lemonsqueezy' }, tmpDir);
      const printed = [];
      let seenMarkdown;
      try {
        await run(['pr', 'PROD-1234', '--open'], {
          env: validEnv, fetcher: mockFetcher, configDir: tmpDir,
          print: (s) => printed.push(s), printErr: () => {},
          openPr: async (ticketKey, markdown) => { seenMarkdown = markdown; return { ok: true, url: 'https://github.com/acme/widgets/compare/main...feature-x?expand=1' }; },
        });
        assert.ok(seenMarkdown.includes('### What changed'), 'openPr must receive the same markdown the plain pr path assembles');
        assert.ok(printed.join('').includes('https://github.com/acme/widgets/compare/main...feature-x?expand=1'));
      } finally { rmSync(tmpDir, { recursive: true, force: true }); }
    });

    it('licensed but openPr refuses (e.g. not-github): prints the refusal reason, exits 1, never prints a URL', async () => {
      const { writeLicense } = await import('../lib/license.mjs');
      const tmpDir = mkdtempSync(join(tmpdir(), 'tl-pr-open-'));
      writeLicense({ key: 'AAAA-BBBB-CCCC-DDDD', tier: 'pro', email: 'dev@example.com', validatedAt: new Date().toISOString(), provider: 'lemonsqueezy' }, tmpDir);
      const printed = [];
      const errChunks = [];
      try {
        await run(['pr', 'PROD-1234', '--open'], {
          env: validEnv, fetcher: mockFetcher, configDir: tmpDir,
          print: (s) => printed.push(s), printErr: (s) => errChunks.push(s),
          openPr: async () => ({ ok: false, reason: 'not-github', message: 'No GitHub remote detected on origin — `pr --open` supports GitHub only.' }),
        });
        assert.equal(printed.length, 0);
        assert.ok(errChunks.join('').includes('GitHub only'));
        assert.equal(process.exitCode, 1);
      } finally { rmSync(tmpDir, { recursive: true, force: true }); }
    });

    it('without --open, plain pr output is unchanged (no regression)', async () => {
      const out = captureOutput();
      try {
        await run(['pr', 'PROD-1234'], validEnv, mockFetcher, NO_CONFIG);
        assert.ok(out.stdout.includes('### What changed'));
        assert.ok(!out.stdout.includes('github.com/'), 'plain pr must never build/print a compare URL');
      } finally { out.restore(); }
    });
  });
});

describe('ledger subcommand', () => {
  const mockFetcher = async () => ({ ok: true, json: async () => cloudFixture });

  it('unlicensed: routes the upgrade prompt to injected printErr, not real stderr — print never called', async () => {
    const out = captureOutput();
    const printed = [];
    const errChunks = [];
    try {
      await run(['ledger'], { env: validEnv, fetcher: mockFetcher, configDir: NO_CONFIG, print: (s) => printed.push(s), printErr: (s) => errChunks.push(s) });
      assert.equal(printed.length, 0, 'must not print a report when the license gate blocks the call');
      assert.ok(errChunks.join('').length > 0, 'printErr must have captured the upgrade prompt');
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
      assert.equal(process.exitCode, 1);
    } finally { out.restore(); process.exitCode = undefined; }
  });

  it('licensed, default json format: print receives records/exportedAt/signature, and the verify-signature note routes to injected printErr', async () => {
    const { writeLicense } = await import('../lib/license.mjs');
    const tmpDir = mkdtempSync(join(tmpdir(), 'tl-ledger-'));
    writeLicense({ key: 'AAAA-BBBB-CCCC-DDDD', tier: 'pro', email: 'dev@example.com', validatedAt: new Date().toISOString(), provider: 'lemonsqueezy' }, tmpDir);
    const out = captureOutput();
    const printed = [];
    const errChunks = [];
    try {
      await run(['ledger'], { env: validEnv, fetcher: mockFetcher, configDir: tmpDir, print: (s) => printed.push(s), printErr: (s) => errChunks.push(s) });
      const parsed = JSON.parse(printed.join(''));
      assert.deepEqual(parsed.records, []);
      assert.equal(typeof parsed.exportedAt, 'string');
      assert.equal(typeof parsed.signature, 'string');
      assert.match(errChunks.join(''), /Verify signature: HMAC-SHA256/);
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
    } finally { out.restore(); rmSync(tmpDir, { recursive: true, force: true }); }
  });

  it('licensed, csv format: print receives the CSV header with no records, and printErr is never called (no verify-signature note for csv)', async () => {
    const { writeLicense } = await import('../lib/license.mjs');
    const tmpDir = mkdtempSync(join(tmpdir(), 'tl-ledger-'));
    writeLicense({ key: 'AAAA-BBBB-CCCC-DDDD', tier: 'pro', email: 'dev@example.com', validatedAt: new Date().toISOString(), provider: 'lemonsqueezy' }, tmpDir);
    const out = captureOutput();
    const printed = [];
    const errChunks = [];
    try {
      await run(['ledger', '--format=csv'], { env: validEnv, fetcher: mockFetcher, configDir: tmpDir, print: (s) => printed.push(s), printErr: (s) => errChunks.push(s) });
      assert.equal(printed.join('').trim(), 'ts,ticketKey,commitSha,author,coverage,missing,noCriteria');
      assert.equal(errChunks.length, 0, 'csv format has no verify-signature note to print');
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
    } finally { out.restore(); rmSync(tmpDir, { recursive: true, force: true }); }
  });
});

// ---------------------------------------------------------------------------
// Confluence page fetching integration
// ---------------------------------------------------------------------------
describe('Confluence page fetching', () => {
  const CONFLUENCE_PAGE_URL = 'https://test.atlassian.net/wiki/spaces/PROJ/pages/999/Setup';
  const CONFLUENCE_PAGE_CONTENT = { title: 'Setup Guide', body: { view: { value: '<p>Install the tool first.</p>' } } };
  const REMOTE_LINKS_RESPONSE = [
    {
      application: { type: 'com.atlassian.confluence' },
      object: { url: CONFLUENCE_PAGE_URL, title: 'Setup Guide' },
    },
  ];

  function makeConfluenceFetcher({ remoteLinksOk = true } = {}) {
    return async (url) => {
      if (url.includes('/remotelink')) {
        if (!remoteLinksOk) return { ok: false, status: 403, statusText: 'Forbidden' };
        return { ok: true, json: async () => REMOTE_LINKS_RESPONSE };
      }
      if (url.includes('/wiki/rest/api/content/')) {
        return { ok: true, json: async () => CONFLUENCE_PAGE_CONTENT };
      }
      // Default: return the Jira ticket
      return { ok: true, json: async () => cloudFixture };
    };
  }

  it('includes Confluence Pages section in brief when remote links exist', async () => {
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--plain', '--no-cache'], validEnv, makeConfluenceFetcher(), NO_CONFIG);
      assert.ok(out.stdout.includes('Confluence Pages'), `expected Confluence Pages section:\n${out.stdout}`);
      assert.ok(out.stdout.includes('Setup Guide'), `expected page title:\n${out.stdout}`);
      assert.ok(out.stdout.includes('Install the tool first.'), `expected page text:\n${out.stdout}`);
    } finally { out.restore(); }
  });

  it('still produces brief when remote links API returns 403', async () => {
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--plain', '--no-cache'], validEnv, makeConfluenceFetcher({ remoteLinksOk: false }), NO_CONFIG);
      assert.ok(out.stdout.includes('PROD-1234'), `expected ticket key in brief:\n${out.stdout}`);
      assert.equal(process.exitCode, undefined);
    } finally { out.restore(); }
  });

  it('skips Confluence fetch when --no-attachments is passed', async () => {
    let remoteLinksCallCount = 0;
    const fetcher = async (url) => {
      if (url.includes('/remotelink')) { remoteLinksCallCount++; }
      return { ok: true, json: async () => cloudFixture };
    };
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--plain', '--no-attachments'], validEnv, fetcher, NO_CONFIG);
      assert.equal(remoteLinksCallCount, 0, 'should not call remote links API with --no-attachments');
    } finally { out.restore(); }
  });

  it('skips Confluence pages whose origin does not match JIRA_BASE_URL', async () => {
    let confluencePageCallCount = 0;
    const crossOriginRemoteLinks = [
      {
        application: { type: 'com.atlassian.confluence' },
        object: { url: 'https://attacker.example.com/wiki/spaces/PROJ/pages/999/Setup', title: 'Evil Page' },
      },
    ];
    const fetcher = async (url) => {
      if (url.includes('/remotelink')) return { ok: true, json: async () => crossOriginRemoteLinks };
      if (url.includes('/wiki/rest/api/content/')) { confluencePageCallCount++; return { ok: true, json: async () => CONFLUENCE_PAGE_CONTENT }; }
      return { ok: true, json: async () => cloudFixture };
    };
    const out = captureOutput();
    try {
      await run(['PROD-1234', '--plain', '--no-cache'], validEnv, fetcher, NO_CONFIG);
      assert.equal(confluencePageCallCount, 0, 'should not fetch Confluence pages from a different origin');
      assert.ok(!out.stdout.includes('Evil Page'), 'should not render cross-origin page');
    } finally { out.restore(); }
  });
});

// ─── review dispatch ──────────────────────────────────────────────────────────

describe('review dispatch', () => {
  const mockExecFn = (cmd, args) => {
    if (args.includes('--verify')) return { status: 0, stdout: '' };  // any branch exists
    if (args.includes('--show-current')) return { status: 0, stdout: 'feat/PROJ-123-fix-login\n' };
    if (args.includes('--oneline')) return { status: 0, stdout: 'abc1234 feat: PROJ-123 add login\n' };
    if (args[0] === 'diff') return { status: 0, stdout: '+++ b/src/Auth.php\n+some code\n' };
    return { status: 1, stdout: '' };
  };

  it('calls assemblePrReviewFn with correct baseBranch, headBranch, and diff', async () => {
    let capturedOpts = null;
    const assemblePrReviewFn = async (o) => { capturedOpts = o; return '## PR Review Context\n'; };

    await run(['review'], {
      env: {},
      execFn: mockExecFn,
      assemblePrReviewFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);
    assert.equal(capturedOpts.baseBranch, 'main', 'baseBranch should be auto-detected main');
    assert.equal(capturedOpts.headBranch, 'feat/PROJ-123-fix-login', 'headBranch from git');
    assert.ok(capturedOpts.diff.includes('src/Auth.php'), 'diff should be passed');
  });

  it('diffs against merge-base (3-dot) but logs commits with 2-dot (backlog #42)', async () => {
    let capturedDiffArgs = null;
    let capturedLogArgs = null;
    const execFn = (cmd, args) => {
      if (args[0] === 'diff') { capturedDiffArgs = args; return { status: 0, stdout: '' }; }
      if (args.includes('--oneline')) { capturedLogArgs = args; return { status: 0, stdout: '' }; }
      return mockExecFn(cmd, args);
    };
    const assemblePrReviewFn = async () => '## PR Review Context\n';

    await run(['review'], {
      env: {},
      execFn,
      assemblePrReviewFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    const diffJoined = capturedDiffArgs.join(' ');
    assert.ok(diffJoined.includes('...'), `diff should use 3-dot merge-base range, got: ${diffJoined}`);

    const logJoined = capturedLogArgs.join(' ');
    assert.ok(!logJoined.includes('...'), `log must stay 2-dot (commits unique to HEAD), got: ${logJoined}`);
    assert.ok(/[^.]\.\.[^.]/.test(logJoined), `log should use 2-dot range, got: ${logJoined}`);
  });

  it('respects --base=develop override', async () => {
    let capturedBase = null;
    const assemblePrReviewFn = async (o) => { capturedBase = o.baseBranch; return '## PR Review Context\n'; };

    const execWithDevelop = (cmd, args) => {
      if (args.includes('--verify')) return { status: 0, stdout: '' };
      if (args.includes('--show-current')) return { status: 0, stdout: 'feat/PROJ-123\n' };
      if (args.includes('--oneline')) return { status: 0, stdout: '' };
      if (args[0] === 'diff') return { status: 0, stdout: '' };
      return { status: 1, stdout: '' };
    };

    await run(['review', '--base=develop'], {
      env: {},
      execFn: execWithDevelop,
      assemblePrReviewFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);
    assert.equal(capturedBase, 'develop', '--base= flag should override auto-detect');
  });

  it('respects --branch=develop alias (same as --base=develop)', async () => {
    let capturedBase = null;
    const assemblePrReviewFn = async (o) => { capturedBase = o.baseBranch; return '## PR Review Context\n'; };

    const execWithDevelop = (cmd, args) => {
      if (args.includes('--verify')) return { status: 0, stdout: '' };
      if (args.includes('--show-current')) return { status: 0, stdout: 'feat/PROJ-123\n' };
      if (args.includes('--oneline')) return { status: 0, stdout: '' };
      if (args[0] === 'diff') return { status: 0, stdout: '' };
      return { status: 1, stdout: '' };
    };

    await run(['review', '--branch=develop'], {
      env: {},
      execFn: execWithDevelop,
      assemblePrReviewFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);
    assert.equal(capturedBase, 'develop', '--branch= flag should work as alias for --base=');
  });

  it('prints assembled markdown to stdout via opts.print', async () => {
    let printed = '';
    const assemblePrReviewFn = async () => '## PR Review Context\n\nsome content';

    await run(['review'], {
      env: {},
      execFn: mockExecFn,
      assemblePrReviewFn,
      print: (chunk) => { printed += chunk; },
    }, async () => ({ ok: false }), NO_CONFIG);
    assert.ok(printed.includes('## PR Review Context'), 'output should include assembled markdown');
  });

  it('notes missing profile on stderr when ticket keys found but no credentials', async () => {
    const assemblePrReviewFn = async () => '## PR Review Context\n';
    let stderrOut = '';
    const origStderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (s) => { stderrOut += s; return true; };
    try {
      await run(['review'], {
        env: {},
        configDir: NO_CONFIG,
        execFn: mockExecFn,
        assemblePrReviewFn,
        print: () => {},
      }, async () => ({ ok: false }));
      assert.ok(
        stderrOut.includes('no profile configured'),
        `Should note missing profile when ticket keys found but no credentials. Got: "${stderrOut}"`
      );
    } finally {
      process.stderr.write = origStderr;
    }
  });

  it('shows error and sets exitCode 1 when explicit --profile is not found', async () => {
    let stderrOut = '';
    const origStderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (s) => { stderrOut += s; return true; };
    const origExitCode = process.exitCode;
    try {
      await run(['review', '--profile=nonexistent'], {
        env: {},
        configDir: NO_CONFIG,
        execFn: mockExecFn,
        print: () => {},
      }, async () => ({ ok: false }));
      assert.ok(
        stderrOut.includes('nonexistent') && stderrOut.includes('not found'),
        `Should show profile-not-found error. Got: "${stderrOut}"`
      );
      assert.strictEqual(process.exitCode, 1, 'Should set exitCode to 1');
    } finally {
      process.stderr.write = origStderr;
      process.exitCode = origExitCode;
    }
  });

  it('rejects unknown flags with error and exitCode 1', async () => {
    let stderrOut = '';
    const origStderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (s) => { stderrOut += s; return true; };
    const origExitCode = process.exitCode;
    try {
      await run(['review', '--basessss=mmm'], {
        env: {},
        configDir: NO_CONFIG,
        execFn: mockExecFn,
        print: () => {},
      }, async () => ({ ok: false }));
      assert.ok(stderrOut.includes('Unknown flag'), `Should report unknown flag. Got: "${stderrOut}"`);
      assert.strictEqual(process.exitCode, 1);
    } finally {
      process.stderr.write = origStderr;
      process.exitCode = origExitCode;
    }
  });

  it('suggests correct syntax for --profile-NAME typo', async () => {
    let stderrOut = '';
    const origStderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (s) => { stderrOut += s; return true; };
    const origExitCode = process.exitCode;
    try {
      await run(['review', '--profile-work'], {
        env: {},
        configDir: NO_CONFIG,
        execFn: mockExecFn,
        print: () => {},
      }, async () => ({ ok: false }));
      assert.ok(stderrOut.includes('--profile=work'), `Should suggest --profile=work. Got: "${stderrOut}"`);
      assert.strictEqual(process.exitCode, 1);
    } finally {
      process.stderr.write = origStderr;
      process.exitCode = origExitCode;
    }
  });

  it('suggests correct syntax for --branch-NAME typo', async () => {
    let stderrOut = '';
    const origStderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (s) => { stderrOut += s; return true; };
    const origExitCode = process.exitCode;
    try {
      await run(['review', '--branch-main'], {
        env: {},
        configDir: NO_CONFIG,
        execFn: mockExecFn,
        print: () => {},
      }, async () => ({ ok: false }));
      assert.ok(stderrOut.includes('--branch=main'), `Should suggest --branch=main. Got: "${stderrOut}"`);
      assert.strictEqual(process.exitCode, 1);
    } finally {
      process.stderr.write = origStderr;
      process.exitCode = origExitCode;
    }
  });

  it('rejects nonexistent explicit --base branch', async () => {
    let stderrOut = '';
    const origStderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (s) => { stderrOut += s; return true; };
    const origExitCode = process.exitCode;
    const noSuchBranchExec = (cmd, args) => {
      if (args.includes('--verify')) return { status: 1, stdout: '' };
      return { status: 0, stdout: '' };
    };
    try {
      await run(['review', '--base=ghost-branch'], {
        env: {},
        configDir: NO_CONFIG,
        execFn: noSuchBranchExec,
        print: () => {},
      }, async () => ({ ok: false }));
      assert.ok(stderrOut.includes('ghost-branch') && stderrOut.includes('not found'), `Should report branch not found. Got: "${stderrOut}"`);
      assert.strictEqual(process.exitCode, 1);
    } finally {
      process.stderr.write = origStderr;
      process.exitCode = origExitCode;
    }
  });

  it('passes empty tickets array when no ticket keys found in branch or commits', async () => {
    let capturedTickets = null;
    const assemblePrReviewFn = async (o) => { capturedTickets = o.tickets; return '## PR Review Context\n'; };

    const noTicketExec = (cmd, args) => {
      if (args.includes('--verify') && args.includes('main')) return { status: 0, stdout: '' };
      if (args.includes('--show-current')) return { status: 0, stdout: 'fix/no-ticket-ref\n' };
      if (args.includes('--oneline')) return { status: 0, stdout: 'abc1234 fix: some cleanup\n' };
      if (args[0] === 'diff') return { status: 0, stdout: '' };
      return { status: 1, stdout: '' };
    };

    await run(['review'], {
      env: {},
      execFn: noTicketExec,
      assemblePrReviewFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);
    assert.deepEqual(capturedTickets, [], 'tickets should be empty when no keys found');
  });

  it('routes unknown-flag error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['review', '--basessss=mmm'], {
        env: {}, configDir: NO_CONFIG, execFn: mockExecFn, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
      }, async () => ({ ok: false }));
      assert.ok(errChunks.join('').includes('Unknown flag'));
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
    } finally { out.restore(); process.exitCode = undefined; }
  });

  it('routes branch-not-found error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    const noSuchBranchExec = (cmd, args) => {
      if (args.includes('--verify')) return { status: 1, stdout: '' };
      return { status: 0, stdout: '' };
    };
    try {
      await run(['review', '--base=ghost-branch'], {
        env: {}, configDir: NO_CONFIG, execFn: noSuchBranchExec, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
      }, async () => ({ ok: false }));
      const err = errChunks.join('');
      assert.ok(err.includes('ghost-branch'), `error must name the missing branch. Got: ${err}`);
      assert.ok(err.includes('not found'), `error must say "not found". Got: ${err}`);
      assert.equal(out.stderr, '');
    } finally { out.restore(); process.exitCode = undefined; }
  });

  it('routes profile-not-found error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['review', '--profile=nonexistent'], {
        env: {}, configDir: NO_CONFIG, execFn: mockExecFn, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
      }, async () => ({ ok: false }));
      const err = errChunks.join('');
      assert.ok(err.includes('nonexistent'), `error must name the missing profile. Got: ${err}`);
      assert.ok(err.includes('not found'), `error must say "not found". Got: ${err}`);
      assert.equal(out.stderr, '');
    } finally { out.restore(); process.exitCode = undefined; }
  });

  it('spinner writes route through injected printErr, not real stderr, when isTTY:true — the makeSpinner injection fix', async () => {
    const out = captureOutput();
    const errChunks = [];
    const slowExec = (cmd, args) => {
      if (args.includes('--verify')) return { status: 0, stdout: '' };
      if (args.includes('--show-current')) return { status: 0, stdout: 'feat/PROJ-123\n' };
      if (args.includes('--oneline')) return { status: 0, stdout: 'abc1234 feat: PROJ-123 add login\n' };
      if (args[0] === 'diff') return { status: 0, stdout: '' };
      return { status: 1, stdout: '' };
    };
    try {
      await run(['review'], {
        env: {}, configDir: NO_CONFIG, execFn: slowExec, isTTY: true, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
        assemblePrReviewFn: async () => '## PR Review Context\n',
      }, async () => ({ ok: false }));
      assert.ok(errChunks.join('').includes('Scanning branch'), 'spinner update() text must flow through injected printErr');
      assert.equal(out.stderr, '', 'spinner draws must not leak to the real stderr when printErr is injected');
    } finally { out.restore(); }
  });
});

// ─── standup dispatch ─────────────────────────────────────────────────────────

describe('standup dispatch', () => {
  const mockStandupExec = (cmd, args) => {
    if (args[0] === 'log') return { status: 0, stdout: 'abc1234 feat: PROJ-123 add login\ndef5678 chore: bump deps\n' };
    return { status: 1, stdout: '' };
  };

  it('calls assembleStandupFn with grouped commits and empty tickets', async () => {
    let capturedGroups = null;
    let capturedTickets = null;

    const assembleStandupFn = (groups, tickets, opts) => {
      capturedGroups = groups;
      capturedTickets = tickets;
      return '## Standup\n';
    };

    await run(['standup'], {
      env: {},
      execFn: mockStandupExec,
      assembleStandupFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    assert.ok(capturedGroups instanceof Map, 'groups should be a Map');
    assert.ok(capturedGroups.has('PROJ-123'), 'should group PROJ-123 commits');
    assert.deepEqual(capturedTickets, [], 'tickets empty when no auth configured');
  });

  it('prints assembled markdown to stdout via opts.print', async () => {
    let printed = '';
    const assembleStandupFn = () => '## Standup — Mon\n\nsome content';

    await run(['standup'], {
      env: {},
      execFn: mockStandupExec,
      assembleStandupFn,
      print: (chunk) => { printed += chunk; },
    }, async () => ({ ok: false }), NO_CONFIG);

    assert.ok(printed.includes('## Standup'), `output should include standup markdown`);
  });

  it('rejects unknown flags with error and exitCode 1', async () => {
    let stderrOut = '';
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut += s; };

    await run(['standup', '--badflags=foo'], {
      env: {},
      execFn: mockStandupExec,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    process.stderr.write = orig;
    assert.equal(process.exitCode, 1);
    assert.ok(stderrOut.includes('Unknown flag'), `Should report unknown flag. Got: "${stderrOut}"`);
    process.exitCode = 0;
  });

  it('suggests --since=N for --since-N typo', async () => {
    let stderrOut = '';
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut += s; };

    await run(['standup', '--since-48'], {
      env: {},
      execFn: mockStandupExec,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    process.stderr.write = orig;
    assert.equal(process.exitCode, 1);
    assert.ok(stderrOut.includes('--since=48'), `Should suggest --since=48. Got: "${stderrOut}"`);
    process.exitCode = 0;
  });

  it('suggests --profile=NAME for --profile-NAME typo', async () => {
    let stderrOut = '';
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut += s; };

    await run(['standup', '--profile-myteam'], {
      env: {},
      execFn: mockStandupExec,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    process.stderr.write = orig;
    assert.equal(process.exitCode, 1);
    assert.ok(stderrOut.includes('--profile=myteam'), `Should suggest --profile=myteam. Got: "${stderrOut}"`);
    process.exitCode = 0;
  });

  it('shows error for invalid --format value', async () => {
    let stderrOut = '';
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut += s; };

    await run(['standup', '--format=invalid'], {
      env: {},
      execFn: mockStandupExec,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    process.stderr.write = orig;
    assert.equal(process.exitCode, 1);
    assert.ok(stderrOut.includes('Invalid --format'), `Should report invalid format. Got: "${stderrOut}"`);
    process.exitCode = 0;
  });

  it('passes --since value to assembleStandupFn opts.since', async () => {
    let capturedOpts = null;
    const assembleStandupFn = (groups, tickets, o) => { capturedOpts = o; return '## Standup\n'; };

    await run(['standup', '--since=48'], {
      env: {},
      execFn: mockStandupExec,
      assembleStandupFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    assert.equal(capturedOpts?.since, '48', `Expected since=48. Got: ${capturedOpts?.since}`);
  });

  it('passes --format=pr to assembleStandupFn opts.format', async () => {
    let capturedOpts = null;
    const assembleStandupFn = (groups, tickets, o) => { capturedOpts = o; return '## What changed\n'; };

    await run(['standup', '--format=pr'], {
      env: {},
      execFn: mockStandupExec,
      assembleStandupFn,
      print: () => {},
    }, async () => ({ ok: false }), NO_CONFIG);

    assert.equal(capturedOpts?.format, 'pr', `Expected format=pr. Got: ${capturedOpts?.format}`);
  });

  it('routes unknown-flag error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['standup', '--badflags=foo'], {
        env: {}, configDir: NO_CONFIG, execFn: mockStandupExec, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
      }, async () => ({ ok: false }));
      assert.ok(errChunks.join('').includes('Unknown flag'));
      assert.equal(out.stderr, '', 'must not also leak to the real stderr when printErr is injected');
    } finally { out.restore(); process.exitCode = undefined; }
  });

  it('routes invalid-format error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['standup', '--format=invalid'], {
        env: {}, configDir: NO_CONFIG, execFn: mockStandupExec, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
      }, async () => ({ ok: false }));
      assert.ok(errChunks.join('').includes('Invalid --format'));
      assert.equal(out.stderr, '');
    } finally { out.restore(); process.exitCode = undefined; }
  });

  it('routes profile-not-found error to injected printErr instead of real stderr', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['standup', '--profile=nonexistent'], {
        env: {}, configDir: NO_CONFIG, execFn: mockStandupExec, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
      }, async () => ({ ok: false }));
      const err = errChunks.join('');
      assert.ok(err.includes('nonexistent'), `error must name the missing profile. Got: ${err}`);
      assert.ok(err.includes('not found'), `error must say "not found". Got: ${err}`);
      assert.equal(out.stderr, '');
    } finally { out.restore(); process.exitCode = undefined; }
  });

  it('spinner writes route through injected printErr, not real stderr, when isTTY:true — the makeSpinner injection fix', async () => {
    const out = captureOutput();
    const errChunks = [];
    try {
      await run(['standup'], {
        env: {}, configDir: NO_CONFIG, execFn: mockStandupExec, isTTY: true, print: () => {}, printErr: (chunk) => errChunks.push(chunk),
        assembleStandupFn: () => '## Standup\n',
      }, async () => ({ ok: false }));
      assert.ok(errChunks.join('').includes('Scanning git log'), 'spinner update() text must flow through injected printErr');
      assert.equal(out.stderr, '', 'spinner draws must not leak to the real stderr when printErr is injected');
    } finally { out.restore(); }
  });
});

describe('--handoff flag', () => {
  it('produces handoff brief header when licensed', async () => {
    const output = [];
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async () => '### What was attempted\n- Tried fixing validateCart()\n\n### Current blockers\n- None identified\n\n### Open questions\n- None identified\n\n### Recommendation\nStart from validateCart().',
      print: (chunk) => output.push(chunk),
    });
    const combined = output.join('');
    assert.ok(combined.includes('## Handoff Brief — PROD-1234'), `Handoff header missing. Got: ${combined.slice(0, 200)}`);
  });

  it('includes AI body in handoff output', async () => {
    const output = [];
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async () => '### What was attempted\n- Implemented the fix',
      print: (chunk) => output.push(chunk),
    });
    assert.ok(output.join('').includes('Implemented the fix'));
  });

  it('does not include normal ticket brief sections when --handoff is set', async () => {
    const output = [];
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async () => '### What was attempted\n- Work done',
      print: (chunk) => output.push(chunk),
    });
    const combined = output.join('');
    assert.ok(!combined.includes('## Description'), `Normal brief must not appear with --handoff. Got: ${combined.slice(0, 200)}`);
  });

  it('shows Pro upgrade prompt when not licensed', async () => {
    const prompts = [];
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => false,
      showUpgradePrompt: (tier, flag) => prompts.push({ tier, flag }),
    });
    process.exitCode = undefined;
    assert.equal(prompts.length, 1, 'Expected exactly one upgrade prompt');
    assert.equal(prompts[0].tier, 'pro');
    assert.ok(prompts[0].flag.includes('handoff'));
  });

  // RED: unlicensed --handoff must exit before any Jira API call is made
  // --no-cache forces the non-cache path so the Jira fetch runs before the license gate (F2 bug)
  it('RED: unlicensed --handoff exits before fetcher is called', async () => {
    let fetcherCalled = false;
    const trackingFetcher = async (...a) => { fetcherCalled = true; return mockFetcher(...a); };
    await run(['PROD-1234', '--handoff', '--no-cache'], {
      env: mockEnv,
      fetcher: trackingFetcher,
      isLicensed: () => false,
      showUpgradePrompt: () => {},
    });
    process.exitCode = undefined;
    assert.equal(fetcherCalled, false, 'fetcher must NOT be called for unlicensed --handoff');
  });

  it('uses cloud mode when --handoff --cloud both present', async () => {
    const calls = [];
    await run(['PROD-1234', '--handoff', '--cloud'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async ({ mode }) => { calls.push(mode); return 'cloud handoff brief'; },
      print: () => {},
    });
    assert.ok(calls.includes('cloud'), `Expected cloud mode call. Got: ${JSON.stringify(calls)}`);
  });

  it('exits 1 when summarizer throws', async () => {
    const errors = [];
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async () => { throw new Error('No API key found. Add ANTHROPIC_API_KEY'); },
      onError: (msg) => errors.push(msg),
      print: () => {},
    });
    assert.equal(process.exitCode, 1);
    assert.ok(errors.some(e => e.includes('No API key')));
    process.exitCode = undefined;
  });

  it('passes HANDOFF_PROMPT to summarizer', async () => {
    let capturedPrompt = null;
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async (opts) => { capturedPrompt = opts.prompt ?? null; return 'ok'; },
      print: () => {},
    });
    assert.ok(capturedPrompt !== null, 'Expected prompt to be passed to summarizer');
    assert.ok(capturedPrompt.includes('What was attempted'), `Expected handoff prompt. Got: ${capturedPrompt?.slice(0, 80)}`);
  });

  it('passes the fetched ticket key to the summarizer (backlog #48)', async () => {
    let capturedKey;
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async ({ ticketKey }) => { capturedKey = ticketKey; return 'ok'; },
      print: () => {},
    });
    assert.equal(capturedKey, 'PROD-1234');
  });

  it('does not trigger unknown-flag error for --handoff', async () => {
    let stderrOut = '';
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut += s; };
    await run(['PROD-1234', '--handoff'], {
      env: mockEnv,
      fetcher: mockFetcher,
      isLicensed: () => true,
      summarizer: async () => 'ok',
      print: () => {},
    });
    process.stderr.write = orig;
    assert.ok(!stderrOut.includes('Unknown flag'), `--handoff must not trigger unknown-flag error. Got: ${stderrOut}`);
  });
});

// opts.printErr exists so a long-lived caller (the MCP server) can capture the
// bare-fetch path's error output instead of it going to the real process.stderr —
// reading process.exitCode across calls in that server would poison the whole
// process's exit code after the first failure. These tests cover the shapes
// actually reachable through the fetch MCP tool's v1 schema (ticket/profile/depth
// only) — --template=/--summarize/--handoff error paths are out of that schema
// and unchanged/untested here.

/** A real, working profiles.json + credentials.json pair for a "real-profile" profile — used by
 * tests that need onProfileNotFound to fire (an explicit --profile= that doesn't match) and then
 * successfully retry against a profile that does. Caller is responsible for rmSync-ing the dir. */
function makeRealProfileConfigDir(prefix) {
  const configDir = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({
    profiles: { 'real-profile': { baseUrl: 'https://test.atlassian.net', ticketPrefixes: ['PROD'] } },
  }), { mode: 0o600 });
  writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({
    'real-profile': { pat: 'test-token' },
  }), { mode: 0o600 });
  return configDir;
}

describe('opts.printErr — MCP error capture', () => {
  it('no ticket key: printErr captures the help output, real stderr untouched', async () => {
    let errOut = '';
    const stderrOut = { value: '' };
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut.value += s; return true; };
    try {
      await run([], { env: mockEnv, fetcher: mockFetcher, configDir: NO_CONFIG, print: () => {}, printErr: (s) => { errOut += s; } });
    } finally {
      process.stderr.write = orig;
    }
    assert.ok(errOut.length > 0, 'printErr must have captured the help output');
    assert.equal(stderrOut.value, '', `real process.stderr must stay untouched. Got: ${stderrOut.value}`);
    assert.equal(process.exitCode, 1);
    process.exitCode = undefined;
  });

  it('invalid ticket key format: printErr captures the exact error, real stderr untouched', async () => {
    let errOut = '';
    const stderrOut = { value: '' };
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut.value += s; return true; };
    try {
      await run(['not-a-key'], { env: mockEnv, fetcher: mockFetcher, configDir: NO_CONFIG, print: () => {}, printErr: (s) => { errOut += s; } });
    } finally {
      process.stderr.write = orig;
    }
    assert.match(errOut, /"not-a-key" is not a valid ticket key/);
    assert.equal(stderrOut.value, '');
    assert.equal(process.exitCode, 1);
    process.exitCode = undefined;
  });

  it('missing credentials: printErr captures the exact error, real stderr untouched', async () => {
    let errOut = '';
    const stderrOut = { value: '' };
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut.value += s; return true; };
    try {
      await run(['PROJ-1'], { env: {}, fetcher: mockFetcher, configDir: NO_CONFIG, print: () => {}, printErr: (s) => { errOut += s; } });
    } finally {
      process.stderr.write = orig;
    }
    assert.match(errOut, /Missing env vars|Missing config/);
    assert.equal(stderrOut.value, '');
    assert.equal(process.exitCode, 1);
    process.exitCode = undefined;
  });

  it('success path: print receives the brief and real stderr stays untouched even though session-connect chatter still fires through printErr', async () => {
    const printed = [];
    const errPrinted = [];
    const stderrOut = { value: '' };
    const orig = process.stderr.write;
    process.stderr.write = (s) => { stderrOut.value += s; return true; };
    try {
      await run(['PROD-1234', '--depth=0'], {
        env: mockEnv,
        fetcher: mockFetcher,
        configDir: NO_CONFIG,
        print: (s) => printed.push(s),
        printErr: (s) => errPrinted.push(s),
      });
    } finally {
      process.stderr.write = orig;
    }
    assert.ok(printed.join('').includes('# PROD-1234: Fix payment validation on checkout'));
    // "Connecting to…"/"Connected" session chatter always fires on a fresh (non-cached)
    // fetch — a non-empty capture here proves printErr is actually wired into
    // createSession, not just present-but-unused.
    assert.ok(errPrinted.length > 0, 'expected session-connect chatter to flow through printErr');
    assert.equal(stderrOut.value, '', `real process.stderr must stay untouched. Got: ${stderrOut.value}`);
  });

  it('errStream.isTTY reflects opts.isTTY (which defaults to the real process.stderr.isTTY), not a hardcoded false', async () => {
    // opts.isTTY is injectable specifically so this can be asserted deterministically
    // without mutating the real, process-global process.stderr.isTTY — flipping that
    // for the duration of a test is unsafe in this codebase's own established pattern
    // (see banner.test.mjs's fakeStream({isTTY}) / profile-picker.test.mjs's
    // captureStream()) and was the actual cause of an intermittent hang seen while
    // developing this fix, since a real interactive prompt elsewhere could observe
    // the mutated ambient value mid-run.
    const badProfileDir = makeRealProfileConfigDir('ticketlens-badprofile-');

    let seenIsTTY;
    try {
      // A --profile= that doesn't exist forces onProfileNotFound → promptProfileSelectFn.
      await run(['PROD-1234', '--profile=missing-profile'], {
        env: {},
        fetcher: mockFetcher,
        configDir: badProfileDir,
        isTTY: true,
        print: () => {},
        printErr: () => {},
        promptProfileSelectFn: async (info, { stream }) => { seenIsTTY = stream.isTTY; return null; },
      });
    } finally {
      rmSync(badProfileDir, { recursive: true, force: true });
      process.exitCode = undefined; // this scenario deliberately hits the "profile not found" failure path
    }
    assert.equal(seenIsTTY, true, 'stream.isTTY passed to promptProfileSelect must reflect opts.isTTY, not a hardcoded value');
  });

  it('printFetchHelp (no ticket key) receives the SAME errStream as the picker functions, not a separately-hardcoded isTTY-less adapter — a prior review pass caught this exact regression', async () => {
    let errOutTTY = '';
    let errOutPlain = '';
    try {
      await run([], { env: mockEnv, fetcher: mockFetcher, configDir: NO_CONFIG, isTTY: true, print: () => {}, printErr: (s) => { errOutTTY += s; } });
      process.exitCode = undefined;
      await run([], { env: mockEnv, fetcher: mockFetcher, configDir: NO_CONFIG, isTTY: false, print: () => {}, printErr: (s) => { errOutPlain += s; } });
    } finally {
      process.exitCode = undefined;
    }
    // eslint-disable-next-line no-control-regex
    const ANSI_RE = /\x1b\[[0-9;]*m/;
    assert.match(errOutTTY, ANSI_RE, 'isTTY:true must produce real ANSI styling — proves printFetchHelp got the real errStream, not a hardcoded-false one');
    assert.doesNotMatch(errOutPlain, ANSI_RE, 'isTTY:false must produce plain, unstyled output');
  });

  it('regression guard: a profile-select retry recurses with the SAME injected print/printErr, not the real stdout/stderr — the exact bug selfOpts fixes', async () => {
    const tmpConfigDir = makeRealProfileConfigDir('ticketlens-profileretry-');

    const printed = [];
    const errPrinted = [];
    const stderrOut = { value: '' };
    const stdoutOut = { value: '' };
    const origErr = process.stderr.write;
    const origOut = process.stdout.write;
    process.stderr.write = (s) => { stderrOut.value += s; return true; };
    process.stdout.write = (s) => { stdoutOut.value += s; return true; };
    try {
      await run(['PROD-1234', '--profile=missing-profile'], {
        env: {},
        fetcher: mockFetcher,
        configDir: tmpConfigDir,
        print: (s) => printed.push(s),
        printErr: (s) => errPrinted.push(s),
        // Bypasses the real interactive picker entirely — proves the recursive
        // run(newArgs, selfOpts) call it triggers still uses OUR injected
        // print/printErr, not the real stdout/stderr (selfOpts propagation).
        promptProfileSelectFn: async () => 'real-profile',
      });
    } finally {
      process.stderr.write = origErr;
      process.stdout.write = origOut;
      rmSync(tmpConfigDir, { recursive: true, force: true });
    }
    assert.ok(printed.join('').includes('# PROD-1234: Fix payment validation on checkout'), 'the recursive call must have produced the real brief via the injected print');
    assert.equal(stdoutOut.value, '', `real process.stdout must stay untouched across the recursive retry. Got: ${stdoutOut.value}`);
    assert.equal(stderrOut.value, '', `real process.stderr must stay untouched across the recursive retry. Got: ${stderrOut.value}`);
  });
});

// ---------------------------------------------------------------------------
// ROADMAP 80/81 — the exact path MCP `fetch` takes: run() with injected
// print/printErr. mcp-server.test.mjs injects a fake run(), so only this proves
// that labels and link relations reach what the MCP client receives.
// ---------------------------------------------------------------------------
describe('labels and link relation reach the printed brief (ROADMAP 80/81)', () => {
  const linkedIssueJson = (key) => ({
    key,
    fields: { summary: `Linked ${key}`, status: { name: 'Open' }, issuetype: { name: 'Task' }, labels: [], issuelinks: [] },
  });
  const fetcher = async (url) => {
    const key = /\/issue\/([A-Z]+-\d+)/.exec(String(url))?.[1];
    return { ok: true, status: 200, json: async () => (key === 'PROD-1234' ? cloudFixture : linkedIssueJson(key)) };
  };

  async function fetchBrief(extraArgs) {
    let brief = '';
    await run(['PROD-1234', '--plain', '--no-cache', ...extraArgs], {
      env: validEnv, fetcher, configDir: NO_CONFIG, print: (s) => { brief += s; }, printErr: () => {},
    });
    process.exitCode = undefined;
    return brief;
  }

  it('lists the ticket labels in the header', async () => {
    const brief = await fetchBrief(['--depth=0']);
    assert.ok(brief.split('\n\n')[1].includes('**Labels:** backend, payments'), brief.slice(0, 400));
  });

  it('states each linked ticket\'s relation in its own block, outward and inward alike', async () => {
    const brief = await fetchBrief(['--depth=1']);
    const linked = brief.split('## Linked Tickets\n\n')[1];
    assert.match(linked, /### PROD-1235: Linked PROD-1235\n\n\*\*Type:\*\* Task \| \*\*Status:\*\* Open\n\n\*\*Relation:\*\* PROD-1234 blocks PROD-1235/);
    assert.match(linked, /### PROD-1100: Linked PROD-1100\n\n\*\*Type:\*\* Task \| \*\*Status:\*\* Open\n\n\*\*Relation:\*\* PROD-1234 relates to PROD-1100/);
  });

  it('with --depth=0 no linked ticket is fetched, so there is no Relation line', async () => {
    const brief = await fetchBrief(['--depth=0']);
    assert.ok(!brief.includes('**Relation:**'));
  });
});
