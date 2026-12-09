import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPlanFieldIds, fetchPlanInfo, fetchSprint, listOpenSprints, setIssuePlan } from '../lib/jira-plan-client.mjs';

const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };
const SPRINT_SCHEMA = 'com.pyxis.greenhopper.jira:gh-sprint';
const TEAM_SCHEMA = 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team';
const TEAM_DOCS_SCHEMA = 'com.atlassian.teams:rm-teams-custom-field-team';
const OPTS = { env: ENV, apiVersion: 3 };

/** Answers each request from `route(url, method)`; a number is a bare status, anything else a 200 body. */
function routedFetcher(route) {
  const calls = [];
  const fetcher = async (url, opts = {}) => {
    const method = opts.method ?? 'GET';
    calls.push({ url, method, body: opts.body ? JSON.parse(opts.body) : undefined });
    const answer = route(url, method);
    const status = typeof answer === 'number' ? answer : 200;
    return { ok: status >= 200 && status < 300, status, json: async () => (typeof answer === 'number' ? {} : answer), headers: { get: () => null } };
  };
  return { fetcher, calls };
}
const fixed = (body, status = 200) => routedFetcher(() => (status === 200 ? body : status));

describe('fetchPlanFieldIds', () => {
  it('finds the Sprint field by its schema type and the Team field by its schema type', async () => {
    const { fetcher, calls } = fixed([
      { id: 'summary', name: 'Summary' },
      { id: 'customfield_10020', name: 'Sprint', schema: { custom: SPRINT_SCHEMA } },
      { id: 'customfield_10001', name: 'Team', schema: { type: 'team', custom: TEAM_SCHEMA } },
    ]);
    assert.deepEqual(await fetchPlanFieldIds({ ...OPTS, fetcher }), { sprintFieldId: 'customfield_10020', teamFieldId: 'customfield_10001' });
    assert.match(calls[0].url, /\/rest\/api\/3\/field$/);
  });

  it('finds a renamed Sprint field — the schema type outranks the display name', async () => {
    const { fetcher } = fixed([{ id: 'customfield_10500', name: 'Iteration', schema: { custom: SPRINT_SCHEMA } }]);
    assert.equal((await fetchPlanFieldIds({ ...OPTS, fetcher })).sprintFieldId, 'customfield_10500');
  });

  it('finds the Team field under the documented schema key too', async () => {
    const { fetcher } = fixed([{ id: 'customfield_10107', name: 'Squad', schema: { custom: TEAM_DOCS_SCHEMA } }]);
    assert.equal((await fetchPlanFieldIds({ ...OPTS, fetcher })).teamFieldId, 'customfield_10107');
  });

  it('finds the Team field by schema type "team" when the custom key is unknown', async () => {
    const { fetcher } = fixed([{ id: 'customfield_10300', name: 'Group', schema: { type: 'team', custom: 'com.example:future-team' } }]);
    assert.equal((await fetchPlanFieldIds({ ...OPTS, fetcher })).teamFieldId, 'customfield_10300');
  });

  it('never matches a look-alike field that is only NAMED "Team" — a team UUID must not land in it', async () => {
    const { fetcher } = fixed([
      { id: 'customfield_10400', name: 'Team', schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select' } },
      { id: 'customfield_10401', name: 'Team' },
    ]);
    assert.equal((await fetchPlanFieldIds({ ...OPTS, fetcher })).teamFieldId, null);
  });

  it('ignores a field whose id is not a real custom field id', async () => {
    const { fetcher } = fixed([{ id: 'sprint"; drop', name: 'Sprint', schema: { custom: SPRINT_SCHEMA } }]);
    assert.equal((await fetchPlanFieldIds({ ...OPTS, fetcher })).sprintFieldId, null);
  });

  it('matches the Sprint field by schema only — a field merely named "Sprint" would swallow a sprint id', async () => {
    const { fetcher } = fixed([{ id: 'customfield_10600', name: 'Sprint', schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' } }, { id: 'customfield_10601', name: 'Sprint' }]);
    assert.equal((await fetchPlanFieldIds({ ...OPTS, fetcher })).sprintFieldId, null);
  });

  it('refuses to choose between two Team fields — no write goes to a guess', async () => {
    const { fetcher } = fixed([
      { id: 'customfield_10001', name: 'Team', schema: { type: 'team', custom: TEAM_SCHEMA } },
      { id: 'customfield_10107', name: 'Squad', schema: { custom: TEAM_DOCS_SCHEMA } },
    ]);
    assert.equal((await fetchPlanFieldIds({ ...OPTS, fetcher })).teamFieldId, null);
  });

  it('returns nulls when the site has neither field', async () => {
    const { fetcher } = fixed([{ id: 'summary', name: 'Summary' }]);
    assert.deepEqual(await fetchPlanFieldIds({ ...OPTS, fetcher }), { sprintFieldId: null, teamFieldId: null });
  });

  it('returns nulls for a non-array body instead of throwing', async () => {
    const { fetcher } = fixed({ unexpected: true });
    assert.deepEqual(await fetchPlanFieldIds({ ...OPTS, fetcher }), { sprintFieldId: null, teamFieldId: null });
  });

  it('surfaces a non-OK response with its status', async () => {
    const { fetcher } = fixed(null, 403);
    await assert.rejects(() => fetchPlanFieldIds({ ...OPTS, fetcher }), (err) => err.status === 403);
  });
});

describe('fetchPlanInfo', () => {
  const FIELDS = { sprintFieldId: 'customfield_10020', teamFieldId: 'customfield_10001' };

  it('asks only for type, project and the two plan fields', async () => {
    const { fetcher, calls } = fixed({ key: 'PROJ-5', fields: { issuetype: { name: 'Task', subtask: false }, project: { key: 'PROJ' } } });
    await fetchPlanInfo('PROJ-5', { ...OPTS, ...FIELDS, fetcher });
    assert.match(calls[0].url, /\/rest\/api\/3\/issue\/PROJ-5\?fields=issuetype%2Cproject%2Ccustomfield_10020%2Ccustomfield_10001$/);
  });

  it('reads type, sub-task flag, project, sprints and team', async () => {
    const { fetcher } = fixed({
      key: 'PROJ-5',
      fields: {
        issuetype: { name: 'Task', subtask: false },
        project: { key: 'PROJ' },
        customfield_10020: [{ id: 1, name: 'Sprint 1', state: 'closed', boardId: 3 }, { id: 2, name: 'Sprint 2', state: 'active', boardId: 3 }],
        customfield_10001: { id: '36885b3c-1bf0-4f85-a357-c5b858c31de4', name: 'Platform', isVisible: true },
      },
    });
    assert.deepEqual(await fetchPlanInfo('PROJ-5', { ...OPTS, ...FIELDS, fetcher }), {
      key: 'PROJ-5',
      type: 'Task',
      isSubtask: false,
      projectKey: 'PROJ',
      sprints: [{ id: 1, name: 'Sprint 1', state: 'closed' }, { id: 2, name: 'Sprint 2', state: 'active' }],
      team: { id: '36885b3c-1bf0-4f85-a357-c5b858c31de4', name: 'Platform' },
    });
  });

  it('reports no sprints and no team for empty fields', async () => {
    const { fetcher } = fixed({ key: 'PROJ-5', fields: { issuetype: { name: 'Task' }, project: { key: 'PROJ' }, customfield_10020: null, customfield_10001: null } });
    const info = await fetchPlanInfo('PROJ-5', { ...OPTS, ...FIELDS, fetcher });
    assert.deepEqual(info.sprints, []);
    assert.equal(info.team, null);
  });

  it('flags a sub-task', async () => {
    const { fetcher } = fixed({ key: 'PROJ-6', fields: { issuetype: { name: 'Sub-task', subtask: true }, project: { key: 'PROJ' } } });
    assert.equal((await fetchPlanInfo('PROJ-6', { ...OPTS, ...FIELDS, fetcher })).isSubtask, true);
  });

  it('drops a sprint entry whose id is not a positive integer', async () => {
    const { fetcher } = fixed({ key: 'PROJ-5', fields: { issuetype: {}, project: { key: 'PROJ' }, customfield_10020: [{ id: '1; DROP', name: 'x', state: 'active' }, { id: 7, name: 'ok', state: 'future' }, null, 'junk'] } });
    assert.deepEqual((await fetchPlanInfo('PROJ-5', { ...OPTS, ...FIELDS, fetcher })).sprints, [{ id: 7, name: 'ok', state: 'future' }]);
  });

  it('accepts a bare string as the team id', async () => {
    const { fetcher } = fixed({ key: 'PROJ-5', fields: { issuetype: {}, project: { key: 'PROJ' }, customfield_10001: '36885b3c-1bf0-4f85-a357-c5b858c31de4' } });
    assert.deepEqual((await fetchPlanInfo('PROJ-5', { ...OPTS, ...FIELDS, fetcher })).team, { id: '36885b3c-1bf0-4f85-a357-c5b858c31de4', name: null });
  });

  it('skips a plan field the site does not have', async () => {
    const { fetcher, calls } = fixed({ key: 'PROJ-5', fields: { issuetype: {}, project: { key: 'PROJ' } } });
    const info = await fetchPlanInfo('PROJ-5', { ...OPTS, sprintFieldId: 'customfield_10020', teamFieldId: null, fetcher });
    assert.match(calls[0].url, /fields=issuetype%2Cproject%2Ccustomfield_10020$/);
    assert.equal(info.team, null);
  });

  it('url-encodes the ticket key', async () => {
    const { fetcher, calls } = fixed({ key: 'PROJ-5', fields: {} });
    await fetchPlanInfo('PROJ-5/../x', { ...OPTS, ...FIELDS, fetcher });
    assert.match(calls[0].url, /\/issue\/PROJ-5%2F\.\.%2Fx\?/);
  });
});

describe('fetchSprint', () => {
  it('reads one sprint by id from the agile API', async () => {
    const { fetcher, calls } = fixed({ id: 42, name: 'Sprint 42', state: 'future', originBoardId: 3, self: 'x' });
    assert.deepEqual(await fetchSprint(42, { ...OPTS, fetcher }), { id: 42, name: 'Sprint 42', state: 'future' });
    assert.match(calls[0].url, /\/rest\/agile\/1\.0\/sprint\/42$/);
  });

  it('surfaces a 404 with its status', async () => {
    const { fetcher } = fixed(null, 404);
    await assert.rejects(() => fetchSprint(999999, { ...OPTS, fetcher }), (err) => err.status === 404);
  });

  it('refuses an answer for a different sprint than the one asked for', async () => {
    const { fetcher } = fixed({ id: 43, name: 'Other', state: 'future' });
    await assert.rejects(() => fetchSprint(42, { ...OPTS, fetcher }), /unusable answer for sprint 42/);
  });

  for (const [label, body] of [['no state', { id: 42, name: 'x' }], ['an empty state', { id: 42, name: 'x', state: '' }], ['a non-object body', null]]) {
    it(`refuses an answer with ${label} — it must not pass as open`, async () => {
      const { fetcher } = fixed(body);
      await assert.rejects(() => fetchSprint(42, { ...OPTS, fetcher }), /unusable answer/);
    });
  }

  for (const bad of [0, -1, 1.5, '12', '1/../2', NaN, null, undefined]) {
    it(`refuses ${JSON.stringify(bad)} as a sprint id before any request`, async () => {
      const { fetcher, calls } = fixed({});
      await assert.rejects(() => fetchSprint(bad, { ...OPTS, fetcher }), /sprint id/i);
      assert.equal(calls.length, 0);
    });
  }
});

describe('listOpenSprints', () => {
  const board = (id, type = 'scrum') => ({ id, type });
  const sprint = (id, name, state = 'future') => ({ id, name, state, originBoardId: 1 });

  it('lists active and future sprints of every board of every project', async () => {
    const { fetcher, calls } = routedFetcher((url) => {
      if (url.includes('/board?')) return { values: [board(1), board(2)], isLast: true };
      if (url.includes('/board/1/sprint')) return { values: [sprint(10, 'A', 'active')], isLast: true };
      if (url.includes('/board/2/sprint')) return { values: [sprint(11, 'B')], isLast: true };
      return 404;
    });
    assert.deepEqual(await listOpenSprints(['PROJ'], { ...OPTS, fetcher }), [
      { id: 10, name: 'A', state: 'active', boardId: 1 },
      { id: 11, name: 'B', state: 'future', boardId: 2 },
    ]);
    assert.match(calls[0].url, /\/rest\/agile\/1\.0\/board\?projectKeyOrId=PROJ&maxResults=50&startAt=0$/);
    assert.match(calls[1].url, /\/board\/1\/sprint\?state=active%2Cfuture&maxResults=50&startAt=0$/);
  });

  it('skips a kanban board — it has no sprints and Jira answers 400 for it', async () => {
    const { fetcher, calls } = routedFetcher((url) => {
      if (url.includes('/board?')) return { values: [board(1, 'kanban')], isLast: true };
      return 400;
    });
    assert.deepEqual(await listOpenSprints(['PROJ'], { ...OPTS, fetcher }), []);
    assert.equal(calls.length, 1);
  });

  it('lists a sprint shared by two boards once', async () => {
    const { fetcher } = routedFetcher((url) => {
      if (url.includes('/board?')) return { values: [board(1), board(2)], isLast: true };
      return { values: [sprint(10, 'Shared')], isLast: true };
    });
    assert.equal((await listOpenSprints(['PROJ'], { ...OPTS, fetcher })).length, 1);
  });

  it('follows pagination to the last page', async () => {
    const { fetcher, calls } = routedFetcher((url) => {
      if (url.includes('/board?')) return { values: [board(1)], isLast: true };
      if (url.includes('startAt=0')) return { values: [sprint(10, 'A')], isLast: false };
      return { values: [sprint(11, 'B')], isLast: true };
    });
    assert.deepEqual((await listOpenSprints(['PROJ'], { ...OPTS, fetcher })).map(s => s.id), [10, 11]);
    assert.match(calls[2].url, /startAt=50$/);
  });

  it('stops paging at a hard cap even if the server never says last', async () => {
    const { fetcher, calls } = routedFetcher((url) => {
      if (url.includes('/board?')) return { values: [board(1)], isLast: true };
      return { values: [sprint(10, 'A')], isLast: false };
    });
    await listOpenSprints(['PROJ'], { ...OPTS, fetcher });
    assert.ok(calls.length <= 12, `made ${calls.length} requests`);
  });

  it('url-encodes the project key and drops entries with a bad id', async () => {
    const { fetcher, calls } = routedFetcher((url) => {
      if (url.includes('/board?')) return { values: [board(1)], isLast: true };
      return { values: [{ id: 'x', name: 'bad', state: 'active' }, sprint(10, 'ok')], isLast: true };
    });
    const out = await listOpenSprints(['A&B'], { ...OPTS, fetcher });
    assert.match(calls[0].url, /projectKeyOrId=A%26B&/);
    assert.deepEqual(out.map(s => s.id), [10]);
  });

  it('reads at most 20 boards of one project', async () => {
    const { fetcher, calls } = routedFetcher((url) => {
      if (url.includes('/board?')) return { values: Array.from({ length: 30 }, (_, i) => board(i + 1)), isLast: true };
      return { values: [], isLast: true };
    });
    await listOpenSprints(['PROJ'], { ...OPTS, fetcher });
    assert.equal(calls.filter(c => /\/board\/\d+\/sprint/.test(c.url)).length, 20);
  });

  it('returns an empty list for no project keys without a request', async () => {
    const { fetcher, calls } = fixed({});
    assert.deepEqual(await listOpenSprints([], { ...OPTS, fetcher }), []);
    assert.equal(calls.length, 0);
  });
});

describe('setIssuePlan', () => {
  const FIELDS = { sprintFieldId: 'customfield_10020', teamFieldId: 'customfield_10001' };
  const TEAM = '36885b3c-1bf0-4f85-a357-c5b858c31de4';

  it('sets sprint and team in one PUT to the issue', async () => {
    const { fetcher, calls } = fixed({});
    await setIssuePlan('PROJ-5', { sprintId: 42, teamId: TEAM }, { ...OPTS, ...FIELDS, fetcher });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'PUT');
    assert.match(calls[0].url, /\/rest\/api\/3\/issue\/PROJ-5$/);
    assert.deepEqual(calls[0].body, { fields: { customfield_10020: 42, customfield_10001: TEAM } });
  });

  it('sends only the field that was asked for', async () => {
    const { fetcher, calls } = fixed({});
    await setIssuePlan('PROJ-5', { sprintId: 42 }, { ...OPTS, ...FIELDS, fetcher });
    assert.deepEqual(calls[0].body, { fields: { customfield_10020: 42 } });
  });

  it('clears with null', async () => {
    const { fetcher, calls } = fixed({});
    await setIssuePlan('PROJ-5', { sprintId: null, teamId: null }, { ...OPTS, ...FIELDS, fetcher });
    assert.deepEqual(calls[0].body, { fields: { customfield_10020: null, customfield_10001: null } });
  });

  it('refuses to write a field this site does not have, without a request', async () => {
    const { fetcher, calls } = fixed({});
    await assert.rejects(() => setIssuePlan('PROJ-5', { teamId: TEAM }, { ...OPTS, sprintFieldId: 'customfield_10020', teamFieldId: null, fetcher }), /no "Team" field/);
    await assert.rejects(() => setIssuePlan('PROJ-5', { sprintId: 1 }, { ...OPTS, sprintFieldId: null, teamFieldId: 'customfield_10001', fetcher }), /no "Sprint" field/);
    assert.equal(calls.length, 0);
  });

  it('refuses an empty change', async () => {
    const { fetcher, calls } = fixed({});
    await assert.rejects(() => setIssuePlan('PROJ-5', {}, { ...OPTS, ...FIELDS, fetcher }), /nothing to set/i);
    assert.equal(calls.length, 0);
  });

  it('refuses a sprint id that is not a positive integer and a team id that is not a UUID', async () => {
    const { fetcher, calls } = fixed({});
    await assert.rejects(() => setIssuePlan('PROJ-5', { sprintId: '42' }, { ...OPTS, ...FIELDS, fetcher }), /sprint id/i);
    await assert.rejects(() => setIssuePlan('PROJ-5', { teamId: 'not-a-uuid' }, { ...OPTS, ...FIELDS, fetcher }), /team id/i);
    assert.equal(calls.length, 0);
  });

  it('surfaces Jira refusals with status and reason', async () => {
    const { fetcher } = fixed(null, 400);
    await assert.rejects(() => setIssuePlan('PROJ-5', { sprintId: 42 }, { ...OPTS, ...FIELDS, fetcher }), (err) => err.status === 400 && /setting the plan of PROJ-5/.test(err.message));
  });

  it('url-encodes the ticket key', async () => {
    const { fetcher, calls } = fixed({});
    await setIssuePlan('PROJ-5/../x', { sprintId: 1 }, { ...OPTS, ...FIELDS, fetcher });
    assert.match(calls[0].url, /\/issue\/PROJ-5%2F\.\.%2Fx$/);
  });
});
