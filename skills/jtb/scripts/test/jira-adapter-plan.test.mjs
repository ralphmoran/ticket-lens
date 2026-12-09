import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createJiraAdapter } from '../lib/adapters/jira-adapter.mjs';

const CLOUD = { baseUrl: 'https://example.atlassian.net', auth: 'cloud', email: 'u@example.com', apiToken: 'tok' };
const SERVER = { baseUrl: 'https://jira.example.com', auth: 'pat', pat: 'tok' };
const TEAM = '36885b3c-1bf0-4f85-a357-c5b858c31de4';
const FIELDS = [
  { id: 'customfield_10020', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
  { id: 'customfield_10001', name: 'Team', schema: { type: 'team', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team' } },
];
const ISSUE = { key: 'TEST-2', fields: { issuetype: { name: 'Task' }, project: { key: 'TEST' }, customfield_10020: [{ id: 5, name: 'S5', state: 'future' }], customfield_10001: { id: TEAM, name: 'Platform' } } };

function recordingFetcher({ fields = FIELDS, issue = ISSUE } = {}) {
  const calls = [];
  const fetcher = async (url, opts = {}) => {
    calls.push({ url, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : undefined });
    if (/\/field$/.test(url)) return { ok: true, status: 200, json: async () => fields };
    if (/\/agile\/1\.0\/sprint\/\d+$/.test(url)) return { ok: true, status: 200, json: async () => ({ id: 5, name: 'S5', state: 'future' }) };
    if (/\/agile\/1\.0\/board\?/.test(url)) return { ok: true, status: 200, json: async () => ({ values: [{ id: 1, type: 'scrum' }], isLast: true }) };
    if (/\/board\/1\/sprint/.test(url)) return { ok: true, status: 200, json: async () => ({ values: [{ id: 5, name: 'S5', state: 'future' }], isLast: true }) };
    if (opts.method === 'PUT') return { ok: true, status: 204 };
    return { ok: true, status: 200, json: async () => issue };
  };
  return { fetcher, calls };
}

describe('createJiraAdapter — plan (sprint and team)', () => {
  it('Cloud: supported, and says which of the two fields the site has', async () => {
    const { fetcher } = recordingFetcher();
    assert.deepEqual(await createJiraAdapter(CLOUD, { fetcher }).checkPlanSupport(), { supported: true, hasSprint: true, hasTeam: true });
  });

  it('Cloud: a site with only a Sprint field is supported for sprints only', async () => {
    const { fetcher } = recordingFetcher({ fields: [FIELDS[0]] });
    assert.deepEqual(await createJiraAdapter(CLOUD, { fetcher }).checkPlanSupport(), { supported: true, hasSprint: true, hasTeam: false });
  });

  it('Cloud: a site with neither field is refused with a reason', async () => {
    const { fetcher } = recordingFetcher({ fields: [] });
    const result = await createJiraAdapter(CLOUD, { fetcher }).checkPlanSupport();
    assert.equal(result.supported, false);
    assert.match(result.reason, /no Sprint or Team field/);
  });

  it('Server/DC: refused without any request — only Jira Cloud is supported', async () => {
    const { fetcher, calls } = recordingFetcher();
    const result = await createJiraAdapter(SERVER, { fetcher }).checkPlanSupport();
    assert.equal(result.supported, false);
    assert.match(result.reason, /Jira Cloud/);
    assert.equal(calls.length, 0);
  });

  it('getPlanInfo reads sprints and team using the looked-up field ids', async () => {
    const { fetcher, calls } = recordingFetcher();
    const info = await createJiraAdapter(CLOUD, { fetcher }).getPlanInfo('TEST-2');
    assert.deepEqual(info.sprints, [{ id: 5, name: 'S5', state: 'future' }]);
    assert.deepEqual(info.team, { id: TEAM, name: 'Platform' });
    assert.match(calls.find(c => /\/issue\//.test(c.url)).url, /customfield_10020%2Ccustomfield_10001/);
  });

  it('looks the fields up once and reuses them across reads and writes', async () => {
    const { fetcher, calls } = recordingFetcher();
    const adapter = createJiraAdapter(CLOUD, { fetcher });
    await adapter.getPlanInfo('TEST-2');
    await adapter.getPlanInfo('TEST-3');
    await adapter.setPlan('TEST-2', { sprintId: 5 });
    assert.equal(calls.filter(c => /\/field$/.test(c.url)).length, 1);
  });

  it('setPlan writes the named change and reports it executed', async () => {
    const { fetcher, calls } = recordingFetcher();
    const result = await createJiraAdapter(CLOUD, { fetcher }).setPlan('TEST-2', { sprintId: 5, teamId: TEAM });
    assert.deepEqual(result, { executed: true });
    assert.deepEqual(calls.find(c => c.method === 'PUT').body, { fields: { customfield_10020: 5, customfield_10001: TEAM } });
  });

  it('setPlan clears with null', async () => {
    const { fetcher, calls } = recordingFetcher();
    await createJiraAdapter(CLOUD, { fetcher }).setPlan('TEST-2', { sprintId: null });
    assert.deepEqual(calls.find(c => c.method === 'PUT').body, { fields: { customfield_10020: null } });
  });

  it('setPlan refuses a team change on a site without a Team field and sends nothing', async () => {
    const { fetcher, calls } = recordingFetcher({ fields: [FIELDS[0]] });
    await assert.rejects(() => createJiraAdapter(CLOUD, { fetcher }).setPlan('TEST-2', { teamId: TEAM }), /no "Team" field/);
    assert.equal(calls.some(c => c.method === 'PUT'), false);
  });

  it('getSprint reads one sprint by id', async () => {
    const { fetcher } = recordingFetcher();
    assert.deepEqual(await createJiraAdapter(CLOUD, { fetcher }).getSprint(5), { id: 5, name: 'S5', state: 'future' });
  });

  it('listOpenSprints lists the open sprints of the given projects', async () => {
    const { fetcher } = recordingFetcher();
    assert.deepEqual(await createJiraAdapter(CLOUD, { fetcher }).listOpenSprints(['TEST']), [{ id: 5, name: 'S5', state: 'future', boardId: 1 }]);
  });

  it('a failed field lookup is not remembered — the next call can succeed', async () => {
    let first = true;
    const fetcher = async (url) => {
      if (/\/field$/.test(url) && first) { first = false; return { ok: false, status: 503, json: async () => ({}) , headers: { get: () => null } }; }
      if (/\/field$/.test(url)) return { ok: true, status: 200, json: async () => FIELDS };
      return { ok: true, status: 200, json: async () => ISSUE };
    };
    const adapter = createJiraAdapter(CLOUD, { fetcher });
    await assert.rejects(() => adapter.getPlanInfo('TEST-2'), (err) => err.status === 503);
    assert.equal((await adapter.getPlanInfo('TEST-2')).key, 'TEST-2');
  });

  it('exposes the five plan methods the command looks for', () => {
    const adapter = createJiraAdapter(CLOUD, { fetcher: async () => ({}) });
    for (const name of ['checkPlanSupport', 'getPlanInfo', 'getSprint', 'listOpenSprints', 'setPlan']) {
      assert.equal(typeof adapter[name], 'function', name);
    }
  });
});
