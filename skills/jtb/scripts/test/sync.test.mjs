import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';

import { syncProfiles, serverToCliProfile, profileNeedsCredentials, getApiBase, reportSyncResult, checkTeamMembershipUpdate } from '../lib/sync.mjs';
import { saveCliToken, saveCliTokenTier, readCliTokenTier } from '../lib/cli-auth.mjs';
import { loadTeams, saveTeams } from '../lib/profile-resolver.mjs';
import { makeSigner, licenseClaims, sha256Hex, trustOf } from './helpers/token-fixture.mjs';

function mockStream() {
  const chunks = [];
  const s = new Writable({ write(chunk, _enc, cb) { chunks.push(chunk.toString()); cb(); } });
  s.isTTY = false;
  s.output = () => chunks.join('');
  return s;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

let _seq = 0;
function makeTmpDir(prefix) {
  const dir = join(tmpdir(), `tl-sync-test-${prefix}-${Date.now()}-${++_seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function fakeRes(status, body) {
  const bodyStr = JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => JSON.parse(bodyStr),
  };
}

function readProfiles(dir) {
  const p = join(dir, 'profiles.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

function writeCredentials(dir, creds) {
  writeFileSync(join(dir, 'credentials.json'), JSON.stringify(creds, null, 2), 'utf8');
}

const JIRA_PROFILE = {
  name: 'work',
  tracker_type: 'jira',
  base_url: 'https://acme.atlassian.net',
  auth_method: 'cloud',
  email: 'me@acme.com',
  ticket_prefixes: ['PROJ', 'OPS'],
  project_paths: ['/code/acme'],
  triage_statuses: ['In Progress'],
};

const GITHUB_PROFILE = {
  name: 'oss',
  tracker_type: 'github',
  base_url: 'https://github.com/acme/repo',
  auth_method: 'github',
  email: null,
  ticket_prefixes: ['GH'],
  project_paths: null,
  triage_statuses: null,
};

// ── Unit: serverToCliProfile ──────────────────────────────────────────────────

describe('serverToCliProfile', () => {
  it('maps Jira profile fields to CLI camelCase', () => {
    const { name, profileData } = serverToCliProfile(JIRA_PROFILE);
    assert.equal(name, 'work');
    assert.equal(profileData.baseUrl, 'https://acme.atlassian.net');
    assert.equal(profileData.auth, 'cloud');
    assert.equal(profileData.email, 'me@acme.com');
    assert.deepEqual(profileData.ticketPrefixes, ['PROJ', 'OPS']);
    assert.deepEqual(profileData.projectPaths, ['/code/acme']);
    assert.deepEqual(profileData.triageStatuses, ['In Progress']);
  });

  it('maps GitHub profile and omits null arrays', () => {
    const { name, profileData } = serverToCliProfile(GITHUB_PROFILE);
    assert.equal(name, 'oss');
    assert.equal(profileData.baseUrl, 'https://github.com/acme/repo');
    assert.equal(profileData.auth, 'github');
    assert.equal('email' in profileData, false);
    assert.deepEqual(profileData.ticketPrefixes, ['GH']);
    assert.equal('projectPaths' in profileData, false);
    assert.equal('triageStatuses' in profileData, false);
  });

  it('omits empty optional fields', () => {
    const { profileData } = serverToCliProfile({
      name: 'bare', tracker_type: 'jira', base_url: 'https://x.atlassian.net',
      auth_method: 'cloud', email: null, ticket_prefixes: [], project_paths: null, triage_statuses: null,
    });
    assert.equal('email' in profileData, false);
    assert.equal('ticketPrefixes' in profileData, false);
    assert.equal('projectPaths' in profileData, false);
    assert.equal('triageStatuses' in profileData, false);
  });

  it('maps attention_rules to attentionRules when present', () => {
    const { profileData } = serverToCliProfile({
      ...JIRA_PROFILE,
      attention_rules: [{ match: { priority: 'Highest' }, action: 'force-urgent', reason: 'P1' }],
    });
    assert.deepEqual(profileData.attentionRules, [
      { match: { priority: 'Highest' }, action: 'force-urgent', reason: 'P1' },
    ]);
  });

  it('omits attentionRules when attention_rules is absent or empty', () => {
    const { profileData: withoutField } = serverToCliProfile(JIRA_PROFILE);
    assert.equal('attentionRules' in withoutField, false);

    const { profileData: withEmpty } = serverToCliProfile({ ...JIRA_PROFILE, attention_rules: [] });
    assert.equal('attentionRules' in withEmpty, false);

    const { profileData: withNull } = serverToCliProfile({ ...JIRA_PROFILE, attention_rules: null });
    assert.equal('attentionRules' in withNull, false);
  });
});

// ── Unit: profileNeedsCredentials ────────────────────────────────────────────

describe('profileNeedsCredentials', () => {
  it('returns true when creds is null', () => {
    assert.equal(profileNeedsCredentials({ auth: 'cloud' }, null), true);
  });

  it('returns true when creds object exists but apiToken missing (cloud)', () => {
    assert.equal(profileNeedsCredentials({ auth: 'cloud' }, {}), true);
  });

  it('returns false when apiToken present (cloud)', () => {
    assert.equal(profileNeedsCredentials({ auth: 'cloud' }, { apiToken: 'sk-xxx' }), false);
  });

  it('returns true when pat missing (pat auth)', () => {
    assert.equal(profileNeedsCredentials({ auth: 'pat' }, { apiToken: 'x' }), true);
  });

  it('returns false when pat present', () => {
    assert.equal(profileNeedsCredentials({ auth: 'pat' }, { pat: 'xxx' }), false);
  });

  it('returns false when apiToken present (github)', () => {
    assert.equal(profileNeedsCredentials({ auth: 'github' }, { apiToken: 'ghp_xxx' }), false);
  });
});

// ── Integration: syncProfiles ─────────────────────────────────────────────────

describe('syncProfiles', () => {
  let dir;
  beforeEach(() => {
    dir = makeTmpDir('sync');
    saveCliToken('tl_' + 'x'.repeat(40), dir);
  });
  after(() => { try { rmSync(dir, { recursive: true }); } catch {} });

  it('returns error:no-token when no token file exists', async () => {
    const emptyDir = makeTmpDir('no-token');
    try {
      const result = await syncProfiles({ configDir: emptyDir });
      assert.equal(result.error, 'no-token');
    } finally {
      rmSync(emptyDir, { recursive: true });
    }
  });

  it('returns error:unauthorized on 401', async () => {
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(401, { error: 'Unauthorized' }),
    });
    assert.equal(result.error, 'unauthorized');
  });

  it('returns error:http-500 on server error', async () => {
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(500, {}),
    });
    assert.equal(result.error, 'http-500');
  });

  it('returns error:timeout on network timeout', async () => {
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; },
    });
    assert.equal(result.error, 'timeout');
  });

  it('returns empty arrays when server returns no profiles', async () => {
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [] }),
    });
    assert.deepEqual(result, { added: [], updated: [], unchanged: [], needsCredentials: [] });
  });

  it('adds new profiles and marks needsCredentials when no local creds', async () => {
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    assert.deepEqual(result.added, ['work']);
    assert.deepEqual(result.updated, []);
    assert.deepEqual(result.unchanged, []);
    assert.deepEqual(result.needsCredentials, ['work']);
  });

  it('marks profile as NOT needing credentials when creds exist', async () => {
    writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ profiles: { work: { baseUrl: JIRA_PROFILE.base_url } } }));
    writeCredentials(dir, { work: { apiToken: 'sk-xxx' } });
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    assert.deepEqual(result.needsCredentials, []);
  });

  it('asks again for credentials that had no profile', async () => {
    writeCredentials(dir, { work: { apiToken: 'sk-xxx' } });
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    assert.deepEqual(result.needsCredentials, ['work']);
  });

  it('writes profile shape to profiles.json', async () => {
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    const saved = readProfiles(dir);
    assert.equal(saved.profiles.work.baseUrl, 'https://acme.atlassian.net');
    assert.equal(saved.profiles.work.auth, 'cloud');
    assert.equal(saved.profiles.work.email, 'me@acme.com');
    assert.deepEqual(saved.profiles.work.ticketPrefixes, ['PROJ', 'OPS']);
  });

  it('does NOT write credentials.json when syncing', async () => {
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    assert.equal(existsSync(join(dir, 'credentials.json')), false);
  });

  it('preserves existing credentials when profile is updated', async () => {
    writeCredentials(dir, { work: { apiToken: 'existing-token' } });
    // First sync — add
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    // Second sync — different email → updated
    const modified = { ...JIRA_PROFILE, email: 'new@acme.com' };
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [modified] }),
    });
    // Credentials must survive both syncs
    const creds = JSON.parse(readFileSync(join(dir, 'credentials.json'), 'utf8'));
    assert.equal(creds.work.apiToken, 'existing-token');
  });

  it('reports updated when server profile differs from local', async () => {
    // First sync
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    // Second sync with changed base_url
    const modified = { ...JIRA_PROFILE, base_url: 'https://new.atlassian.net' };
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [modified] }),
    });
    assert.deepEqual(result.updated, ['work']);
    assert.deepEqual(result.added, []);
  });

  it('reports unchanged when profile matches local', async () => {
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE] }),
    });
    assert.deepEqual(result.unchanged, ['work']);
    assert.deepEqual(result.added, []);
    assert.deepEqual(result.updated, []);
  });

  it('handles multiple profiles in one sync', async () => {
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [JIRA_PROFILE, GITHUB_PROFILE] }),
    });
    assert.deepEqual(result.added.sort(), ['oss', 'work']);
    assert.deepEqual(result.needsCredentials.sort(), ['oss', 'work']);
  });

  it('sends Bearer token in Authorization header', async () => {
    let capturedAuth;
    await syncProfiles({
      configDir: dir,
      fetcher: async (url, opts) => {
        capturedAuth = opts?.headers?.Authorization;
        return fakeRes(200, { profiles: [] });
      },
    });
    assert.ok(capturedAuth?.startsWith('Bearer tl_'));
  });

  it('persists the teams array from the response to profiles.json as a side effect', async () => {
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [], teams: [{ id: 1, name: "Team Manager's Team", role: 'member' }] }),
    });
    assert.deepEqual(loadTeams(dir), [{ id: 1, name: "Team Manager's Team", role: 'member' }]);
  });

  it('does not change the returned result shape when teams are present (side effect only)', async () => {
    const result = await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [], teams: [{ id: 1, name: 'X', role: 'owner' }] }),
    });
    assert.deepEqual(result, { added: [], updated: [], unchanged: [], needsCredentials: [] });
  });

  it('persists an empty teams array when the response omits teams', async () => {
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [] }),
    });
    assert.deepEqual(loadTeams(dir), []);
  });

  it('stores the server-signed tier token so the tier survives the legacy cutoff', async () => {
    const s = makeSigner();
    const tierToken = s.sign(licenseClaims('unused', { tier: 'team', typ: 'tier', sub: sha256Hex('tl_test_token'), days: 7 }));
    saveCliToken('tl_test_token', dir);
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [], tier: 'team', tierToken }),
    });
    assert.equal(readCliTokenTier(dir, trustOf(s, { legacyUntilMs: Date.now() - 1000 })), 'team');
  });

  it('a response without a tier token leaves nothing to trust after the cutoff', async () => {
    const s = makeSigner();
    saveCliToken('tl_test_token', dir);
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [], tier: 'team' }),
    });
    assert.equal(readCliTokenTier(dir, trustOf(s, { legacyUntilMs: Date.now() - 1000 })), null);
  });

  it('saves the server-asserted tier locally so readCliTokenTier reflects it', async () => {
    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [], tier: 'team' }),
    });
    assert.equal(readCliTokenTier(dir), 'team');
  });

  it('downgrades a stale locally-elevated tier to free when the response omits tier — server wins, no exception for entitlement', async () => {
    saveCliTokenTier('team', dir);
    assert.equal(readCliTokenTier(dir), 'team', 'sanity: tier was elevated before sync');

    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [] }),
    });

    assert.equal(readCliTokenTier(dir), 'free');
  });

  it('downgrades a stale locally-elevated tier to free when tier is present but not a string', async () => {
    saveCliTokenTier('team', dir);

    await syncProfiles({
      configDir: dir,
      fetcher: async () => fakeRes(200, { profiles: [], tier: null }),
    });

    assert.equal(readCliTokenTier(dir), 'free');
  });

  it('getApiBase returns TICKETLENS_API_URL when set', () => {
    const orig = process.env.TICKETLENS_API_URL;
    process.env.TICKETLENS_API_URL = 'http://ticketlens.test';
    assert.equal(getApiBase(), 'http://ticketlens.test');
    if (orig === undefined) delete process.env.TICKETLENS_API_URL;
    else process.env.TICKETLENS_API_URL = orig;
  });
});

describe('checkTeamMembershipUpdate', () => {
  let dir;
  beforeEach(() => {
    dir = makeTmpDir('membership');
    saveCliToken('tl_' + 'x'.repeat(40), dir);
  });
  after(() => { try { rmSync(dir, { recursive: true }); } catch {} });

  it('returns updated:false when there is no cliToken', async () => {
    const emptyDir = makeTmpDir('no-token-membership');
    try {
      const result = await checkTeamMembershipUpdate({ configDir: emptyDir });
      assert.equal(result.updated, false);
    } finally {
      rmSync(emptyDir, { recursive: true });
    }
  });

  it('returns updated:false and does not write when the remote list matches the local one', async () => {
    saveTeams([{ id: 1, name: 'Existing Team', role: 'member' }], dir);
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, { teams: [{ id: 1, name: 'Existing Team', role: 'member' }] }),
    });
    assert.equal(result.updated, false);
  });

  it('a rename-only change (same id, new name) refreshes the local cache even though it is not a membership add/remove', async () => {
    saveTeams([{ id: 1, name: 'Old Name', role: 'member' }], dir);
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, { teams: [{ id: 1, name: 'New Name', role: 'member' }] }),
    });

    assert.equal(result.updated, false, 'a rename is not a membership add/remove, so no banner');
    assert.deepEqual(loadTeams(dir), [{ id: 1, name: 'New Name', role: 'member' }], 'but the stale name must not be left behind');
  });

  it('detects a newly added team, saves it locally, and returns a banner naming it', async () => {
    saveTeams([{ id: 11, name: "Rafael's Team", role: 'owner' }], dir);
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, {
        teams: [{ id: 11, name: "Rafael's Team", role: 'owner' }, { id: 1, name: "Team Manager's Team", role: 'member' }],
      }),
    });

    assert.equal(result.updated, true);
    assert.match(result.banner, /Team Manager's Team/);
    assert.match(result.banner, /set-team/);
    assert.deepEqual(loadTeams(dir), [{ id: 11, name: "Rafael's Team", role: 'owner' }, { id: 1, name: "Team Manager's Team", role: 'member' }]);
  });

  it('detects a removed team, saves the new list, and returns a banner naming it', async () => {
    saveTeams([{ id: 11, name: "Rafael's Team", role: 'owner' }, { id: 1, name: "Team Manager's Team", role: 'member' }], dir);
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, { teams: [{ id: 11, name: "Rafael's Team", role: 'owner' }] }),
    });

    assert.equal(result.updated, true);
    assert.match(result.banner, /Team Manager's Team/);
    assert.deepEqual(loadTeams(dir), [{ id: 11, name: "Rafael's Team", role: 'owner' }]);
  });

  it('returns updated:false on a network error, never throws', async () => {
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => { throw new Error('down'); },
    });
    assert.equal(result.updated, false);
  });

  it('returns updated:false on a non-ok response', async () => {
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(401, {}),
    });
    assert.equal(result.updated, false);
  });

  it('sanitizes a malicious team name before it ever reaches the banner text, not just before it is persisted', async () => {
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, { teams: [{ id: 1, name: 'Evil\x1b[2J\x1b]0;pwned\x07Team', role: 'member' }] }),
    });
    assert.equal(result.updated, true);
    assert.ok(!result.banner.includes('\x1b'));
    assert.ok(!result.banner.includes('\x07'));
  });

  it('refreshes the signed tier from the same payload it already fetches — shrinks exposure below the grace period for anyone who ever runs fetch', async () => {
    const result = await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, { teams: [], tier: 'team' }),
    });
    assert.equal(result.updated, false, 'no membership drift — tier refresh is a side effect, not a banner-worthy change');
    assert.equal(readCliTokenTier(dir), 'team');
  });

  it('membership refresh also stores the signed tier token', async () => {
    const s = makeSigner();
    const tierToken = s.sign(licenseClaims('unused', { tier: 'team', typ: 'tier', sub: sha256Hex('tl_' + 'x'.repeat(40)), days: 7 }));
    await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, { teams: [], tier: 'team', tierToken }),
    });
    assert.equal(readCliTokenTier(dir, trustOf(s, { legacyUntilMs: Date.now() - 1000 })), 'team');
  });

  it('downgrades a stale locally-elevated tier to free when the response omits tier', async () => {
    saveCliTokenTier('team', dir);

    await checkTeamMembershipUpdate({
      configDir: dir,
      fetcher: async () => fakeRes(200, { teams: [] }),
    });

    assert.equal(readCliTokenTier(dir), 'free');
  });
});

describe('reportSyncResult', () => {
  it('reports no-token as a login prompt', () => {
    const stream = mockStream();
    reportSyncResult({ error: 'no-token' }, { stream });
    assert.match(stream.output(), /Not logged in.*ticketlens login/s);
  });

  it('reports unauthorized as a re-authenticate prompt', () => {
    const stream = mockStream();
    reportSyncResult({ error: 'unauthorized' }, { stream });
    assert.match(stream.output(), /Token expired or revoked.*ticketlens login/s);
  });

  it('reports a generic error verbatim', () => {
    const stream = mockStream();
    reportSyncResult({ error: 'http-500' }, { stream });
    assert.match(stream.output(), /Sync failed: http-500/);
  });

  it('reports zero profiles distinctly from a real sync', () => {
    const stream = mockStream();
    reportSyncResult({ added: [], updated: [], unchanged: [], needsCredentials: [] }, { stream });
    assert.match(stream.output(), /Sync complete — no profiles on console yet\./);
  });

  it('lists added, updated, and unchanged profile names', () => {
    const stream = mockStream();
    reportSyncResult({ added: ['acme'], updated: ['globex'], unchanged: ['initech'], needsCredentials: [] }, { stream });
    const out = stream.output();
    assert.match(out, /1 added: acme/);
    assert.match(out, /1 updated: globex/);
    assert.match(out, /1 unchanged/);
  });

  it('flags profiles that still need credentials', () => {
    const stream = mockStream();
    reportSyncResult({ added: ['acme'], updated: [], unchanged: [], needsCredentials: ['acme'] }, { stream });
    assert.match(stream.output(), /need credentials.*ticketlens config --profile=acme/s);
  });
});
