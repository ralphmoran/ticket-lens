import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkApiBase, checkForLeaks, swapConst, checkSkipLicenseOff, checkPublishArgs, checkPublishFlags, parsePublishArgs, checkSourcesAreDev, checkTrustAnchors } from '../../../../scripts/preflight.mjs';

// Assembled here so this file never holds the banned prefix the guard looks for.
const PREFIX = ['EC', 'NT'].join('');

test('non-latest tag always passes regardless of URL', () => {
  for (const tag of ['beta', 'dev', 'next', 'canary']) {
    assert.equal(checkApiBase('http://ticketlens.test', tag).ok, true, `tag '${tag}' should skip check`);
  }
});

test('latest + ticketlens.test is blocked', () => {
  const result = checkApiBase('http://ticketlens.test', 'latest');
  assert.equal(result.ok, false);
  assert.match(result.reason, /local URL/);
});

test('latest + localhost is blocked', () => {
  assert.equal(checkApiBase('http://localhost:8000', 'latest').ok, false);
});

test('latest + 127.0.0.1 is blocked', () => {
  assert.equal(checkApiBase('http://127.0.0.1', 'latest').ok, false);
});

test('latest + localhost with port is blocked', () => {
  assert.equal(checkApiBase('http://localhost:3000', 'latest').ok, false);
});

test('latest + production HTTPS URL passes', () => {
  const result = checkApiBase('https://api.ticketlens.io', 'latest');
  assert.equal(result.ok, true);
});

test('latest + production HTTP URL passes (warnIfInsecure handles TLS elsewhere)', () => {
  const result = checkApiBase('http://api.ticketlens.io', 'latest');
  assert.equal(result.ok, true);
});

test('undefined tag (npm_config_tag unset) defaults to latest behavior', () => {
  assert.equal(checkApiBase('http://ticketlens.test', undefined).ok, false);
});

test('empty string tag (some CI environments) defaults to latest behavior', () => {
  assert.equal(checkApiBase('http://ticketlens.test', '').ok, false);
});

test('checkForLeaks: ok:true and a summary reason for a clean tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-leak-test-'));
  try {
    writeFileSync(join(root, 'clean.mjs'), "export const x = 'PROJ-123';\n");
    const result = checkForLeaks(root, ['clean.mjs']);
    assert.equal(result.ok, true);
    assert.match(result.reason, /no employer\/pilot-client leaks found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('checkForLeaks: ok:false with each violation listed in the reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-leak-test-'));
  try {
    writeFileSync(join(root, 'dirty.mjs'), `const t = '${PREFIX}-3888';\n`);
    const result = checkForLeaks(root, ['dirty.mjs']);
    assert.equal(result.ok, false);
    assert.match(result.reason, /Found 1 employer\/pilot-client leak/);
    assert.match(result.reason, /dirty\.mjs:1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('swapConst: replaces only the named exported constant', () => {
  const src = "export const A = true;\nexport const B_ALLOWED = true; // note\nconst C = true;\n";
  const out = swapConst(src, 'B_ALLOWED', 'false');
  assert.equal(out, "export const A = true;\nexport const B_ALLOWED = false; // note\nconst C = true;\n");
});

test('swapConst: swaps a quoted string constant', () => {
  const out = swapConst("export const DEFAULT_API_BASE = 'http://x.test';", 'DEFAULT_API_BASE', "'https://p.example'");
  assert.equal(out, "export const DEFAULT_API_BASE = 'https://p.example';");
});

test('swapConst: throws when the constant is missing, so a rename cannot ship unswapped', () => {
  assert.throws(() => swapConst('export const OTHER = 1;', 'B_ALLOWED', 'false'), /B_ALLOWED/);
});

test('checkSkipLicenseOff: passes when the packed constant is false', () => {
  assert.equal(checkSkipLicenseOff('export const SKIP_LICENSE_ALLOWED = false;').ok, true);
});

test('checkSkipLicenseOff: blocks when the constant is still true', () => {
  const result = checkSkipLicenseOff('export const SKIP_LICENSE_ALLOWED = true;');
  assert.equal(result.ok, false);
  assert.match(result.reason, /SKIP_LICENSE_ALLOWED/);
});

test('checkSkipLicenseOff: blocks when the constant is missing', () => {
  assert.equal(checkSkipLicenseOff('export const SOMETHING_ELSE = false;').ok, false);
});

test('checkSkipLicenseOff: blocks a commented-out false that hides a true', () => {
  const src = "// export const SKIP_LICENSE_ALLOWED = false;\nexport const SKIP_LICENSE_ALLOWED = true;";
  assert.equal(checkSkipLicenseOff(src).ok, false);
});

test('swapConst: refuses an ambiguous source with two declarations of the name', () => {
  const src = "/*\nexport const B_ALLOWED = false;\n*/\nexport const B_ALLOWED = true;\n";
  assert.throws(() => swapConst(src, 'B_ALLOWED', 'false'), /B_ALLOWED/);
});

test('checkSkipLicenseOff: blocks a block-commented false above the real true', () => {
  const src = "/*\nexport const SKIP_LICENSE_ALLOWED = false;\n*/\nexport const SKIP_LICENSE_ALLOWED = true;\n";
  assert.equal(checkSkipLicenseOff(src).ok, false);
});

test('checkSkipLicenseOff: blocks a value that only starts with false', () => {
  assert.equal(checkSkipLicenseOff('export const SKIP_LICENSE_ALLOWED = false || process.env.X;').ok, false);
});

test('swapConst: refuses a value that continues past the literal', () => {
  assert.throws(() => swapConst('export const B_ALLOWED = true || process.env.X;', 'B_ALLOWED', 'false'), /B_ALLOWED/);
});

test('checkPublishArgs: accepts a plain tag and an https URL', () => {
  assert.equal(checkPublishArgs('beta', 'https://api.example.com').ok, true);
});

test('checkPublishArgs: rejects shell metacharacters in the tag', () => {
  for (const tag of ['beta;touch x', 'a b', '$(x)', '', 'a`b`']) {
    assert.equal(checkPublishArgs(tag, 'https://api.example.com').ok, false, JSON.stringify(tag));
  }
});

test('checkPublishArgs: rejects non-https or quoted URLs for every tag', () => {
  for (const url of ['http://api.example.com', "https://x'y", 'https://x y', 'https://x$(z)', 'ftp://x', '']) {
    assert.equal(checkPublishArgs('beta', url).ok, false, JSON.stringify(url));
  }
});

test('checkPublishFlags: accepts the three known flags', () => {
  assert.equal(checkPublishFlags(['--dry-run', '--tag=beta', '--prod-url=https://api.example.com']).ok, true);
  assert.equal(checkPublishFlags([]).ok, true);
});

test('checkPublishFlags: rejects a mistyped dry-run flag instead of publishing for real', () => {
  for (const flag of ['--dryrun', '--dry_run', '--dry-run=true', '-n']) {
    assert.equal(checkPublishFlags([flag]).ok, false, flag);
  }
});

test('checkPublishFlags: rejects the space-separated forms that were silently ignored', () => {
  assert.equal(checkPublishFlags(['--tag', 'latest']).ok, false);
  assert.equal(checkPublishFlags(['--prod-url', 'https://api.example.com']).ok, false);
});

test('checkPublishFlags: rejects a repeated tag or prod-url flag', () => {
  assert.equal(checkPublishFlags(['--tag=beta', '--tag=latest']).ok, false);
  assert.equal(checkPublishFlags(['--dry-run', '--dry-run']).ok, false);
  assert.equal(checkPublishFlags(['--prod-url=https://a.example', '--prod-url=https://b.example']).ok, false);
});

test('parsePublishArgs: keeps everything after the first equals sign', () => {
  assert.deepEqual(parsePublishArgs(['--tag=latest=x']), { tag: 'latest=x', prodUrl: undefined, dryRun: false });
  assert.deepEqual(parsePublishArgs(['--prod-url=https://a.example/p?x=1', '--dry-run']),
    { tag: undefined, prodUrl: 'https://a.example/p?x=1', dryRun: true });
  assert.deepEqual(parsePublishArgs([]), { tag: undefined, prodUrl: undefined, dryRun: false });
});

test('checkPublishArgs: a tag holding an equals sign is rejected', () => {
  assert.equal(checkPublishArgs('latest=x', 'https://api.example.com').ok, false);
});

test('checkSourcesAreDev: passes for a dev checkout', () => {
  const license = 'export const SKIP_LICENSE_ALLOWED = true;';
  const api = "export const DEFAULT_API_BASE = 'http://api.ticketlens.test';";
  assert.equal(checkSourcesAreDev(license, api, 'https://api.example.com').ok, true);
});

test('checkSourcesAreDev: refuses sources a crashed run left swapped', () => {
  const api = "export const DEFAULT_API_BASE = 'http://api.ticketlens.test';";
  const swappedLicense = 'export const SKIP_LICENSE_ALLOWED = false;';
  assert.equal(checkSourcesAreDev(swappedLicense, api, 'https://api.example.com').ok, false);
  const swappedApi = "export const DEFAULT_API_BASE = 'https://api.example.com';";
  assert.equal(checkSourcesAreDev('export const SKIP_LICENSE_ALLOWED = true;', swappedApi, 'https://api.example.com').ok, false);
});

test('checkSourcesAreDev: refuses any non-local base on disk, even when it differs from this run\'s prod URL', () => {
  const license = 'export const SKIP_LICENSE_ALLOWED = true;';
  const api = "export const DEFAULT_API_BASE = 'https://other.example';";
  assert.equal(checkSourcesAreDev(license, api, 'https://api.example.com').ok, false);
});

test('checkSourcesAreDev: accepts localhost and 127.0.0.1 dev bases', () => {
  const license = 'export const SKIP_LICENSE_ALLOWED = true;';
  for (const base of ['http://localhost:8000', 'http://127.0.0.1', 'http://api.ticketlens.test']) {
    const api = `export const DEFAULT_API_BASE = '${base}';`;
    assert.equal(checkSourcesAreDev(license, api, 'https://api.example.com').ok, true, base);
  }
});

test('package.json files keeps the local dev-license helper out of the tarball', async () => {
  const { readFileSync } = await import('node:fs');
  const pkgPath = new URL('../../../../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.ok(pkg.files.includes('!scripts/dev-license.mjs'), 'files must exclude scripts/dev-license.mjs');
});


// ── backlog 76: license trust anchors ───────────────────────────────────────
const TA_KEY = `k1:${Buffer.alloc(32, 7).toString('base64')}`;
const TA_NOW = Date.parse('2027-01-01T00:00:00Z');
const taSource = (keys, until) => `export const LICENSE_TOKEN_KEY_LIST = '${keys}';\nexport const LEGACY_TRUST_UNTIL = '${until}';\n`;

test('trust anchors pass with a valid key and a future cutoff', () => {
  const r = checkTrustAnchors(taSource(TA_KEY, '2027-03-01T00:00:00Z'), TA_NOW);
  assert.equal(r.ok, true);
});

test('trust anchors fail with no key (shipped default)', () => {
  assert.equal(checkTrustAnchors(taSource('', '2027-03-01T00:00:00Z'), TA_NOW).ok, false);
});

test('trust anchors fail when the key is not 32 bytes', () => {
  const short = `k1:${Buffer.alloc(31, 7).toString('base64')}`;
  assert.equal(checkTrustAnchors(taSource(short, '2027-03-01T00:00:00Z'), TA_NOW).ok, false);
});

test('trust anchors fail with an empty or garbage cutoff', () => {
  for (const until of ['', 'soon']) {
    assert.equal(checkTrustAnchors(taSource(TA_KEY, until), TA_NOW).ok, false, until);
  }
});

test('trust anchors pass with a past cutoff: legacy trust retired', () => {
  const r = checkTrustAnchors(taSource(TA_KEY, '2026-01-01T00:00:00Z'), TA_NOW);
  assert.equal(r.ok, true);
  assert.match(r.reason, /retired/);
});

test('trust anchors fail with a cutoff more than 180 days away', () => {
  assert.equal(checkTrustAnchors(taSource(TA_KEY, '9999-01-01T00:00:00Z'), TA_NOW).ok, false);
  assert.equal(checkTrustAnchors(taSource(TA_KEY, '2027-07-01T00:00:00Z'), TA_NOW).ok, false);
  assert.equal(checkTrustAnchors(taSource(TA_KEY, '2027-06-20T00:00:00Z'), TA_NOW).ok, true);
});

test('publish.mjs runs the trust-anchor gate before and after packing', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../../../scripts/publish.mjs', import.meta.url), 'utf8');
  assert.equal(src.match(/checkTrustAnchors\(/g)?.length, 2);
  assert.match(src, /runChecks\(\[\s*checkApiBase[\s\S]*?checkTrustAnchors\([\s\S]*?\], '\[publish\] Preflight:'\)/);
  assert.match(src, /runChecks\(\[\s*checkSkipLicenseOff\(packedLicense\),\s*checkTrustAnchors\(/);
});

test('trust anchors fail closed when the constants are missing or declared twice', () => {
  assert.equal(checkTrustAnchors('export const OTHER = 1;', TA_NOW).ok, false);
  assert.equal(checkTrustAnchors(taSource(TA_KEY, '2027-03-01T00:00:00Z') + taSource(TA_KEY, '2027-03-01T00:00:00Z'), TA_NOW).ok, false);
});
