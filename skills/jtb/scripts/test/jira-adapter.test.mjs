import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createJiraAdapter } from '../lib/adapters/jira-adapter.mjs';
import { createGitHubAdapter } from '../lib/adapters/github-adapter.mjs';
import { createLinearAdapter } from '../lib/adapters/linear-adapter.mjs';

const CONN = {
  baseUrl: 'https://jira.example.com',
  auth: 'pat',
  pat: 'tok',
};

const privateLookup = async () => [{ address: '10.61.20.32', family: 4 }];

function jsonFetcher(body = {}) {
  return async () => ({ ok: true, status: 200, json: async () => body });
}

describe('createJiraAdapter — allowPrivateIp threading (VPN-gated on-prem Jira trust exception)', () => {
  it('threads conn.allowPrivateIp into fetchCurrentUser', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher({ accountId: 'x' }) });
    await assert.doesNotReject(() => adapter.fetchCurrentUser({ lookup: privateLookup }));
  });

  it('threads conn.allowPrivateIp into fetchTicket', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, {
      fetcher: jsonFetcher({ key: 'TEST-1', fields: { summary: 'x', status: { name: 'Open' }, issuetype: { name: 'Bug' } } }),
    });
    await assert.doesNotReject(() => adapter.fetchTicket('TEST-1', { lookup: privateLookup }));
  });

  it('threads conn.allowPrivateIp into searchTickets', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher({ issues: [] }) });
    await assert.doesNotReject(() => adapter.searchTickets('project = TEST', { lookup: privateLookup }));
  });

  it('threads conn.allowPrivateIp into fetchStatuses', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher([]) });
    await assert.doesNotReject(() => adapter.fetchStatuses({ lookup: privateLookup }));
  });

  it('still blocks a private-IP-resolving host by default when conn.allowPrivateIp is unset (regression)', async () => {
    const adapter = createJiraAdapter({ ...CONN }, { fetcher: jsonFetcher({ accountId: 'x' }) });
    await assert.rejects(() => adapter.fetchCurrentUser({ lookup: privateLookup }), /blocked address/);
  });

  it('threads conn.allowPrivateIp into addComment', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher({ id: '10', self: 'x' }) });
    await assert.doesNotReject(() => adapter.addComment('TEST-1', 'hi', { lookup: privateLookup }));
  });

  it('threads conn.allowPrivateIp into getTransitions', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher({ transitions: [] }) });
    await assert.doesNotReject(() => adapter.getTransitions('TEST-1', { lookup: privateLookup }));
  });

  it('threads conn.allowPrivateIp into transition', async () => {
    let calls = 0;
    const fetcher = async (_url, opts) => {
      calls += 1;
      if (calls === 1) return { ok: true, status: 200, json: async () => ({ transitions: [{ id: '5', name: 'Done', to: { name: 'Done' } }] }) };
      return { ok: true, status: 204, json: async () => ({}) };
    };
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher });
    await assert.doesNotReject(() => adapter.transition('TEST-1', 'Done', { lookup: privateLookup }));
  });
});

describe('createJiraAdapter — addComment', () => {
  it('delegates to postComment with the bound env/apiVersion', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, opts }; return { ok: true, status: 200, json: async () => ({ id: '99', self: 'https://jira.example.com/rest/api/2/issue/10/comment/99' }) }; };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.addComment('TEST-1', 'a plain comment');
    assert.match(captured.url, /\/issue\/TEST-1\/comment$/);
    assert.equal(result.id, '99');
  });

  it('returns a browsable /browse/{key}?focusedCommentId= url, not Jira\'s internal rest/api self-link (M-1)', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ id: '99', self: 'https://jira.example.com/rest/api/2/issue/10/comment/99' }) });
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.addComment('TEST-1', 'a plain comment');
    assert.equal(result.url, 'https://jira.example.com/browse/TEST-1?focusedCommentId=99');
  });
});

describe('createJiraAdapter — logWork', () => {
  const ENTRY = { timeSpentSeconds: 5400, started: '2026-09-18T10:00:00.000+0000', comment: 'Fixed login' };

  it('delegates to postWorklog with the bound env, PAT auth, and v2 plain-string comment for Server/DC', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, opts, body: JSON.parse(opts.body) }; return { ok: true, status: 201, json: async () => ({ id: '77', timeSpent: '1h 30m' }) }; };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.logWork('TEST-1', ENTRY);
    assert.match(captured.url, /\/rest\/api\/2\/issue\/TEST-1\/worklog$/);
    assert.equal(captured.opts.headers.Authorization, 'Bearer tok');
    assert.equal(captured.body.comment, 'Fixed login');
    assert.equal(result.id, '77');
  });

  it('sends an ADF comment for a Cloud connection (apiVersion 3)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, body: JSON.parse(opts.body) }; return { ok: true, status: 201, json: async () => ({ id: '78' }) }; };
    const adapter = createJiraAdapter({ baseUrl: 'https://x.atlassian.net', auth: 'cloud', email: 'a@b.c', apiToken: 't' }, { fetcher });
    await adapter.logWork('TEST-1', ENTRY);
    assert.match(captured.url, /\/rest\/api\/3\/issue\/TEST-1\/worklog$/);
    assert.equal(captured.body.comment.type, 'doc');
  });

  it('threads conn.allowPrivateIp into logWork', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher({ id: '79' }) });
    await assert.doesNotReject(() => adapter.logWork('TEST-1', ENTRY, { lookup: privateLookup }));
  });

  it('still blocks a private-IP-resolving host by default (regression)', async () => {
    const adapter = createJiraAdapter({ ...CONN }, { fetcher: jsonFetcher({ id: '79' }) });
    await assert.rejects(() => adapter.logWork('TEST-1', ENTRY, { lookup: privateLookup }), /blocked address/);
  });
});

describe('createJiraAdapter — listWorklogs (#75)', () => {
  const page = { startAt: 0, maxResults: 100, total: 1, worklogs: [{ id: '5', author: { name: 'ana', displayName: 'Ana' }, started: '2026-12-07T12:00:00.000+0000', timeSpentSeconds: 600, comment: 'x' }] };

  it('reads through getWorklogs with the bound env, PAT auth, and v2 for Server/DC', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, opts }; return { ok: true, status: 200, headers: { get: () => null }, json: async () => page }; };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const { entries } = await adapter.listWorklogs('TEST-1');
    assert.match(captured.url, /\/rest\/api\/2\/issue\/TEST-1\/worklog\?/);
    assert.equal(captured.opts.method, 'GET');
    assert.equal(captured.opts.headers.Authorization, 'Bearer tok');
    assert.equal(entries[0].authorLogin, 'ana');
  });

  it('uses v3 and the range parameters for a Cloud connection', async () => {
    let captured;
    const fetcher = async (url) => { captured = url; return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ...page, worklogs: [] , total: 0 }) }; };
    const adapter = createJiraAdapter({ baseUrl: 'https://x.atlassian.net', auth: 'cloud', email: 'a@b.c', apiToken: 't' }, { fetcher });
    await adapter.listWorklogs('TEST-1', { startedAfter: 1000 });
    assert.match(captured, /\/rest\/api\/3\/issue\/TEST-1\/worklog\?/);
    assert.equal(new URL(captured).searchParams.get('startedAfter'), '1000');
  });

  it('threads conn.allowPrivateIp, and still blocks a private-IP host by default', async () => {
    const allowed = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher(page) });
    await assert.doesNotReject(() => allowed.listWorklogs('TEST-1', {}, { lookup: privateLookup }));
    const blocked = createJiraAdapter({ ...CONN }, { fetcher: jsonFetcher(page) });
    await assert.rejects(() => blocked.listWorklogs('TEST-1', {}, { lookup: privateLookup }), /blocked address/);
  });

  it('GitHub and Linear adapters have no listWorklogs, so a caller can refuse them', () => {
    assert.equal(createGitHubAdapter({ baseUrl: 'https://github.com/acme/app', apiToken: 't' }).listWorklogs, undefined);
    assert.equal(createLinearAdapter({ baseUrl: 'https://linear.app/acme', apiToken: 'k' }).listWorklogs, undefined);
  });
});

describe('createJiraAdapter — getTransitions', () => {
  it('returns the normalized transitions list', async () => {
    const adapter = createJiraAdapter(CONN, { fetcher: jsonFetcher({ transitions: [{ id: '11', name: 'Start', to: { name: 'In Progress' } }] }) });
    const options = await adapter.getTransitions('TEST-1');
    assert.deepEqual(options, [{ id: '11', name: 'Start', to: 'In Progress' }]);
  });
});

describe('createJiraAdapter — transition', () => {
  it('resolves target by name against fresh discovery, then executes', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, method: opts.method ?? 'GET', body: opts.body });
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ transitions: [{ id: '21', name: 'Close Issue', to: { name: 'Closed' } }] }) };
      return { ok: true, status: 204, json: async () => ({}) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.transition('TEST-1', 'closed');
    assert.equal(result.executed, true);
    assert.equal(result.to, 'Closed');
    assert.equal(calls.length, 2);
    assert.deepEqual(JSON.parse(calls[1].body), { transition: { id: '21' } });
  });

  it('returns executed:false with options when target does not match any current transition', async () => {
    const adapter = createJiraAdapter(CONN, { fetcher: jsonFetcher({ transitions: [{ id: '21', name: 'Close Issue', to: { name: 'Closed' } }] }) });
    const result = await adapter.transition('TEST-1', 'nonexistent-status');
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'not-found');
    assert.equal(result.options.length, 1);
  });

  it('never POSTs when the target does not resolve (no accidental mutation on bad input)', async () => {
    let postCalled = false;
    const fetcher = async (_url, opts) => {
      if (opts.method === 'POST') postCalled = true;
      return { ok: true, status: 200, json: async () => ({ transitions: [{ id: '21', name: 'Close Issue', to: { name: 'Closed' } }] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.transition('TEST-1', 'nope');
    assert.equal(postCalled, false);
  });
});

describe('createJiraAdapter — assignToSelf', () => {
  it('uses accountId for Cloud (apiVersion 3)', async () => {
    let captured;
    const fetcher = async (url, opts) => {
      captured = { url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : undefined };
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ accountId: 'acc-1', name: null, displayName: 'Alice', emailAddress: 'a@x.com' }) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    const result = await adapter.assignToSelf('TEST-1');
    assert.deepEqual(captured.body, { accountId: 'acc-1' });
    assert.match(captured.url, /\/assignee$/);
    assert.equal(result.assignee, 'Alice');
  });

  it('uses name for Server/DC (apiVersion 2)', async () => {
    let captured;
    const fetcher = async (url, opts) => {
      captured = { body: opts.body ? JSON.parse(opts.body) : undefined };
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ accountId: null, name: 'jdoe', displayName: 'John Doe', emailAddress: null }) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.assignToSelf('TEST-1');
    assert.deepEqual(captured.body, { name: 'jdoe' });
  });

  it('refuses to assign when accountId is null on Cloud (apiVersion 3) — never sends a null identity that Jira would treat as unassign', async () => {
    let putCalled = false;
    const fetcher = async (_url, opts) => {
      if (opts.method === 'PUT') putCalled = true;
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ accountId: null, name: null, displayName: 'Alice', emailAddress: null }) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    await assert.rejects(() => adapter.assignToSelf('TEST-1'), /accountId/);
    assert.equal(putCalled, false);
  });

  it('refuses to assign when name is null on Server/DC (apiVersion 2) — never sends a null identity that Jira would treat as unassign', async () => {
    let putCalled = false;
    const fetcher = async (_url, opts) => {
      if (opts.method === 'PUT') putCalled = true;
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ accountId: null, name: null, displayName: 'Alice', emailAddress: null }) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.assignToSelf('TEST-1'), /name/);
    assert.equal(putCalled, false);
  });

  it('threads conn.allowPrivateIp into assignToSelf', async () => {
    const fetcher = async (_url, opts) => {
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ accountId: null, name: 'jdoe' }) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher });
    await assert.doesNotReject(() => adapter.assignToSelf('TEST-1', { lookup: privateLookup }));
  });
});

describe('createJiraAdapter — searchAssignableUsers / assignToUser (ROADMAP 61 + 65)', () => {
  it('searchAssignableUsers returns {accountId, name, displayName} candidates on Cloud', async () => {
    const fetcher = jsonFetcher([{ accountId: 'acc-1', displayName: 'Jane Dev', name: null }]);
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    const result = await adapter.searchAssignableUsers('TEST-1', 'jane');
    assert.deepEqual(result, [{ accountId: 'acc-1', name: null, displayName: 'Jane Dev' }]);
  });

  it('searchAssignableUsers returns {accountId, name, displayName} candidates on Server/DC (ROADMAP 65)', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => [{ accountId: null, displayName: 'John Doe', name: 'jdoe' }] };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.searchAssignableUsers('TEST-1', 'jane');
    assert.deepEqual(result, [{ accountId: null, name: 'jdoe', displayName: 'John Doe' }]);
    assert.match(capturedUrl, /\/rest\/api\/2\/user\/assignable\/search/);
  });

  it('searchAssignableUsers falls back to name, then accountId, when displayName is missing', async () => {
    const fetcher = jsonFetcher([{ accountId: 'acc-1', displayName: null, name: 'jdoe' }]);
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    const result = await adapter.searchAssignableUsers('TEST-1', 'jane');
    assert.equal(result[0].displayName, 'jdoe');
  });

  it('assignToUser PUTs {accountId} to the assignee endpoint on Cloud', async () => {
    let captured;
    const fetcher = async (url, opts) => {
      captured = { url, body: JSON.parse(opts.body) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    await adapter.assignToUser('TEST-1', { accountId: 'acc-1', name: null, displayName: 'Jane Dev' });
    assert.deepEqual(captured.body, { accountId: 'acc-1' });
    assert.match(captured.url, /\/assignee$/);
  });

  it('assignToUser PUTs {name} to the assignee endpoint on Server/DC (ROADMAP 65)', async () => {
    let captured;
    const fetcher = async (url, opts) => {
      captured = { url, body: JSON.parse(opts.body) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.assignToUser('TEST-1', { accountId: null, name: 'jdoe', displayName: 'John Doe' });
    assert.deepEqual(captured.body, { name: 'jdoe' });
    assert.match(captured.url, /\/assignee$/);
  });

  it('assignToUser refuses when the apiVersion-matching field is null on Cloud — never sends a null identity', async () => {
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher: jsonFetcher({}) });
    await assert.rejects(() => adapter.assignToUser('TEST-1', { accountId: null, name: 'jdoe', displayName: 'x' }), /accountId/);
  });

  it('assignToUser refuses when the apiVersion-matching field is null on Server/DC — never sends a null identity', async () => {
    const adapter = createJiraAdapter(CONN, { fetcher: jsonFetcher({}) });
    await assert.rejects(() => adapter.assignToUser('TEST-1', { accountId: 'acc-1', name: null, displayName: 'x' }), /name/);
  });

  it('threads conn.allowPrivateIp into searchAssignableUsers', async () => {
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud', allowPrivateIp: true }, { fetcher: jsonFetcher([]) });
    await assert.doesNotReject(() => adapter.searchAssignableUsers('TEST-1', 'jane', { lookup: privateLookup }));
  });
});

describe('findCandidates — duplicate-detection candidate search', () => {
  it('scopes the JQL to the ticket key\'s project and excludes the source key itself', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issues: [] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.findCandidates('login button broken', 'TEST-42');
    const jql = decodeURIComponent(new URL(capturedUrl).searchParams.get('jql'));
    assert.match(jql, /project = "TEST"/);
    assert.match(jql, /key != "TEST-42"/);
  });

  it('requests description (scoring needs it) and labels (it extends the default list, so it must not drop them — ROADMAP 81 adversarial check)', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issues: [] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.findCandidates('login button broken', 'TEST-42');
    const fields = new URL(capturedUrl).searchParams.get('fields').split(',');
    assert.ok(fields.includes('description'));
    assert.ok(fields.includes('labels'));
  });

  it('ORs tokenized terms together instead of one long phrase — Jira\'s text ~ operator stops matching past ~40-70 chars of literal phrase', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issues: [] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.findCandidates('login button broken', 'TEST-42');
    const jql = decodeURIComponent(new URL(capturedUrl).searchParams.get('jql'));
    assert.match(jql, /text ~ "login"/);
    assert.match(jql, /text ~ "button"/);
    assert.match(jql, /text ~ "broken"/);
    assert.match(jql, / OR /, 'terms must be ORed, not concatenated into one phrase clause');
  });

  it('caps the number of OR-ed terms so a long description cannot blow past URL/proxy length limits or JQL complexity', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issues: [] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const longText = Array.from({ length: 30 }, (_, i) => `uniqueword${i}`).join(' ');
    await adapter.findCandidates(longText, 'TEST-1');
    const jql = decodeURIComponent(new URL(capturedUrl).searchParams.get('jql'));
    const termCount = [...jql.matchAll(/text ~ "/g)].length;
    assert.ok(termCount <= 8, `expected at most 8 OR-ed terms, got ${termCount}`);
  });

  it('requests the description field so duplicate-scorer.mjs can score on summary+description, not summary-only', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issues: [] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.findCandidates('login button broken', 'TEST-1');
    const fields = new URL(capturedUrl).searchParams.get('fields');
    assert.ok(fields.includes('description'), `expected fields to include description, got: ${fields}`);
  });

  it('tokenizes search-text terms, so a crafted title has no quote/paren characters left to break out with', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issues: [] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.findCandidates('a" OR project = "OTHER', 'TEST-1');
    const jql = decodeURIComponent(new URL(capturedUrl).searchParams.get('jql'));
    // tokenize() strips every non-letter/digit character before a term ever
    // reaches the query, so a crafted title has nothing left to break out with —
    // this is a property of tokenize(), covered directly in duplicate-scorer.test.mjs.
    assert.doesNotMatch(jql, /"OTHER/, 'no term-derived text may contain a bare, unescaped double quote');
  });

  it('escapes double quotes in sourceKey — the one findCandidates input that is NOT tokenize()-sanitized — so it cannot break out of the JQL string literal', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issues: [] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.findCandidates('login', 'TEST-1" OR project = "OTHER');
    const jql = decodeURIComponent(new URL(capturedUrl).searchParams.get('jql'));
    assert.match(jql, /key != "TEST-1\\" OR project = \\"OTHER"/, 'sourceKey must be escaped before being embedded in the key != "..." clause');
    assert.doesNotMatch(jql, /key != "TEST-1" OR project = "OTHER"/, 'an unescaped sourceKey would let a crafted key inject additional JQL clauses');
  });

  it('returns an empty array without a network call when the text has no meaningful tokens', async () => {
    let called = false;
    const fetcher = async () => { called = true; return { ok: true, status: 200, json: async () => ({ issues: [] }) }; };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const results = await adapter.findCandidates('a an the', 'TEST-1');
    assert.deepEqual(results, []);
    assert.equal(called, false);
  });

  it('normalizes returned issues to the standard ticket shape', async () => {
    const fetcher = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ issues: [{ key: 'TEST-7', fields: { summary: 'Login broken', status: { name: 'Open' }, issuetype: { name: 'Bug' } } }] }),
    });
    const adapter = createJiraAdapter(CONN, { fetcher });
    const results = await adapter.findCandidates('login', 'TEST-1');
    assert.equal(results[0].key, 'TEST-7');
    assert.equal(results[0].summary, 'Login broken');
  });

  it('threads conn.allowPrivateIp into findCandidates', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher({ issues: [] }) });
    await assert.doesNotReject(() => adapter.findCandidates('login', 'TEST-1', { lookup: privateLookup }));
  });

  it('rejects a sourceKey with no hyphen instead of silently deriving a wrong/empty project scope', async () => {
    const adapter = createJiraAdapter(CONN, { fetcher: jsonFetcher({ issues: [] }) });
    await assert.rejects(() => adapter.findCandidates('login', 'NOHYPHEN'), /project/);
  });
});

describe('createJiraAdapter — getLinkTypes', () => {
  it('returns name+inward+outward per type — bare names hid which phrase applies to which end, the root cause of backlog #31\'s recurring direction-inversion reports', async () => {
    const adapter = createJiraAdapter(CONN, {
      fetcher: jsonFetcher({
        issueLinkTypes: [
          { id: '1000', name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
          { id: '1010', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        ],
      }),
    });
    const types = await adapter.getLinkTypes();
    assert.deepEqual(types, [
      { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
      { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
    ]);
  });

  it('threads conn.allowPrivateIp into getLinkTypes', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: jsonFetcher({ issueLinkTypes: [] }) });
    await assert.doesNotReject(() => adapter.getLinkTypes({ lookup: privateLookup }));
  });
});

describe('createJiraAdapter — linkTo', () => {
  it('resolves the type name against a fresh live list, then POSTs targetKey as outwardIssue / sourceKey as inwardIssue — verified live against real Jira Cloud (backlog #31): sending source-as-outward, the documented-looking convention, actually produces the INVERSE real relationship', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, method: opts.method, body: opts.body });
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ issueLinkTypes: [{ id: '1000', name: 'Duplicate', inward: 'Duplicated by', outward: 'Duplicates' }] }) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.linkTo('TEST-1', 'TEST-2', 'duplicate');
    assert.equal(calls.length, 2);
    assert.deepEqual(JSON.parse(calls[1].body), { type: { name: 'Duplicate' }, outwardIssue: { key: 'TEST-2' }, inwardIssue: { key: 'TEST-1' } });
    assert.match(calls[1].url, /\/issueLink$/);
    assert.deepEqual(result, { executed: true });
  });

  it('never trusts a caller-supplied type without confirming it against the fresh list — returns executed:false with options, no POST sent', async () => {
    let postCalled = false;
    const fetcher = async (_url, opts) => {
      if (opts.method === 'POST') postCalled = true;
      return { ok: true, status: 200, json: async () => ({ issueLinkTypes: [{ id: '1000', name: 'Duplicate', inward: 'Duplicated by', outward: 'Duplicates' }] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.linkTo('TEST-1', 'TEST-2', 'Bogus Type');
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'not-found');
    assert.deepEqual(result.options, ['Duplicate']);
    assert.equal(postCalled, false);
  });

  it('threads conn.allowPrivateIp into linkTo', async () => {
    const fetcher = async (_url, opts) => {
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ issueLinkTypes: [{ id: '1000', name: 'Duplicate' }] }) };
      return { ok: true, status: 204 };
    };
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher });
    await assert.doesNotReject(() => adapter.linkTo('TEST-1', 'TEST-2', 'Duplicate', { lookup: privateLookup }));
  });
});

describe('createJiraAdapter — getStoredLink (ROADMAP 80: read the link back from Jira after writing it)', () => {
  const node = (key) => ({ key, fields: { summary: 'Target', status: { name: 'Open' }, issuetype: { name: 'Task' } } });
  const blocksOut = { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: node('TEST-2') };
  const blocksIn = { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: node('TEST-2') };
  const relatesOut = { type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: node('TEST-2') };

  function adapterReturning(issuelinks, calls = []) {
    const fetcher = async (url, opts) => {
      calls.push({ url, method: opts.method });
      return { ok: true, status: 200, json: async () => ({ key: 'TEST-1', fields: { summary: 'Source', status: { name: 'Open' }, issuetype: { name: 'Task' }, issuelinks } }) };
    };
    return createJiraAdapter(CONN, { fetcher });
  }

  it('returns the sentence Jira stored, read from one fresh GET with no linked-ticket fan-out', async () => {
    const calls = [];
    const adapter = adapterReturning([blocksOut], calls);
    const result = await adapter.getStoredLink('TEST-1', 'TEST-2', 'Blocks');
    assert.deepEqual(result, { sentence: 'TEST-1 blocks TEST-2' });
    assert.equal(calls.length, 1, 'depth 0: only the source ticket is fetched, never TEST-2');
    assert.match(calls[0].url, /\/issue\/TEST-1/);
  });

  it('returns the inward wording when Jira stored the link the other way round', async () => {
    const result = await adapterReturning([blocksIn]).getStoredLink('TEST-1', 'TEST-2', 'Blocks');
    assert.deepEqual(result, { sentence: 'TEST-1 is blocked by TEST-2' });
  });

  it('matches the type name case-insensitively, like linkTo does', async () => {
    const result = await adapterReturning([blocksOut]).getStoredLink('TEST-1', 'TEST-2', 'blocks');
    assert.deepEqual(result, { sentence: 'TEST-1 blocks TEST-2' });
  });

  it('picks the link of the requested type when the pair also has another link type', async () => {
    const result = await adapterReturning([relatesOut, blocksOut]).getStoredLink('TEST-1', 'TEST-2', 'Blocks');
    assert.deepEqual(result, { sentence: 'TEST-1 blocks TEST-2' });
  });

  it('reports both directions when the pair already had the reverse link of the same type — never one that could pass for the link just written (backlog #31)', async () => {
    const result = await adapterReturning([blocksIn, blocksOut]).getStoredLink('TEST-1', 'TEST-2', 'Blocks');
    assert.deepEqual(result, { sentence: 'TEST-1 is blocked by TEST-2; TEST-1 blocks TEST-2' });
  });

  it('returns null when no stored link matches, so the caller can say it could not verify', async () => {
    assert.equal(await adapterReturning([]).getStoredLink('TEST-1', 'TEST-2', 'Blocks'), null);
    assert.equal(await adapterReturning([relatesOut]).getStoredLink('TEST-1', 'TEST-2', 'Blocks'), null);
  });

  it('returns null when Jira gave the link type no phrase', async () => {
    const noPhrase = { type: { name: 'Blocks' }, outwardIssue: node('TEST-2') };
    assert.equal(await adapterReturning([noPhrase]).getStoredLink('TEST-1', 'TEST-2', 'Blocks'), null);
  });

  it('lets a failed read propagate — the caller decides it must not undo the write', async () => {
    const fetcher = async () => ({ ok: false, status: 500, json: async () => ({}) });
    const adapter = createJiraAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.getStoredLink('TEST-1', 'TEST-2', 'Blocks'), /500/);
  });

  it('threads conn.allowPrivateIp into getStoredLink', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ key: 'TEST-1', fields: { summary: 'x', status: { name: 'Open' }, issuetype: { name: 'Task' } } }) });
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher });
    await assert.doesNotReject(() => adapter.getStoredLink('TEST-1', 'TEST-2', 'Blocks', { lookup: privateLookup }));
  });
});

describe('createJiraAdapter — updateFields', () => {
  it('maps title to summary and PUTs fields in one call, reporting every requested field as applied', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, method: opts.method, body: JSON.parse(opts.body) }; return { ok: true, status: 204 }; };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('TEST-1', { title: 'New title', priority: 'High' });
    assert.deepEqual(captured.body, { fields: { summary: 'New title', priority: { name: 'High' } } });
    assert.match(captured.url, /\/issue\/TEST-1$/);
    assert.deepEqual(result, { applied: { title: true, priority: 'High' }, errors: {} });
  });

  it('reports addLabels/removeLabels back verbatim on success', async () => {
    const adapter = createJiraAdapter(CONN, { fetcher: async () => ({ ok: true, status: 204 }) });
    const result = await adapter.updateFields('TEST-1', { addLabels: ['urgent'], removeLabels: ['stale'] });
    assert.deepEqual(result.applied, { addLabels: ['urgent'], removeLabels: ['stale'] });
  });

  it('propagates a write failure (single atomic PUT — no partial state to report)', async () => {
    const fetcher = async () => ({ ok: false, status: 400, json: async () => ({ errors: { priority: 'invalid' } }) });
    const adapter = createJiraAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.updateFields('TEST-1', { priority: 'Bogus' }), (err) => err.status === 400);
  });

  it('converts description to ADF on Cloud (apiVersion 3)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    await adapter.updateFields('TEST-1', { description: 'Cloud desc.' });
    assert.equal(captured.fields.description.type, 'doc');
  });

  it('threads conn.allowPrivateIp into updateFields', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: async () => ({ ok: true, status: 204 }) });
    await assert.doesNotReject(() => adapter.updateFields('TEST-1', { title: 'x' }, { lookup: privateLookup }));
  });
});

describe('createJiraAdapter — createTicket', () => {
  it('POSTs project/type/summary and returns the new key/id/url', async () => {
    let captured;
    const fetcher = async (url, opts) => {
      captured = { url, method: opts.method, body: JSON.parse(opts.body) };
      return { ok: true, status: 201, json: async () => ({ id: '10001', key: 'TEST-99', self: 'https://jira.example.com/rest/api/2/issue/10001' }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.createTicket({ project: 'TEST', type: 'Task', summary: 'New one' });
    assert.equal(captured.method, 'POST');
    assert.deepEqual(captured.body, { fields: { project: { key: 'TEST' }, issuetype: { name: 'Task' }, summary: 'New one' } });
    assert.match(captured.url, /\/issue$/);
    assert.deepEqual(result, { key: 'TEST-99', id: '10001', url: 'https://jira.example.com/browse/TEST-99' });
  });

  it('propagates a validation failure — issuetype is never pre-checked client-side', async () => {
    const fetcher = async () => ({ ok: false, status: 400, json: async () => ({ errors: { issuetype: 'invalid' } }) });
    const adapter = createJiraAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.createTicket({ project: 'TEST', type: 'Bogus', summary: 'x' }), (err) => err.status === 400);
  });

  it('converts description to ADF on Cloud (apiVersion 3)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 201, json: async () => ({ id: '1', key: 'TEST-1', self: '' }) }; };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    await adapter.createTicket({ project: 'TEST', type: 'Task', summary: 'x', description: 'Cloud desc.' });
    assert.equal(captured.fields.description.type, 'doc');
  });

  it('threads conn.allowPrivateIp into createTicket', async () => {
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher: async () => ({ ok: true, status: 201, json: async () => ({ id: '1', key: 'TEST-1', self: '' }) }) });
    await assert.doesNotReject(() => adapter.createTicket({ project: 'TEST', type: 'Task', summary: 'x' }, { lookup: privateLookup }));
  });
});

describe('createJiraAdapter — listCreatableProjects', () => {
  it('wraps fetchProjects unchanged', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => [{ key: 'TEST', name: 'Test Project' }] });
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.listCreatableProjects();
    assert.deepEqual(result, [{ key: 'TEST', name: 'Test Project' }]);
  });
});

describe('createJiraAdapter — listIssueTypes', () => {
  it('wraps fetchIssueTypes for the given project key', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, status: 200, json: async () => ({ values: [{ id: '1', name: 'Task' }] }) }; };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.listIssueTypes('TEST');
    assert.match(capturedUrl, /\/createmeta\/TEST\/issuetypes/);
    assert.deepEqual(result, [{ id: '1', name: 'Task' }]);
  });
});

describe('createJiraAdapter — listPriorities', () => {
  it('resolves the project\'s first issue type, then reads that type\'s priority allowedValues (v2/Server-DC envelope: "values")', async () => {
    const urls = [];
    const fetcher = async (url) => {
      urls.push(url);
      if (url.includes('/issuetypes/10003')) {
        return { ok: true, status: 200, json: async () => ({ values: [{ fieldId: 'priority', allowedValues: [{ id: '1', name: 'Highest' }] }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ values: [{ id: '10003', name: 'Task' }] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.listPriorities('TEST');
    assert.match(urls[0], /\/createmeta\/TEST\/issuetypes$/);
    assert.match(urls[1], /\/createmeta\/TEST\/issuetypes\/10003/);
    assert.deepEqual(result, [{ id: '1', name: 'Highest' }]);
  });

  it('returns [] without a second call when the project has no issue types', async () => {
    let callCount = 0;
    const fetcher = async () => { callCount += 1; return { ok: true, status: 200, json: async () => ({ values: [] }) }; };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.listPriorities('EMPTY');
    assert.deepEqual(result, []);
    assert.equal(callCount, 1, 'must not call fetchProjectPriorities when there is no issue type to key off');
  });

  it('falls through to the next issue type when the first has no priority field — real case: a team-managed Epic type, confirmed live against corenexus CNV1 (v3/Cloud envelope: "fields")', async () => {
    const urls = [];
    const fetcher = async (url) => {
      urls.push(url);
      if (url.includes('/issuetypes/10001')) {
        // Real Epic field list on CNV1 has no "priority" entry at all.
        return { ok: true, status: 200, json: async () => ({ fields: [{ fieldId: 'assignee' }, { fieldId: 'labels' }] }) };
      }
      if (url.includes('/issuetypes/10003')) {
        return { ok: true, status: 200, json: async () => ({ fields: [{ fieldId: 'priority', allowedValues: [{ id: '1', name: 'Highest' }] }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ issueTypes: [{ id: '10001', name: 'Epic' }, { id: '10003', name: 'Task' }] }) };
    };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    const result = await adapter.listPriorities('CNV1');
    assert.equal(urls.length, 3, 'list + Epic (empty) + Task (hit) — must not stop at the first empty result');
    assert.deepEqual(result, [{ id: '1', name: 'Highest' }]);
  });

  it('returns [] once every issue type has been tried and none has a priority field (v2/Server-DC envelope: "values")', async () => {
    const fetcher = async (url) => {
      if (url.includes('/issuetypes/')) return { ok: true, status: 200, json: async () => ({ values: [] }) };
      return { ok: true, status: 200, json: async () => ({ values: [{ id: '1', name: 'Epic' }, { id: '2', name: 'Subtask' }] }) };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.listPriorities('NOPRI');
    assert.deepEqual(result, []);
  });
});

describe('createJiraAdapter — attachFiles', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtb-jira-attach-test-')); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  function writeFixture(name, content = 'x') {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, content);
    return p;
  }

  it('honours opts.maxAttachments and reports the cap it applied', async () => {
    const a = writeFixture('a.txt');
    const b = writeFixture('b.txt');
    const fetcher = async () => ({ ok: true, json: async () => [{ id: '1', filename: 'a.txt', size: 1, content: 'https://jira.example.com/secure/attachment/1/a.txt' }] });
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('TEST-1', [a, b], { maxAttachments: 1 });
    assert.equal(result.uploaded.length, 1);
    assert.equal(result.droppedCount, 1);
    assert.equal(result.cap, 1);
  });

  it('uploads a file and returns Server/DC (v2) thumbnail markup for an image', async () => {
    const p = writeFixture('screenshot.png', 'fake-bytes');
    const fetcher = async () => ({ ok: true, json: async () => [{ id: '1', filename: 'screenshot.png', size: 10, content: 'https://jira.example.com/secure/attachment/1/screenshot.png' }] });
    const adapter = createJiraAdapter(CONN, { fetcher }); // CONN uses 'pat' auth -> apiVersion 2
    const result = await adapter.attachFiles('TEST-1', [p]);
    assert.equal(result.uploaded.length, 1);
    assert.equal(result.errors.length, 0);
    assert.equal(result.uploaded[0].inlineMarkup, '!screenshot.png|thumbnail!');
  });

  it('resolves a real ADF media node on Cloud (v3) via the content-redirect UUID technique', async () => {
    const p = writeFixture('screenshot.png', 'fake-bytes');
    let call = 0;
    const fetcher = async () => {
      call++;
      if (call === 1) return { ok: true, json: async () => [{ id: '1', filename: 'screenshot.png', size: 10, content: 'https://x/attachment/content/1' }] };
      return { status: 303, headers: { get: (h) => h === 'location' ? 'https://api.media.atlassian.com/file/uuid-abc/binary?token=t' : null } };
    };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    const result = await adapter.attachFiles('TEST-1', [p]);
    assert.equal(result.uploaded[0].inlineMarkup, null);
    assert.deepEqual(result.uploaded[0].adfMediaNode, {
      type: 'mediaSingle',
      attrs: { layout: 'center' },
      content: [{ type: 'media', attrs: { type: 'file', id: 'uuid-abc', collection: 'TEST-1' } }],
    });
  });

  it('falls back to no adfMediaNode on Cloud when media UUID resolution fails — the classic attachment still succeeded', async () => {
    const p = writeFixture('screenshot.png', 'fake-bytes');
    let call = 0;
    const fetcher = async () => {
      call++;
      if (call === 1) return { ok: true, json: async () => [{ id: '1', filename: 'screenshot.png', size: 10, content: 'https://x/attachment/content/1' }] };
      return { status: 500, headers: { get: () => null } };
    };
    const adapter = createJiraAdapter({ ...CONN, auth: 'cloud' }, { fetcher });
    const result = await adapter.attachFiles('TEST-1', [p]);
    assert.equal(result.errors.length, 0, 'the classic attachment upload succeeded — this is not an error');
    assert.equal(result.uploaded.length, 1);
    assert.equal(result.uploaded[0].adfMediaNode, null);
  });

  it('returns no inline markup for a non-image file even on Server/DC', async () => {
    const p = writeFixture('log.txt', 'plain text');
    const fetcher = async () => ({ ok: true, json: async () => [{ id: '1', filename: 'log.txt', size: 10, content: 'https://x/1' }] });
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('TEST-1', [p]);
    assert.equal(result.uploaded[0].inlineMarkup, null);
  });

  it('reports a missing local path as an error without throwing', async () => {
    const fetcher = async () => { throw new Error('should not be called'); };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('TEST-1', [path.join(tmpDir, 'missing.png')]);
    assert.equal(result.uploaded.length, 0);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].message, 'not-found');
  });

  it('reports an HTTP upload failure as an error, best-effort across multiple files', async () => {
    const good = writeFixture('a.png', 'good');
    const bad = writeFixture('b.png', 'bad');
    let call = 0;
    const fetcher = async () => {
      call++;
      if (call === 1) return { ok: true, json: async () => [{ id: '1', filename: 'a.png', size: 4, content: 'https://x/1' }] };
      return { ok: false, status: 413 };
    };
    const adapter = createJiraAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('TEST-1', [good, bad]);
    assert.equal(result.uploaded.length, 1);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].message, /413/);
  });
});

describe('createJiraAdapter — parent (epic) support', () => {
  const CLOUD = { baseUrl: 'https://example.atlassian.net', auth: 'cloud', email: 'u@example.com', apiToken: 'tok' };
  const FIELDS = [{ id: 'customfield_10014', name: 'Epic Link', schema: { custom: 'com.pyxis.greenhopper.jira:gh-epic-link' } }];

  function recordingFetcher({ fields = FIELDS, issue = { key: 'TEST-2', fields: { issuetype: { name: 'Story' }, customfield_10014: 'TEST-1' } } } = {}) {
    const calls = [];
    const fetcher = async (url, opts = {}) => {
      calls.push({ url, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : undefined });
      if (/\/field$/.test(url)) return { ok: true, status: 200, json: async () => fields };
      if (opts.method === 'PUT') return { ok: true, status: 204 };
      return { ok: true, status: 200, json: async () => issue };
    };
    return { fetcher, calls };
  }

  it('Cloud: is supported without looking up any field', async () => {
    const { fetcher, calls } = recordingFetcher();
    assert.deepEqual(await createJiraAdapter(CLOUD, { fetcher }).checkParentSupport(), { supported: true });
    assert.equal(calls.length, 0);
  });

  it('Server/DC: is supported when the instance has an Epic Link field', async () => {
    const { fetcher } = recordingFetcher();
    assert.deepEqual(await createJiraAdapter(CONN, { fetcher }).checkParentSupport(), { supported: true });
  });

  it('Server/DC: reports unsupported, with a reason, when there is no Epic Link field', async () => {
    const { fetcher } = recordingFetcher({ fields: [] });
    const result = await createJiraAdapter(CONN, { fetcher }).checkParentSupport();
    assert.equal(result.supported, false);
    assert.match(result.reason, /Epic Link/);
  });

  it('Server/DC: looks the field up once and reuses it across reads and writes', async () => {
    const { fetcher, calls } = recordingFetcher();
    const adapter = createJiraAdapter(CONN, { fetcher });
    await adapter.getParentInfo('TEST-2');
    await adapter.getParentInfo('TEST-3');
    await adapter.setParent('TEST-2', 'TEST-1');
    assert.equal(calls.filter(c => /\/field$/.test(c.url)).length, 1);
  });

  it('Server/DC: getParentInfo reads the epic out of the Epic Link field', async () => {
    const { fetcher } = recordingFetcher();
    assert.deepEqual(await createJiraAdapter(CONN, { fetcher }).getParentInfo('TEST-2'), { key: 'TEST-2', type: 'Story', isSubtask: false, parentKey: 'TEST-1' });
  });

  it('Cloud: getParentInfo reads parent.key', async () => {
    const { fetcher } = recordingFetcher({ issue: { key: 'TEST-2', fields: { issuetype: { name: 'Task' }, parent: { key: 'TEST-9' } } } });
    assert.equal((await createJiraAdapter(CLOUD, { fetcher }).getParentInfo('TEST-2')).parentKey, 'TEST-9');
  });

  it('Server/DC: setParent writes the Epic Link field', async () => {
    const { fetcher, calls } = recordingFetcher();
    const result = await createJiraAdapter(CONN, { fetcher }).setParent('TEST-2', 'TEST-1');
    assert.deepEqual(result, { executed: true });
    assert.deepEqual(calls.find(c => c.method === 'PUT').body, { fields: { customfield_10014: 'TEST-1' } });
  });

  it('Cloud: setParent writes fields.parent', async () => {
    const { fetcher, calls } = recordingFetcher();
    await createJiraAdapter(CLOUD, { fetcher }).setParent('TEST-2', 'TEST-1');
    assert.deepEqual(calls.find(c => c.method === 'PUT').body, { fields: { parent: { key: 'TEST-1' } } });
  });

  it('Server/DC without an Epic Link field: setParent refuses and sends nothing', async () => {
    const { fetcher, calls } = recordingFetcher({ fields: [] });
    const result = await createJiraAdapter(CONN, { fetcher }).setParent('TEST-2', 'TEST-1');
    assert.deepEqual(result, { executed: false, reason: 'no-epic-link-field' });
    assert.equal(calls.some(c => c.method === 'PUT'), false);
  });

  it('threads conn.allowPrivateIp into the parent calls', async () => {
    const { fetcher } = recordingFetcher();
    const adapter = createJiraAdapter({ ...CONN, allowPrivateIp: true }, { fetcher });
    await assert.doesNotReject(() => adapter.setParent('TEST-2', 'TEST-1', { lookup: privateLookup }));
  });
});

describe('createJiraAdapter — Epic Name', () => {
  const CLOUD = { baseUrl: 'https://example.atlassian.net', auth: 'cloud', email: 'u@example.com', apiToken: 'tok' };
  const EPIC_NAME = { id: 'customfield_10011', name: 'Epic Name', schema: { custom: 'com.pyxis.greenhopper.jira:gh-epic-label' } };
  const EPIC_LINK = { id: 'customfield_10014', name: 'Epic Link', schema: { custom: 'com.pyxis.greenhopper.jira:gh-epic-link' } };

  const NOT_ON_SCREEN = { errors: { customfield_10011: "Field 'customfield_10011' cannot be set. It is not on the appropriate screen, or unknown." } };

  function tracker({ fields = [EPIC_LINK, EPIC_NAME], fieldStatus = 200, rejectEpicName = false, rejectBody = NOT_ON_SCREEN, issue = { key: 'TEST-5', fields: { issuetype: { name: 'Epic' }, customfield_10011: null } } } = {}) {
    const calls = [];
    const fetcher = async (url, opts = {}) => {
      const method = opts.method ?? 'GET';
      calls.push({ url, method, body: opts.body ? JSON.parse(opts.body) : undefined });
      if (/\/field$/.test(url)) return { ok: fieldStatus === 200, status: fieldStatus, json: async () => fields };
      const carriesName = opts.body && 'customfield_10011' in (JSON.parse(opts.body).fields ?? {});
      if ((method === 'POST' || method === 'PUT') && rejectEpicName && carriesName) return { ok: false, status: 400, json: async () => rejectBody };
      if (method === 'POST') return { ok: true, status: 201, json: async () => ({ key: 'TEST-9', id: '9' }) };
      if (method === 'PUT') return { ok: true, status: 204 };
      return { ok: true, status: 200, json: async () => issue };
    };
    return {
      fetcher, calls,
      posted: () => calls.filter(c => c.method === 'POST').at(-1)?.body,
      put: () => calls.filter(c => c.method === 'PUT').at(-1)?.body,
      writes: (method) => calls.filter(c => c.method === method).length,
      lookups: () => calls.filter(c => /\/field$/.test(c.url)).length,
    };
  }

  describe('createTicket', () => {
    it('an Epic on an instance with an Epic Name field sends the summary as the Epic Name', async () => {
      const t = tracker();
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Checkout' });
      assert.equal(t.posted().fields.customfield_10011, 'Checkout');
      assert.equal(result.epicNameSet, true);
      assert.equal(result.key, 'TEST-9');
    });

    it('company-managed Cloud (v3) works the same way', async () => {
      const t = tracker();
      await createJiraAdapter(CLOUD, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Checkout' });
      assert.equal(t.posted().fields.customfield_10011, 'Checkout');
    });

    it('matches the type "epic" in any letter case', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'EPIC', summary: 'Checkout' });
      assert.equal(t.posted().fields.customfield_10011, 'Checkout');
    });

    it('an explicit epicName wins over the summary', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Long descriptive title', epicName: 'Checkout' });
      assert.equal(t.posted().fields.customfield_10011, 'Checkout');
      assert.equal(t.posted().fields.summary, 'Long descriptive title');
    });

    it('an explicit epicName is sent for a type not named "Epic" (localized instances)', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Épica', summary: 'Paiement', epicName: 'Paiement' });
      assert.equal(t.posted().fields.customfield_10011, 'Paiement');
    });

    it('a Task never triggers a field lookup, and its body and result are unchanged', async () => {
      const t = tracker();
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Task', summary: 'Plain', description: 'Body' });
      assert.equal(t.lookups(), 0);
      assert.deepEqual(t.posted(), { fields: { project: { key: 'TEST' }, issuetype: { name: 'Task' }, summary: 'Plain', description: 'Body' } });
      assert.equal('epicNameSet' in result, false);
    });

    it('an Epic on a team-managed site (no Epic Name field) is created exactly as before', async () => {
      const t = tracker({ fields: [{ id: 'summary', name: 'Summary' }] });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Checkout' });
      assert.deepEqual(t.posted(), { fields: { project: { key: 'TEST' }, issuetype: { name: 'Epic' }, summary: 'Checkout' } });
      assert.equal('epicNameSet' in result, false);
    });

    it('an explicit epicName on a site with no Epic Name field reports epicNameSet false and sends nothing extra', async () => {
      const t = tracker({ fields: [] });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Checkout', epicName: 'Checkout' });
      assert.equal(result.epicNameSet, false);
      assert.equal(Object.keys(t.posted().fields).includes('customfield_10011'), false);
    });

    it('the default name is the summary cut to 255 characters, on one line', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: `${'a'.repeat(300)}` });
      assert.equal(t.posted().fields.customfield_10011.length, 255);
      const t2 = tracker();
      await createJiraAdapter(CONN, { fetcher: t2.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'one\ntwo\u0007 three', epicName: ' spaced \t out\u001b[2J ' });
      assert.equal(t2.posted().fields.customfield_10011, 'spaced out [2J');
    });

    it('strips bidi overrides and zero-width characters from the name', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'x', epicName: 'Safe\u202Egnp.exe\u200B\u2066x\u2069\uFEFF' });
      assert.equal(t.posted().fields.customfield_10011, 'Safegnp.exex');
    });

    it('cuts at 255 characters without splitting an emoji in half', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'x', epicName: `${'a'.repeat(254)}😀😀` });
      const sent = t.posted().fields.customfield_10011;
      assert.equal([...sent].length, 255);
      assert.equal(sent.endsWith('😀'), true);
      assert.equal(/[\uD800-\uDBFF]$/.test(sent), false);
    });

    it('a blank explicit epicName falls back to the summary', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Checkout', epicName: '   ' });
      assert.equal(t.posted().fields.customfield_10011, 'Checkout');
    });

    for (const status of [429, 500, 502, 401]) {
      it(`a field lookup that fails with ${status} stops the create before anything is written, so no nameless epic appears`, async () => {
        const t = tracker({ fieldStatus: status });
        await assert.rejects(() => createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Checkout' }), (err) => err.status === status);
        assert.equal(t.writes('POST'), 0);
      });
    }

    it('a field lookup that times out (no status) also stops the create', async () => {
      const calls = [];
      const fetcher = async (url, opts = {}) => { calls.push(opts.method ?? 'GET'); throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
      await assert.rejects(() => createJiraAdapter(CONN, { fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'x' }), /timeout/);
      assert.equal(calls.includes('POST'), false);
    });

    it('a Task is never held up by a failing field lookup: it never looks', async () => {
      const t = tracker({ fieldStatus: 500 });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Task', summary: 'Plain' });
      assert.equal(result.key, 'TEST-9');
    });

    it('a 403 on the field list (cannot see fields) goes ahead without a name, as before', async () => {
      const t = tracker({ fieldStatus: 403 });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'Checkout' });
      assert.equal(result.key, 'TEST-9');
      assert.deepEqual(Object.keys(t.posted().fields).sort(), ['issuetype', 'project', 'summary']);
    });
  });

  describe('updateFields', () => {
    it('epicName is written to the Epic Name field in the same PUT as the other fields', async () => {
      const t = tracker();
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TEST-5', { title: 'New title', epicName: 'Checkout' });
      assert.deepEqual(t.put(), { fields: { customfield_10011: 'Checkout', summary: 'New title' } });
      assert.deepEqual(result, { applied: { title: true, epicName: 'Checkout' }, errors: {} });
    });

    it('epicName alone is a valid update', async () => {
      const t = tracker();
      await createJiraAdapter(CLOUD, { fetcher: t.fetcher }).updateFields('TEST-5', { epicName: 'Checkout' });
      assert.deepEqual(t.put(), { fields: { customfield_10011: 'Checkout' } });
    });

    it('epicName is cleaned like the create path: one line, at most 255 characters', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TEST-5', { epicName: `${'b'.repeat(300)}` });
      assert.equal(t.put().fields.customfield_10011.length, 255);
    });

    it('with no Epic Name field, epicName alone sends nothing and reports not-supported', async () => {
      const t = tracker({ fields: [] });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TEST-5', { epicName: 'Checkout' });
      assert.equal(t.put(), undefined);
      assert.deepEqual(result, { applied: {}, errors: { epicName: { reason: 'not-supported' } } });
    });

    it('with no Epic Name field, the other fields still land and epicName is reported', async () => {
      const t = tracker({ fields: [] });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TEST-5', { title: 'New title', epicName: 'Checkout' });
      assert.deepEqual(t.put(), { fields: { summary: 'New title' } });
      assert.deepEqual(result, { applied: { title: true }, errors: { epicName: { reason: 'not-supported' } } });
    });

    it('a failing field lookup is surfaced, never swallowed into "not supported"', async () => {
      const t = tracker({ fieldStatus: 403 });
      await assert.rejects(() => createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TEST-5', { epicName: 'Checkout' }), (err) => err.status === 403);
    });

    it('without epicName there is no field lookup and the request is unchanged', async () => {
      const t = tracker();
      await createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TEST-5', { title: 'Only this' });
      assert.equal(t.lookups(), 0);
      assert.deepEqual(t.put(), { fields: { summary: 'Only this' } });
    });
  });

  describe('a site that has the field but a project that does not (mixed company-managed and team-managed)', () => {
    it('create: Jira rejects the field, so the create is retried once without it and succeeds', async () => {
      const t = tracker({ rejectEpicName: true });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TM', type: 'Epic', summary: 'Checkout' });
      assert.equal(t.writes('POST'), 2);
      assert.deepEqual(Object.keys(t.posted().fields).sort(), ['issuetype', 'project', 'summary']);
      assert.equal(result.key, 'TEST-9');
      assert.equal('epicNameSet' in result, false);
    });

    it('create with an explicit epicName reports epicNameSet false after the retry', async () => {
      const t = tracker({ rejectEpicName: true });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TM', type: 'Epic', summary: 'Checkout', epicName: 'Checkout' });
      assert.equal(result.epicNameSet, false);
    });

    it('create: a 400 that does not mention the Epic Name field is not retried', async () => {
      const t = tracker({ rejectEpicName: true, rejectBody: { errors: { issuetype: 'valid issue type is required' } } });
      await assert.rejects(() => createJiraAdapter(CONN, { fetcher: t.fetcher }).createTicket({ project: 'TEST', type: 'Epic', summary: 'x' }), (err) => err.status === 400 && 'issuetype' in err.details.errors);
      assert.equal(t.writes('POST'), 1);
    });

    it('update: Jira rejects the field, other fields are retried without it and epicName is reported', async () => {
      const t = tracker({ rejectEpicName: true });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TM-5', { title: 'New title', epicName: 'Checkout' });
      assert.equal(t.writes('PUT'), 2);
      assert.deepEqual(t.put(), { fields: { summary: 'New title' } });
      assert.deepEqual(result, { applied: { title: true }, errors: { epicName: { reason: 'not-supported' } } });
    });

    it('update: epicName alone is reported as not supported, with nothing retried', async () => {
      const t = tracker({ rejectEpicName: true });
      const result = await createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TM-5', { epicName: 'Checkout' });
      assert.equal(t.writes('PUT'), 1);
      assert.deepEqual(result, { applied: {}, errors: { epicName: { reason: 'not-supported' } } });
    });

    it('update: a 400 about another field is thrown untouched', async () => {
      const t = tracker({ rejectEpicName: true, rejectBody: { errors: { priority: 'bad priority' } } });
      await assert.rejects(() => createJiraAdapter(CONN, { fetcher: t.fetcher }).updateFields('TEST-5', { priority: 'Bogus', epicName: 'Checkout' }), (err) => err.status === 400 && 'priority' in err.details.errors);
      assert.equal(t.writes('PUT'), 1);
    });
  });

  describe('getParentInfo', () => {
    it('returns the epic name, null when the field is empty', async () => {
      const t = tracker();
      assert.equal((await createJiraAdapter(CONN, { fetcher: t.fetcher }).getParentInfo('TEST-5', { withEpicName: true })).epicName, null);
      const named = tracker({ issue: { key: 'TEST-5', fields: { issuetype: { name: 'Epic' }, customfield_10011: 'Checkout' } } });
      assert.equal((await createJiraAdapter(CONN, { fetcher: named.fetcher }).getParentInfo('TEST-5', { withEpicName: true })).epicName, 'Checkout');
    });

    it('Cloud: a child read (no withEpicName) makes no field lookup at all', async () => {
      const t = tracker({ issue: { key: 'TEST-5', fields: { issuetype: { name: 'Task' }, parent: { key: 'TEST-1' } } } });
      const info = await createJiraAdapter(CLOUD, { fetcher: t.fetcher }).getParentInfo('TEST-5');
      assert.equal(t.lookups(), 0);
      assert.equal(info.parentKey, 'TEST-1');
      assert.equal('epicName' in info, false);
    });

    it('a team-managed epic on a site that lists the field has no epicName key, so it is never called unnamed', async () => {
      const t = tracker({ issue: { key: 'TM-1', fields: { issuetype: { name: 'Epic' } } } });
      const info = await createJiraAdapter(CLOUD, { fetcher: t.fetcher }).getParentInfo('TM-1', { withEpicName: true });
      assert.equal('epicName' in info, false);
    });

    it('Cloud: a failing field lookup leaves the read working, without an epicName', async () => {
      const t = tracker({ fieldStatus: 403, issue: { key: 'TEST-5', fields: { issuetype: { name: 'Task' }, parent: { key: 'TEST-1' } } } });
      const info = await createJiraAdapter(CLOUD, { fetcher: t.fetcher }).getParentInfo('TEST-5', { withEpicName: true });
      assert.equal(info.parentKey, 'TEST-1');
      assert.equal('epicName' in info, false);
    });

    it('the field ids are looked up once across create, update and read', async () => {
      const t = tracker();
      const adapter = createJiraAdapter(CONN, { fetcher: t.fetcher });
      await adapter.getParentInfo('TEST-5', { withEpicName: true });
      await adapter.createTicket({ project: 'TEST', type: 'Epic', summary: 'x' });
      await adapter.updateFields('TEST-5', { epicName: 'y' });
      assert.equal(t.lookups(), 1);
    });
  });
});

describe('createJiraAdapter — getStoredLink read-back request (backlog #65, ROADMAP 86)', () => {
  const linkOnly = {
    key: 'TEST-1',
    fields: { issuelinks: [{ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'TEST-2', fields: { summary: 'Target', status: { name: 'Open' }, issuetype: { name: 'Task' } } } }] },
  };

  function adapterWithCalls(calls) {
    const fetcher = async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => linkOnly }; };
    return createJiraAdapter(CONN, { fetcher });
  }

  it('RED: asks Jira for issuelinks only, in one request (correctness)', async () => {
    const calls = [];
    const result = await adapterWithCalls(calls).getStoredLink('TEST-1', 'TEST-2', 'Blocks');
    assert.deepEqual(calls, ['https://jira.example.com/rest/api/2/issue/TEST-1?fields=issuelinks']);
    assert.deepEqual(result, { sentence: 'TEST-1 blocks TEST-2' });
  });

  it('RED: a caller cannot widen the read back to more fields or more depth (correctness)', async () => {
    const calls = [];
    await adapterWithCalls(calls).getStoredLink('TEST-1', 'TEST-2', 'Blocks', { fields: 'summary,description', depth: 3, expandChangelog: true });
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0]).searchParams.get('fields'), 'issuelinks');
  });

  describe('timeout', () => {
    let timeoutCalls;
    beforeEach(() => {
      timeoutCalls = [];
      const original = AbortSignal.timeout.bind(AbortSignal);
      mock.method(AbortSignal, 'timeout', (ms) => { timeoutCalls.push(ms); return original(ms); });
    });
    afterEach(() => mock.restoreAll());

    it('RED: the read back is bounded to 5000 ms, below the 10 s default (correctness)', async () => {
      await adapterWithCalls([]).getStoredLink('TEST-1', 'TEST-2', 'Blocks');
      assert.deepEqual(timeoutCalls, [5000]);
    });

    it('RED: a caller can still choose its own timeout (correctness)', async () => {
      await adapterWithCalls([]).getStoredLink('TEST-1', 'TEST-2', 'Blocks', { timeoutMs: 123 });
      assert.deepEqual(timeoutCalls, [123]);
    });

    it('LOCK: other adapter reads keep the 10 s default (correctness)', async () => {
      await adapterWithCalls([]).fetchTicket('TEST-1', { depth: 0 });
      assert.deepEqual(timeoutCalls, [10_000]);
    });
  });
});
