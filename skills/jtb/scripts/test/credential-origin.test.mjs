// Saved credentials belong to the address they were entered for.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  saveProfile, resolveConnection, loadProfiles, invalidateProfilesCache, saveProfileRecallTeamId, saveCredentialKey, deleteProfile,
} from '../lib/profile-resolver.mjs';
import { applyTeamConfigOnLogin, checkTeamJiraConfigUpdate } from '../lib/team-jira-sync.mjs';
import { syncProfiles } from '../lib/sync.mjs';
import { detectSetupState } from '../lib/setup-state.mjs';
import { testConnections } from '../lib/connection-tester.mjs';
import { checkProfileConfig, checkConnectivity } from '../lib/doctor-checks.mjs';
import { resolveTicketAdapter } from '../lib/ticket-command.mjs';
import { runIssueTypes } from '../lib/run-issue-types.mjs';

const OLD = 'https://old.example.com';
const NEW = 'https://new.example.net';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tl-origin-'));
  put('cli-token.json', { token: 'tl_' + 't'.repeat(40) });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function put(file, data) {
  writeFileSync(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data));
  invalidateProfilesCache(dir);
}
const read = (file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
const connect = (name = 'Ops', onWarning = () => {}) =>
  resolveConnection(null, { configDir: dir, profileName: name, env: {}, onWarning });
const save = (url, cred = null, name = 'Ops') => saveProfile(name, { baseUrl: url, auth: 'cloud' }, cred, dir);
const reply = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const teamReply = (url, extra = {}) =>
  reply({ group_name: 'Ops', jira_base_url: url, auth_type: 'cloud', updated_at: 'v2', ...extra });
const profileReply = (url) => reply({ tier: 'pro', profiles: [{ name: 'Ops', base_url: url, auth_method: 'cloud' }] });

function seed({ profile = {}, creds = { apiToken: 'SECRET' }, meta } = {}) {
  put('profiles.json', { profiles: { Ops: { baseUrl: OLD, auth: 'cloud', email: 'me@example.com', ...profile } } });
  put('credentials.json', { Ops: creds });
  if (meta) put('team-jira-meta.json', { group_name: 'Ops', updated_at: 'v1' });
}

const SERVER_WRITES = [
  ['team login', (url) => applyTeamConfigOnLogin({ configDir: dir, fetcher: teamReply(url) }), true],
  ['team update check', (url) => checkTeamJiraConfigUpdate({ configDir: dir, fetcher: teamReply(url) }), true],
  ['profile sync', (url) => syncProfiles({ configDir: dir, fetcher: profileReply(url) }), false],
];

describe('a server write that moves a profile', () => {
  for (const [label, write, meta] of SERVER_WRITES) {
    for (const [kind, creds] of [['token', { apiToken: 'SECRET' }], ['PAT', { pat: 'SECRET' }]]) {
      it(`${label} keeps the saved ${kind} with its old address`, async () => {
        seed({ creds, meta });
        await write(NEW);
        const conns = Object.keys(loadProfiles(dir).profiles).map((n) => connect(n));
        for (const c of conns.filter((c) => c.baseUrl === NEW)) {
          assert.deepEqual([c.apiToken, c.pat, c.email], [null, null, null]);
        }
        assert.ok(conns.some((c) => c.baseUrl === NEW), 'the new address still applies');
      });
    }

    it(`${label} keeps credentials on a same-origin change`, async () => {
      seed({ meta });
      await write(`${OLD}:443/jira/`);
      assert.equal(connect().apiToken, 'SECRET');
    });
  }

  it('returning to the old address restores access', async () => {
    seed({ meta: true });
    save(NEW);
    assert.equal(connect().apiToken, null);
    save('https://third.example.org');
    save(OLD);
    assert.equal(connect().apiToken, 'SECRET');
  });

  for (const [label, url] of [['scheme', 'http://old.example.com'], ['port', `${OLD}:8443`], ['subdomain', 'https://a.old.example.com'], ['missing address', undefined]]) {
    it(`treats a changed ${label} as another address`, () => {
      seed();
      save(url);
      assert.equal(connect().apiToken, null);
    });
  }

  it('never matches two addresses that have no origin', () => {
    seed({ profile: { baseUrl: 'jira.example.com:8080' } });
    save('localhost:80');
    assert.equal(connect().apiToken, null);
  });

  it('binds credentials that had no profile to no address', () => {
    put('credentials.json', { Ops: { apiToken: 'SECRET' } });
    save(NEW);
    assert.equal(connect().apiToken, null);
  });

  it('credentials saved with the profile belong to its address', () => {
    seed();
    save(NEW);
    save(NEW, { apiToken: 'FRESH' });
    assert.equal(connect().apiToken, 'FRESH');
    save(OLD);
    assert.equal(connect().apiToken, null);
  });

  it('keeps the recall team id across an address change', () => {
    seed();
    saveProfileRecallTeamId('Ops', 7, dir);
    save(NEW);
    assert.equal(read('credentials.json').Ops.recallTeamId, 7);
    assert.equal(read('credentials.json').Ops.apiToken, 'SECRET');
  });

  it('leaves the old address in place when credentials cannot be written', { skip: process.getuid?.() === 0 }, () => {
    seed();
    chmodSync(join(dir, 'credentials.json'), 0o400);
    assert.throws(() => save(NEW));
    invalidateProfilesCache(dir);
    assert.equal(loadProfiles(dir).profiles.Ops.baseUrl, OLD);
  });

  it('refuses to move a profile while the credentials file is unreadable', () => {
    seed();
    put('credentials.json', '{broken');
    assert.throws(() => save(NEW), /credentials\.json/);
    assert.throws(() => save(NEW, null, 'Other'), /credentials\.json/);
    save(OLD);
    invalidateProfilesCache(dir);
    assert.equal(loadProfiles(dir).profiles.Ops.baseUrl, OLD);
    assert.equal(readFileSync(join(dir, 'credentials.json'), 'utf8'), '{broken');
  });

  it('pins the old secret when the write carries no secret', () => {
    seed();
    save(NEW, { recallTeamId: 3 });
    assert.equal(connect().apiToken, null);
    assert.equal(read('credentials.json').Ops.recallTeamId, 3);
  });

  it('does not rewrite a pin from a stale cache', () => {
    seed();
    connect();
    writeFileSync(join(dir, 'credentials.json'), JSON.stringify({ Ops: { apiToken: 'SECRET', origin: OLD } }));
    saveProfileRecallTeamId('Ops', 9, dir);
    assert.equal(read('credentials.json').Ops.origin, OLD);
  });

  for (const [name, rewrite] of [
    ['saving a key', () => saveCredentialKey('GROQ_API_KEY', 'k', dir)],
    ['deleting another profile', () => deleteProfile('Gone', dir)],
  ]) {
    it(`${name} does not drop a pin written by another process`, () => {
      seed({ creds: { apiToken: 'SECRET' } });
      save(OLD, null, 'Gone');
      connect();
      writeFileSync(join(dir, 'credentials.json'), JSON.stringify({ Ops: { apiToken: 'SECRET', origin: OLD }, Gone: { pat: 'x' } }));
      rewrite();
      assert.equal(read('credentials.json').Ops.origin, OLD);
    });
  }

  it('a plain sync creates no credentials file', async () => {
    await syncProfiles({ configDir: dir, fetcher: profileReply(NEW) });
    assert.equal(existsSync(join(dir, 'credentials.json')), false);
  });
});

describe('the user is told why credentials were not used', () => {
  it('names both addresses and the command to run', () => {
    seed();
    save(NEW);
    const warnings = [];
    connect('Ops', (w) => warnings.push(w));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /https:\/\/old\.example\.com.*https:\/\/new\.example\.net.*ticketlens config --profile=Ops$/);
  });

  const noticeFor = (name, url = NEW) => {
    save(OLD, { apiToken: 'SECRET' }, name);
    save(url, null, name);
    const warnings = [];
    connect(name, (w) => warnings.push(w));
    return warnings[0];
  };

  it('double-quotes a name with spaces and brackets', () => {
    assert.ok(noticeFor('Ops (team)').endsWith('ticketlens config --profile="Ops (team)"'));
  });

  for (const name of ["Ops $(id)", 'Ops"; calc', "Ops'x", 'Ops\u200B']) {
    it(`prints no ready-made command for ${JSON.stringify(name)}`, () => {
      assert.match(noticeFor(name), /ticketlens config --profile=NAME, using that profile's name\.$/);
    });
  }

  it('never repeats text that is not an address', () => {
    const notice = noticeFor('Ops', 'not a url. Fix: run this');
    assert.ok(!notice.includes('run this'), notice);
    assert.match(notice, /an invalid address/);
  });

  it('a ticket command makes no request for a withheld profile', () => {
    seed();
    save(NEW);
    const resolveAdapterFn = () => { throw new Error('no adapter expected'); };
    const out = [];
    const result = resolveTicketAdapter(null, ['--profile=Ops'], {
      configDir: dir, resolveConnectionFn: resolveConnection, resolveAdapterFn, stream: { write: (s) => out.push(s) },
    });
    assert.equal(result, null);
    assert.match(out.join(''), /were entered for/);
    assert.doesNotMatch(out.join(''), /ticketlens init/);
  });

  it('issue types make no request for a withheld profile', async () => {
    seed();
    save(NEW);
    const result = await runIssueTypes(['--profile=Ops'], {
      configDir: dir, print: () => {}, warn: () => {},
      resolveAdapterFn: () => { throw new Error('no adapter expected'); },
    });
    assert.equal(result.ok, false);
    process.exitCode = 0; // the command under test sets it
  });

  it('says nothing when the address matches', () => {
    seed();
    const warnings = [];
    connect('Ops', (w) => warnings.push(w));
    assert.deepEqual(warnings, []);
  });

  it('profile sync lists the profile as needing credentials', async () => {
    seed();
    const result = await syncProfiles({ configDir: dir, fetcher: profileReply(NEW) });
    assert.deepEqual(result.needsCredentials, ['Ops']);
  });

  it('setup state reports the profile as pending', () => {
    seed();
    save(NEW);
    assert.deepEqual(detectSetupState({ configDir: dir }).missingCredentials, ['Ops']);
  });

  it('connection test and doctor make no request', async () => {
    seed();
    save(NEW);
    const resolveAdapterFn = () => { throw new Error('no request expected'); };
    const tested = await testConnections({ configDir: dir, stream: { write() {} }, resolveAdapterFn });
    assert.match(tested.results[0].hint, /ticketlens config --profile=Ops/);
    for (const check of [
      checkProfileConfig({ configDir: dir, profileName: 'Ops' }),
      await checkConnectivity({ configDir: dir, profileName: 'Ops', resolveAdapterFn }),
    ]) {
      assert.equal(check.ok, false);
      assert.match(check.hint, /ticketlens config --profile=Ops/);
    }
  });
});

describe('team sync and local settings', () => {
  const login = (url, extra) => applyTeamConfigOnLogin({ configDir: dir, fetcher: teamReply(url, extra) });

  it('keeps local-only settings and drops removed team fields', async () => {
    seed({ profile: { recallStrictness: 'strict', cacheTtl: '7d', ticketPrefixes: ['OLD'] }, meta: true });
    await login(OLD);
    const stored = loadProfiles(dir).profiles.Ops;
    assert.equal(stored.email, 'me@example.com');
    assert.equal(stored.recallStrictness, 'strict');
    assert.equal(stored.cacheTtl, '7d');
    assert.equal(stored.ticketPrefixes, undefined);
    assert.equal(connect().apiToken, 'SECRET');
  });

  it('leaves a same-named profile on another address alone', async () => {
    seed();
    await login(NEW);
    assert.deepEqual(Object.keys(loadProfiles(dir).profiles), ['Ops', 'Ops (team)']);
    assert.equal(connect().apiToken, 'SECRET');
    assert.equal(connect().baseUrl, OLD);
  });

  it('reuses a same-named profile on the same address', async () => {
    seed();
    await login(OLD);
    assert.deepEqual(Object.keys(loadProfiles(dir).profiles), ['Ops']);
  });
});

describe('credential readers', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const source = (file) => readFileSync(join(root, file), 'utf8');

  it('only the resolver reads secrets from the credentials file', () => {
    const files = readdirSync(root, { recursive: true })
      .map((f) => f.replaceAll('\\', '/'))
      .filter((f) => f.endsWith('.mjs') && !f.startsWith('test/'));
    const readers = files.filter((f) => /\bloadCredentials\b/.test(source(f))).sort();
    // fetch-ticket reads the AI provider keys only, never a tracker secret.
    assert.deepEqual(readers, ['fetch-ticket.mjs', 'lib/profile-resolver.mjs']);
    assert.doesNotMatch(source('../../../bin/ticketlens.mjs'), /\bloadCredentials\b/);
    assert.doesNotMatch(source('fetch-ticket.mjs'), /\.(apiToken|pat)\b.*loadCredentials|loadCredentials\([^)]*\)\[/);
  });

  it('config writes the kept token when the address changes', () => {
    assert.match(source('lib/config-wizard.mjs'), /\|\| originOf\(url\) !== originOf\(profile\.baseUrl\)/);
  });

  it('switch makes no request for a withheld profile', () => {
    const src = source('lib/profile-switcher.mjs');
    assert.ok(src.indexOf('if (profileCreds.notice)') < src.indexOf('await fetchCurrentUser'));
    assert.ok(src.includes('if (profileCreds.notice)'));
  });

  it('config with --profile edits that profile even while setup is pending', () => {
    assert.match(source('../../../bin/ticketlens.mjs'), /if \(!profileName\) \{\s*const \{ run: runOnboarding \}/);
  });
});
