import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runWhy } from '../lib/why-command.mjs';
import { assembleWhy } from '../lib/why-assembler.mjs';
import { estimateTokens } from '../lib/budget-pruner.mjs';
import { writeNote } from '../lib/recall-vault.mjs';
import { writeBriefCache, briefCachePath } from '../lib/brief-cache.mjs';
import { makeRepo } from './helpers/git-repo.mjs';

let repo;
let configDir;

beforeEach(() => {
  repo = makeRepo();
  configDir = mkdtempSync(join(tmpdir(), 'tl-why-config-'));
  saveProfiles({ work: { baseUrl: 'https://test.atlassian.net', auth: 'server', ticketPrefixes: ['ABC'] } });
});
afterEach(() => {
  repo.remove();
  rmSync(configDir, { recursive: true, force: true });
});

function saveProfiles(profiles, creds = { work: { pat: 'test-token' } }) {
  writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({ profiles, default: Object.keys(profiles)[0] }));
  writeFileSync(join(configDir, 'credentials.json'), JSON.stringify(creds));
}

const jiraIssue = (key, extra = {}) => ({
  key,
  fields: {
    summary: `Summary of ${key}`, issuetype: { name: 'Bug' }, status: { name: 'Done' },
    description: `Why ${key} exists.`, comment: { comments: [] }, issuelinks: [], ...extra,
  },
});

function fakeTracker({ fail = [], issue = jiraIssue } = {}) {
  const urls = [];
  const fetcher = async (url) => {
    urls.push(String(url));
    const key = String(url).match(/issue\/([A-Z]+-\d+)/)?.[1];
    if (!key || fail.includes(key)) return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}), text: async () => '' };
    return { ok: true, status: 200, json: async () => issue(key), text: async () => '' };
  };
  return { urls, fetcher };
}

async function why(args, extra = {}) {
  let out = '';
  let err = '';
  const tracker = extra.tracker ?? fakeTracker();
  const result = await runWhy(args, {
    configDir, cwd: repo.dir, env: {}, fetcher: tracker.fetcher,
    print: (s) => { out += s; }, warn: (s) => { err += s; },
    isLicensed: () => true, readCliToken: () => null, ...extra.opts,
  });
  return { out, err, result, urls: tracker.urls };
}

describe('why command', () => {
  it('shows commits, ticket context and Recall notes for a file', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 init');
    writeNote({ title: 'Cart gotcha', ticketKeys: ['ABC-1'], author: 'dev', body: 'Empty carts differ.' }, { configDir });
    const { out, result } = await why(['a.txt']);
    assert.equal(result.ok, true);
    assert.match(out, /# Why: a\.txt/);
    assert.match(out, /ABC-1 init/);
    assert.match(out, /## ABC-1: Summary of ABC-1/);
    assert.match(out, /Why ABC-1 exists\./);
    assert.match(out, /Cart gotcha[\s\S]*Empty carts differ\./);
    assert.doesNotMatch(out, /dev\.one@example\.test/);
  });

  it('free tier stops before any git, network or vault work', async () => {
    let spawned = 0;
    const { out, err, urls } = await why(['a.txt'], { opts: { isLicensed: () => false, execFn: () => { spawned++; return { status: 1 }; } } });
    assert.equal(out, '');
    assert.match(err, /requires.*Pro/s);
    assert.equal(spawned, 0);
    assert.equal(urls.length, 0);
  });

  it('lists commits without a ticket key and counts uncommitted lines', async () => {
    repo.commit('a.txt', 'a\n', 'tidy up');
    writeFileSync(join(repo.dir, 'a.txt'), 'a\nb\n');
    const { out, urls } = await why(['a.txt']);
    assert.match(out, /tidy up.*no ticket key/);
    assert.match(out, /1 uncommitted line/);
    assert.equal(urls.length, 0);
  });

  it('takes the key from the merging branch when the commit has none', async () => {
    repo.commit('base.txt', 'x\n', 'init');
    repo.git('checkout', '-q', '-b', 'feature/abc-8-thing');
    repo.commit('a.txt', 'a\n', 'work');
    repo.git('checkout', '-q', 'main');
    repo.merge('feature/abc-8-thing', "Merge branch 'feature/abc-8-thing'");
    const { out } = await why(['a.txt']);
    assert.match(out, /## ABC-8:/);
  });

  it('never calls the tracker for an unconfigured prefix', async () => {
    repo.commit('a.txt', 'a\n', 'OTHER-3 and UTF-8 work');
    const { out, urls } = await why(['a.txt']);
    assert.equal(urls.length, 0);
    assert.match(out, /not fetched.*OTHER-3/);
  });

  it('caps commits and tickets, and says so', async () => {
    const lines = [];
    for (let i = 1; i <= 12; i++) {
      lines.push(`line ${i}`);
      repo.commit('a.txt', `${lines.join('\n')}\n`, `ABC-${i} step`);
    }
    const { out, urls } = await why(['a.txt']);
    assert.match(out, /2 more commits not shown/);
    assert.equal(new Set(urls.map(u => u.match(/ABC-\d+/)?.[0]).filter(Boolean)).size, 3);
    assert.match(out, /7 more tickets not fetched/);
  });

  it('keeps commits and notes when a ticket fetch fails', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 one');
    repo.commit('a.txt', 'a\nb\n', 'ABC-2 two');
    writeNote({ title: 'Old note', ticketKeys: ['ABC-1'], author: 'dev', body: 'Still here.' }, { configDir });
    const { out, result } = await why(['a.txt'], { tracker: fakeTracker({ fail: ['ABC-1'] }) });
    assert.equal(result.ok, true);
    assert.match(out, /## ABC-1\n[\s\S]*Could not fetch[\s\S]*Still here\./);
    assert.match(out, /## ABC-2: Summary of ABC-2/);
  });

  it('fetches the tickets concurrently, so slow trackers do not add up', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 one');
    repo.commit('a.txt', 'a\nb\n', 'ABC-2 two');
    let open = 0;
    let peak = 0;
    const base = fakeTracker();
    const fetcher = async (url) => {
      peak = Math.max(peak, ++open);
      await new Promise(r => setTimeout(r, 30));
      open--;
      return base.fetcher(url);
    };
    await why(['a.txt'], { tracker: { urls: base.urls, fetcher } });
    assert.ok(peak >= 2, `peak in flight: ${peak}`);
  });

  it('says when no credentials are configured', async () => {
    saveProfiles({ work: { baseUrl: 'https://test.atlassian.net', ticketPrefixes: ['ABC'] } }, {});
    repo.commit('a.txt', 'a\n', 'ABC-1 one');
    const { out, urls } = await why(['a.txt']);
    assert.equal(urls.length, 0);
    assert.match(out, /Could not fetch: no tracker credentials/);
  });

  it('stays within the token budget and states the cut', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 one');
    const issue = (key) => jiraIssue(key, { description: 'word '.repeat(20000) });
    const { out } = await why(['a.txt', '--budget=600'], { tracker: fakeTracker({ issue }) });
    assert.ok(estimateTokens(out) <= 600, `got ${estimateTokens(out)}`);
    assert.match(out, /truncated/);
  });

  it('sanitizes and redacts untrusted commit text', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 \u001b[31mred key AKIAIOSFODNN7EXAMPLE');
    repo.commit('a.txt', 'a\nb\n', 'two\u001b]0;title\u0007 things');
    const { out } = await why(['a.txt']);
    assert.doesNotMatch(out, /\u001b|\u0007/);
    assert.doesNotMatch(out, /AKIAIOSFODNN7EXAMPLE/);
    assert.match(out, /redacted/);
    assert.match(out, /## ABC-1:/);
  });

  it('stays fast on a commit subject built to stall the secret scanner', async () => {
    // Linux caps one argument at 128 KiB, so the message goes through a file.
    writeFileSync(join(repo.dir, 'msg'), 'eyJ'.repeat(60_000));
    writeFileSync(join(repo.dir, 'a.txt'), 'a\n');
    repo.git('add', 'a.txt');
    repo.git('commit', '-q', '-F', 'msg');
    const started = Date.now();
    const { out } = await why(['a.txt']);
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`);
    assert.match(out, /## Commits/);
  });

  it('a long list of unknown keys cannot push the commits out of the budget', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => `ZZZ-${i + 1}`).join(' ');
    repo.commit('a.txt', 'a\n', `ABC-1 one\n\n${many}`);
    const { out } = await why(['a.txt']);
    assert.match(out, /and 2990 more/);
    assert.match(out, /## Commits/);
    assert.match(out, /## ABC-1:/);
  });

  it('redacts a secret split by an invisible character', async () => {
    for (const [i, joiner] of ['\u2060', '\u200D', '\u200C', '\uFE0F', '\u2800', '\uE000', '\uFFFC', '\u0300', '\u20DD'].entries()) {
      repo.commit('a.txt', `v${i}\n`, `key AKIA${joiner}IOSFODNN7EXAMPLE`);
      const { out } = await why(['a.txt']);
      assert.doesNotMatch(out, /IOSFODNN7EXAMPLE/, `U+${joiner.codePointAt(0).toString(16)}`);
      assert.match(out, /redacted/);
    }
  });

  it('does not print part of a secret pushed past the scan window by invisible padding', async () => {
    repo.commit('a.txt', 'a\n', `${'\u2060'.repeat(1981)}AKIAIOSFODNN7EXAMPLE`);
    const { out } = await why(['a.txt']);
    assert.doesNotMatch(out, /AKIAIOSFODNN/);
  });

  it('uses a fresh brief cache without a network call, and never writes it', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 one');
    repo.commit('a.txt', 'a\nb\n', 'ABC-2 two');
    writeBriefCache('ABC-1', 'work', 1, { key: 'ABC-1', summary: 'Cached summary', comments: [] }, configDir);
    const before = readFileSync(briefCachePath('ABC-1', 'work', configDir), 'utf8');
    const { out, urls } = await why(['a.txt']);
    assert.match(out, /## ABC-1: Cached summary/);
    assert.ok(urls.every(u => !u.includes('ABC-1')));
    assert.equal(readFileSync(briefCachePath('ABC-1', 'work', configDir), 'utf8'), before);
    assert.equal(existsSync(briefCachePath('ABC-2', 'work', configDir)), false);
  });

  it('resolves GitHub refs only when the profile repo is this repo', async () => {
    saveProfiles({ gh: { baseUrl: 'https://github.com/acme/widgets' } }, { gh: { pat: 'test-token' } });
    repo.commit('a.txt', 'a\n', 'Fixes #7');
    repo.git('remote', 'add', 'origin', 'git@github.com:acme/other.git');
    const other = await why(['a.txt']);
    assert.equal(other.urls.length, 0);
    assert.match(other.out, /origin.*does not match/);
    repo.git('remote', 'set-url', 'origin', 'git@github.com:acme/widgets.git');
    const same = await why(['a.txt']);
    assert.ok(same.urls.some(u => u.endsWith('/repos/acme/widgets/issues/7')), same.urls.join());
  });

  it('never turns another tracker key into a GitHub issue number', async () => {
    saveProfiles({ gh: { baseUrl: 'https://github.com/acme/widgets' } }, { gh: { pat: 'test-token' } });
    repo.git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    repo.commit('a.txt', 'a\n', 'ABC-1 copied from elsewhere');
    const { urls, out } = await why(['a.txt']);
    assert.equal(urls.length, 0, urls.join());
    assert.match(out, /not a GitHub issue reference/);
  });

  it('keeps commit evidence when the GitHub profile address is malformed', async () => {
    saveProfiles({ gh: { baseUrl: 'https://github.com/only-owner' } }, { gh: { pat: 'test-token' } });
    repo.git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    repo.commit('a.txt', 'a\n', 'Fixes #7');
    const { out, result } = await why(['a.txt']);
    assert.equal(result.ok, true);
    assert.match(out, /Fixes #7/);
    assert.match(out, /must include owner and repo/);
  });

  it('says when a ticket did not fit the budget', () => {
    const commit = { sha: 'a'.repeat(40), time: 0, author: 'x'.repeat(40), summary: 'y'.repeat(120), lines: 1, keys: [] };
    const data = { path: 'a.txt', commits: Array(10).fill(commit), hiddenCommits: 0, uncommitted: 0, notices: [], tickets: [{ key: 'ABC-1', error: 'x', recall: null }] };
    const out = assembleWhy(data, { budget: 500 });
    assert.ok(estimateTokens(out) <= 500);
    assert.match(out, /1 ticket omitted for the budget: ABC-1/);
  });

  it('refreshes team notes once per run, not once per ticket', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 one');
    repo.commit('a.txt', 'a\nb\n', 'ABC-2 two');
    let pulls = 0;
    await why(['a.txt'], { opts: { readCliToken: () => 'tl_key', pullNotes: async () => { pulls++; throw new Error('offline'); } } });
    assert.equal(pulls, 1);
  });

  it('rejects bad input with ok:false and nothing on stdout', async () => {
    repo.commit('a.txt', 'a\n', 'ABC-1 one');
    for (const args of [[], ['nope.txt'], ['a.txt', '--budget=10'], ['a.txt', '--bogus'], ['a.txt', '--profile=nope'], ['a.txt:9'], ['a.txt', 'b.txt']]) {
      const { out, err, result } = await why(args);
      assert.equal(result.ok, false, args.join(' '));
      assert.equal(out, '', args.join(' '));
      assert.ok(err.length > 0, args.join(' '));
    }
  });
});
