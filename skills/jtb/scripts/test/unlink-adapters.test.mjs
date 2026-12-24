import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createJiraAdapter } from '../lib/adapters/jira-adapter.mjs';
import { createLinearAdapter } from '../lib/adapters/linear-adapter.mjs';
import { createGitHubAdapter } from '../lib/adapters/github-adapter.mjs';
import { deleteIssueLink } from '../lib/jira-client.mjs';

const reply = (body, status = 200) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });

/** Records every request and answers with `route(url, options)`. */
function recorder(route) {
  const calls = [];
  const fetcher = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null });
    return route(String(url), options);
  };
  return { calls, fetcher };
}

const JIRA = { baseUrl: 'https://x.atlassian.net', auth: 'cloud', email: 'a@b.c', apiToken: 't', allowPrivateIp: true };
const TYPES = { issueLinkTypes: [
  { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' },
] };
const issue = (key) => ({ key, fields: { summary: 's' } });
const link = (id, name, side, key) => ({ id, type: TYPES.issueLinkTypes.find((t) => t.name === name), [side]: issue(key) });

describe('jira listLinks / removeLink', () => {
  const route = (url) => (url.includes('issueLinkType') ? reply(TYPES) : reply({ key: 'PROJ-1', fields: { issuelinks: [
    link('10', 'Blocks', 'outwardIssue', 'PROJ-2'),
    link('11', 'Blocks', 'inwardIssue', 'PROJ-2'),
    link('12', 'Relates', 'inwardIssue', 'PROJ-2'),
    link('13', 'Blocks', 'outwardIssue', 'PROJ-3'),
  ] } }));

  it('returns only this pair, with direction, symmetry and Jira wording', async () => {
    const { fetcher } = recorder(route);
    const { links } = await createJiraAdapter(JIRA, { fetcher }).listLinks('PROJ-1', 'PROJ-2');
    assert.deepEqual(links, [
      { id: '10', type: 'Blocks', forward: true, symmetric: false, sentence: 'PROJ-1 blocks PROJ-2' },
      { id: '11', type: 'Blocks', forward: false, symmetric: false, sentence: 'PROJ-1 is blocked by PROJ-2' },
      { id: '12', type: 'Relates', forward: false, symmetric: true, sentence: 'PROJ-1 relates to PROJ-2' },
    ]);
  });

  it('deletes by link id', async () => {
    const { calls, fetcher } = recorder(() => reply(null, 204));
    await createJiraAdapter(JIRA, { fetcher }).removeLink('PROJ-1', 'PROJ-2', { id: '10' });
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), ['DELETE https://x.atlassian.net/rest/api/3/issueLink/10']);
  });

  it('uses api v2 on Server/DC', async () => {
    const { calls, fetcher } = recorder(() => reply(null, 204));
    await createJiraAdapter({ baseUrl: 'https://j.example.com', pat: 'p', allowPrivateIp: true }, { fetcher }).removeLink('PROJ-1', 'PROJ-2', { id: '10' });
    assert.match(calls[0].url, /\/rest\/api\/2\/issueLink\/10$/);
  });

  it('refuses a link id that is not a number, without a request', async () => {
    for (const id of ['../issue/PROJ-1', '', null, '10?x=1']) {
      const { calls, fetcher } = recorder(() => reply(null, 204));
      await assert.rejects(deleteIssueLink(id, { env: { JIRA_BASE_URL: JIRA.baseUrl, JIRA_PAT: 'p' }, fetcher, allowPrivateIp: true }), /link id/);
      assert.equal(calls.length, 0);
    }
  });

  it('throws with the status when Jira refuses', async () => {
    const { fetcher } = recorder(() => reply({ errorMessages: ['nope'] }, 404));
    await assert.rejects(createJiraAdapter(JIRA, { fetcher }).removeLink('PROJ-1', 'PROJ-2', { id: '10' }), (err) => err.status === 404);
  });
});

const LINEAR = { baseUrl: 'https://linear.app', apiToken: 'lin_x' };
const UUID = '11111111-1111-4111-8111-111111111111';
const page = (nodes, hasNextPage = false) => ({ nodes, pageInfo: { hasNextPage } });
const linearIssue = (relations, inverse, more = false) => reply({ data: { issue: { relations: page(relations, more), inverseRelations: page(inverse) } } });

describe('linear listLinks / removeLink', () => {
  it('reads both directions with issue(id:), keeping only this pair', async () => {
    const { calls, fetcher } = recorder(() => linearIssue(
      [{ id: 'r1', type: 'blocks', relatedIssue: { identifier: 'ENG-2' } }, { id: 'r2', type: 'blocks', relatedIssue: { identifier: 'ENG-3' } }],
      [{ id: 'r3', type: 'related', issue: { identifier: 'ENG-2' } }, { id: 'r4', type: 'duplicate', issue: { identifier: 'ENG-2' } }],
    ));
    const result = await createLinearAdapter(LINEAR, { fetcher }).listLinks('ENG-1', 'ENG-2');
    assert.deepEqual(result.links.map((l) => [l.id, l.type, l.forward, l.symmetric, l.sentence]), [
      ['r1', 'blocks', true, false, 'ENG-1 blocks ENG-2'],
      ['r3', 'related', false, true, 'ENG-2 is related to ENG-1'],
      ['r4', 'duplicate', false, false, 'ENG-2 is a duplicate of ENG-1'],
    ]);
    assert.match(result.links[2].note, /unmerge/);
    assert.equal(result.truncated, false);
    assert.match(calls[0].body.query, /issue\(id: \$id\)/);
    assert.doesNotMatch(calls[0].body.query, /identifier: \{ eq/);
  });

  it('flags a truncated page', async () => {
    const { fetcher } = recorder(() => linearIssue([], [], true));
    assert.equal((await createLinearAdapter(LINEAR, { fetcher }).listLinks('ENG-1', 'ENG-2')).truncated, true);
  });

  it('deletes the relation by id', async () => {
    const { calls, fetcher } = recorder(() => reply({ data: { issueRelationDelete: { success: true } } }));
    await createLinearAdapter(LINEAR, { fetcher }).removeLink('ENG-1', 'ENG-2', { id: UUID });
    assert.match(calls[0].body.query, /issueRelationDelete\(id: \$id\)/);
    assert.deepEqual(calls[0].body.variables, { id: UUID });
  });

  it('refuses a relation id that is not a UUID, without a request', async () => {
    const { calls, fetcher } = recorder(() => reply({}));
    await assert.rejects(createLinearAdapter(LINEAR, { fetcher }).removeLink('ENG-1', 'ENG-2', { id: 'r1' }), /relation id/);
    assert.equal(calls.length, 0);
  });

  it('throws on success:false', async () => {
    const { fetcher } = recorder(() => reply({ data: { issueRelationDelete: { success: false } } }));
    await assert.rejects(createLinearAdapter(LINEAR, { fetcher }).removeLink('ENG-1', 'ENG-2', { id: UUID }), /success:false/);
  });
});

const GITHUB = { baseUrl: 'https://github.com/acme/widget', apiToken: 't', ticketPrefixes: ['WGT'] };
const node = (id, state, stateReason, duplicateOfNumber, repo = 'acme/widget') => ({
  id, state, stateReason,
  duplicateOf: duplicateOfNumber ? { id: `N${duplicateOfNumber}`, number: duplicateOfNumber, repository: { nameWithOwner: repo } } : null,
});
const graph = (source, target) => reply({ data: { repository: { source, target } } });
const github = (route) => { const r = recorder(route); return { ...r, adapter: createGitHubAdapter(GITHUB, { fetcher: r.fetcher }) }; };

describe('github listLinks / removeLink', () => {
  it('finds a duplicate mark on the source only when it points at the target in this repo', async () => {
    for (const [source, expected] of [
      [node('A', 'CLOSED', 'DUPLICATE', 2), 1],
      [node('A', 'CLOSED', 'DUPLICATE', 3), 0],
      [node('A', 'CLOSED', 'DUPLICATE', 2, 'other/repo'), 0],
      [node('A', 'CLOSED', 'DUPLICATE', null), 0],
    ]) {
      const { adapter } = github(() => graph(source, node('B', 'OPEN', null, null)));
      assert.equal((await adapter.listLinks('WGT-1', 'WGT-2')).links.length, expected);
    }
  });

  it('reports a mark stored the other way round as not forward', async () => {
    const { adapter } = github(() => graph(node('A', 'OPEN', null, null), node('B', 'CLOSED', 'DUPLICATE', 1)));
    const { links } = await adapter.listLinks('WGT-1', 'WGT-2');
    assert.deepEqual(links.map((l) => [l.type, l.forward, l.sentence]), [['duplicate', false, 'WGT-2 is marked as a duplicate of WGT-1']]);
  });

  async function remove(source, route = () => reply({ data: { unmarkIssueAsDuplicate: { clientMutationId: null } } })) {
    const { adapter, calls } = github((url, options) => {
      if (String(options.body ?? '').includes('query(')) return graph(source, node('B', 'OPEN', null, null));
      return route(url, options);
    });
    const [found] = (await adapter.listLinks('WGT-1', 'WGT-2')).links;
    calls.length = 0;
    return { result: await adapter.removeLink('WGT-1', 'WGT-2', found), calls, found };
  }

  it('unmarks then reopens an issue closed as a duplicate of the target', async () => {
    const { result, calls, found } = await remove(node('A', 'CLOSED', 'DUPLICATE', 2));
    assert.match(found.note, /reopens WGT-1/i);
    assert.match(calls[0].body.query, /unmarkIssueAsDuplicate/);
    assert.deepEqual(calls[0].body.variables, { duplicateId: 'A', canonicalId: 'N2' });
    assert.equal(calls[1].method, 'PATCH');
    assert.match(calls[1].url, /repos\/acme\/widget\/issues\/1$/);
    assert.deepEqual(calls[1].body, { state: 'open', state_reason: 'reopened' });
    assert.equal(result.reopened, true);
  });

  it('leaves an issue open or closed for another reason as it is', async () => {
    for (const source of [node('A', 'OPEN', null, 2), node('A', 'CLOSED', 'COMPLETED', 2)]) {
      const { result, calls } = await remove(source);
      assert.equal(calls.length, 1);
      assert.ok(!result.reopened);
    }
  });

  it('reports a failed reopen as partial', async () => {
    const { result } = await remove(node('A', 'CLOSED', 'DUPLICATE', 2), (url, options) => (
      options.method === 'PATCH' ? reply({}, 403) : reply({ data: { unmarkIssueAsDuplicate: { clientMutationId: null } } })
    ));
    assert.match(result.partial, /WGT-1 was not confirmed reopened/);
  });

  it('throws on a GraphQL error and never reopens', async () => {
    await assert.rejects(
      remove(node('A', 'CLOSED', 'DUPLICATE', 2), () => reply({ errors: [{ message: 'Resource not accessible' }] })),
      /Resource not accessible/,
    );
  });

  it('refuses keys with different prefixes, which would reach an issue the user did not name', async () => {
    const { adapter, calls } = github(() => reply({}));
    await assert.rejects(adapter.listLinks('WGT-1', 'ABC-2'), (err) => err.status === 400 && /prefix/.test(err.message));
    assert.equal(calls.length, 0);
  });

  it('flags a GraphQL rate limit as one', async () => {
    const { adapter } = github(() => reply({ errors: [{ type: 'RATE_LIMITED', message: 'slow down' }] }));
    await assert.rejects(adapter.listLinks('WGT-1', 'WGT-2'), (err) => Boolean(err.rateLimit));
  });
});
