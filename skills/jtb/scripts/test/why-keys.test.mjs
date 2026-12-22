import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractKeys, githubRepoMatches } from '../lib/why-keys.mjs';

const known = new Set(['ABC', 'ENG']);
const keys = (result) => result.keys.map(k => k.key);

describe('extractKeys', () => {
  it('returns configured-prefix keys and lists unknown ones without fetching', () => {
    const r = extractKeys('ABC-1: handle UTF-8 and CVE-2024-1111, see OTHER-5', { known });
    assert.deepEqual(keys(r), ['ABC-1']);
    assert.deepEqual(r.unknown, ['UTF-8', 'CVE-2024', 'OTHER-5']);
  });

  it('without configured prefixes, skips common non-ticket tokens', () => {
    const r = extractKeys('UTF-8 SHA-256 CVE-2024 RFC-7231 ISO-8601 XYZ-4', { known: new Set() });
    assert.deepEqual(keys(r), ['XYZ-4']);
    assert.deepEqual(r.unknown, []);
  });

  it('accepts a lowercase branch key only for a configured prefix', () => {
    assert.deepEqual(keys(extractKeys('dev/eng-12-title', { known, branch: true })), ['ENG-12']);
    assert.deepEqual(keys(extractKeys('dev/node-22-upgrade', { known, branch: true })), []);
    assert.deepEqual(keys(extractKeys('eng-12 in a message', { known })), []);
    assert.deepEqual(keys(extractKeys('fix-ABC-2-thing', { known, branch: true })), ['ABC-2']);
  });

  it('maps #N only for GitHub, preferring issue refs over the squash PR suffix', () => {
    const github = { prefix: 'GH' };
    assert.deepEqual(keys(extractKeys('fix: thing (#42)\n\nFixes #7', { known, github })), ['GH-7']);
    assert.deepEqual(extractKeys('fix: thing (#42)', { known, github }).keys, [{ key: 'GH-42', github: true, pr: true }]);
    assert.deepEqual(extractKeys('Merge pull request #9 from u/topic', { known, github }).keys, [{ key: 'GH-9', github: true, pr: true }]);
    assert.deepEqual(keys(extractKeys('fix: thing (#42) Fixes #7', { known })), []);
    assert.deepEqual(keys(extractKeys('colour &#123; and a/b#5', { known, github })), []);
  });
});

describe('squash suffix', () => {
  it('is read from the subject line only', () => {
    const [ref] = extractKeys('tidy\n\nsame as the earlier change (#12)', { known, github: { prefix: 'GH' } }).keys;
    assert.deepEqual(ref, { key: 'GH-12', github: true });
  });
});

describe('githubRepoMatches', () => {
  const base = 'https://github.com/Acme/Widgets';

  it('matches ssh and https forms of the same repository', () => {
    for (const remote of ['git@github.com:acme/widgets.git', 'https://github.com/acme/widgets', 'ssh://git@github.com/acme/widgets.git/']) {
      assert.equal(githubRepoMatches(base, remote), true, remote);
    }
  });

  it('stays fast on a hostile remote address', () => {
    const started = Date.now();
    assert.equal(githubRepoMatches(base, `github.com${':'.repeat(50_000)}`), false);
    assert.ok(Date.now() - started < 200, `took ${Date.now() - started}ms`);
  });

  it('refuses another repository, host or a missing remote', () => {
    for (const remote of ['git@github.com:acme/other.git', 'https://evilgithub.com/acme/widgets', 'https://gitlab.com/acme/widgets', null]) {
      assert.equal(githubRepoMatches(base, remote), false, String(remote));
    }
  });
});
