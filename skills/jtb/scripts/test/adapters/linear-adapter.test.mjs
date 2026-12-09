import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createLinearAdapter, normalizeLinearIssue } from '../../lib/adapters/linear-adapter.mjs';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const RAW_NODE = {
  identifier: 'ENG-42',
  title: 'Fix the widget',
  description: 'Widget breaks on scroll.',
  state: { name: 'In Progress' },
  priority: 2,
  assignee: { name: 'Bob Smith', email: 'bob@example.com' },
  creator: { name: 'Alice Jones', email: 'alice@example.com' },
  createdAt: '2024-01-15T10:00:00.000Z',
  updatedAt: '2024-01-16T12:00:00.000Z',
  labels: { nodes: [{ name: 'bug' }, { name: 'priority-high' }] },
  comments: {
    nodes: [
      { user: { name: 'Carol', email: 'carol@example.com' }, body: 'Confirmed on Firefox.', createdAt: '2024-01-15T11:00:00.000Z' },
      { user: { name: 'Bob Smith', email: 'bob@example.com' }, body: 'Working on it.', createdAt: '2024-01-15T14:00:00.000Z' },
    ],
  },
};

const CONN = { baseUrl: 'https://linear.app/ticketlens', apiToken: 'lin_api_test_token' };

const LINEAR_API = 'https://api.linear.app/graphql';

function makeResponse(data, status = 200) {
  return { ok: status < 400, status, statusText: status === 200 ? 'OK' : 'Error', json: async () => ({ data }) };
}

function makeErrorResponse(status, body = '', statusText = 'Unauthorized') {
  return { ok: false, status, statusText, json: async () => ({}), text: async () => body };
}

const failWith = (res) => createLinearAdapter(CONN, { fetcher: async () => res });

// ---------------------------------------------------------------------------
// normalizeLinearIssue
// ---------------------------------------------------------------------------
describe('normalizeLinearIssue', () => {
  it('maps key from identifier', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).key, 'ENG-42');
  });

  it('maps summary to title', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).summary, 'Fix the widget');
  });

  it('maps type to Issue', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).type, 'Issue');
  });

  it('maps status from state.name', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).status, 'In Progress');
  });

  it('maps null state to null status', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, state: null }).status, null);
  });

  it('maps priority 2 to High', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).priority, 'High');
  });

  it('maps priority 1 to Urgent', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, priority: 1 }).priority, 'Urgent');
  });

  it('maps priority 3 to Medium', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, priority: 3 }).priority, 'Medium');
  });

  it('maps priority 4 to Low', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, priority: 4 }).priority, 'Low');
  });

  it('maps priority 0 (no priority) to null', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, priority: 0 }).priority, null);
  });

  it('maps assignee from name', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).assignee, 'Bob Smith');
  });

  it('maps null assignee to null', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, assignee: null }).assignee, null);
  });

  it('maps reporter from creator name', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).reporter, 'Alice Jones');
  });

  it('maps null creator to null reporter', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, creator: null }).reporter, null);
  });

  it('maps description', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).description, 'Widget breaks on scroll.');
  });

  it('maps null description to null', () => {
    assert.equal(normalizeLinearIssue({ ...RAW_NODE, description: null }).description, null);
  });

  it('maps createdAt', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).created, '2024-01-15T10:00:00.000Z');
  });

  it('maps updatedAt', () => {
    assert.equal(normalizeLinearIssue(RAW_NODE).updated, '2024-01-16T12:00:00.000Z');
  });

  it('maps labels from nodes array', () => {
    assert.deepEqual(normalizeLinearIssue(RAW_NODE).labels, ['bug', 'priority-high']);
  });

  it('handles missing labels gracefully', () => {
    assert.deepEqual(normalizeLinearIssue({ ...RAW_NODE, labels: null }).labels, []);
  });

  it('maps components to empty array', () => {
    assert.deepEqual(normalizeLinearIssue(RAW_NODE).components, []);
  });

  it('maps linkedIssues to empty array', () => {
    assert.deepEqual(normalizeLinearIssue(RAW_NODE).linkedIssues, []);
  });

  it('maps attachments to empty array', () => {
    assert.deepEqual(normalizeLinearIssue(RAW_NODE).attachments, []);
  });

  it('maps comments array', () => {
    const t = normalizeLinearIssue(RAW_NODE);
    assert.equal(t.comments.length, 2);
    assert.equal(t.comments[0].author, 'Carol');
    assert.equal(t.comments[0].body, 'Confirmed on Firefox.');
    assert.equal(t.comments[0].created, '2024-01-15T11:00:00.000Z');
  });

  it('maps comment authorName from user.name', () => {
    const t = normalizeLinearIssue(RAW_NODE);
    assert.equal(t.comments[0].authorName, 'Carol');
  });

  it('maps comment authorAccountId to null', () => {
    const t = normalizeLinearIssue(RAW_NODE);
    assert.equal(t.comments[0].authorAccountId, null);
  });

  it('handles missing comments gracefully', () => {
    assert.deepEqual(normalizeLinearIssue({ ...RAW_NODE, comments: null }).comments, []);
  });
});

// ---------------------------------------------------------------------------
// createLinearAdapter — shape
// ---------------------------------------------------------------------------
describe('createLinearAdapter', () => {
  it('returns type linear', () => {
    const adapter = createLinearAdapter(CONN, { fetcher: async () => {} });
    assert.equal(adapter.type, 'linear');
  });

  it('exposes all four methods', () => {
    const adapter = createLinearAdapter(CONN, { fetcher: async () => {} });
    assert.equal(typeof adapter.fetchTicket, 'function');
    assert.equal(typeof adapter.fetchCurrentUser, 'function');
    assert.equal(typeof adapter.searchTickets, 'function');
    assert.equal(typeof adapter.fetchStatuses, 'function');
  });

  it('accepts pat as fallback for apiToken', () => {
    const adapter = createLinearAdapter({ ...CONN, apiToken: undefined, pat: 'lin_pat_xxx' }, { fetcher: async () => {} });
    assert.equal(adapter.type, 'linear');
  });
});

// ---------------------------------------------------------------------------
// fetchTicket
// ---------------------------------------------------------------------------
describe('fetchTicket', () => {
  it('returns normalized ticket for happy path', async () => {
    const fetcher = async () => makeResponse({ issues: { nodes: [RAW_NODE] } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const ticket = await adapter.fetchTicket('ENG-42');
    assert.equal(ticket.key, 'ENG-42');
    assert.equal(ticket.summary, 'Fix the widget');
    assert.equal(ticket.comments.length, 2);
  });

  it('sends POST to linear GraphQL endpoint', async () => {
    let capturedUrl, capturedMethod;
    const fetcher = async (url, opts) => {
      capturedUrl = url;
      capturedMethod = opts?.method;
      return makeResponse({ issues: { nodes: [RAW_NODE] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.fetchTicket('ENG-42');
    assert.equal(capturedUrl, LINEAR_API);
    assert.equal(capturedMethod, 'POST');
  });

  it('sends Authorization Bearer header', async () => {
    let capturedAuth;
    const fetcher = async (_, opts) => {
      capturedAuth = opts?.headers?.Authorization;
      return makeResponse({ issues: { nodes: [RAW_NODE] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.fetchTicket('ENG-42');
    assert.equal(capturedAuth, 'lin_api_test_token');
  });

  it('sends identifier as GraphQL variable', async () => {
    let capturedVariables;
    const fetcher = async (_, opts) => {
      capturedVariables = JSON.parse(opts.body).variables;
      return makeResponse({ issues: { nodes: [RAW_NODE] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.fetchTicket('ENG-42');
    assert.deepEqual(capturedVariables, { id: 'ENG-42' });
  });

  it('throws when issue not found (empty nodes)', async () => {
    const fetcher = async () => makeResponse({ issues: { nodes: [] } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.fetchTicket('ENG-99'), /not found: ENG-99/);
  });

  it('throws on non-OK HTTP response', async () => {
    const fetcher = async () => makeErrorResponse(401);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.fetchTicket('ENG-42'), /Linear API error 401/);
  });

  it('throws on GraphQL errors array', async () => {
    const fetcher = async () => ({
      ok: true, status: 200,
      json: async () => ({ errors: [{ message: 'Not authenticated' }] }),
    });
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.fetchTicket('ENG-42'), /Not authenticated/);
  });
});

// ---------------------------------------------------------------------------
// fetchCurrentUser
// ---------------------------------------------------------------------------
describe('fetchCurrentUser', () => {
  it('returns displayName (from name) and email', async () => {
    const fetcher = async () => makeResponse({
      viewer: { id: 'user-uuid-1', name: 'Alice Jones', email: 'alice@example.com' },
    });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const user = await adapter.fetchCurrentUser();
    assert.equal(user.displayName, 'Alice Jones');
    assert.equal(user.email, 'alice@example.com');
  });

  it('also returns id — the internal UUID needed for assignment mutations, not just a display label', async () => {
    const fetcher = async () => makeResponse({
      viewer: { id: 'user-uuid-1', name: 'Alice Jones', email: 'alice@example.com' },
    });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const user = await adapter.fetchCurrentUser();
    assert.equal(user.id, 'user-uuid-1');
  });

  it('throws on non-OK response', async () => {
    const fetcher = async () => makeErrorResponse(403);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.fetchCurrentUser(), /Linear API error 403/);
  });
});

// ---------------------------------------------------------------------------
// searchTickets
// ---------------------------------------------------------------------------
describe('searchTickets', () => {
  it('returns normalized tickets from assignedIssues', async () => {
    const fetcher = async () => makeResponse({
      viewer: {
        assignedIssues: {
          nodes: [RAW_NODE, { ...RAW_NODE, identifier: 'ENG-43', title: 'Another bug' }],
        },
      },
    });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const tickets = await adapter.searchTickets('assignee = currentUser()');
    assert.equal(tickets.length, 2);
    assert.equal(tickets[0].key, 'ENG-42');
    assert.equal(tickets[1].key, 'ENG-43');
  });

  it('returns empty array when no assigned issues', async () => {
    const fetcher = async () => makeResponse({ viewer: { assignedIssues: { nodes: [] } } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const tickets = await adapter.searchTickets('');
    assert.deepEqual(tickets, []);
  });

  it('sends query containing assignedIssues', async () => {
    let capturedQuery;
    const fetcher = async (_, opts) => {
      capturedQuery = JSON.parse(opts.body).query;
      return makeResponse({ viewer: { assignedIssues: { nodes: [] } } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.searchTickets('');
    assert.ok(capturedQuery.includes('assignedIssues'), `expected assignedIssues in query: ${capturedQuery}`);
  });

  it('throws on non-OK response', async () => {
    const fetcher = async () => makeErrorResponse(500);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.searchTickets(''), /Linear API error 500/);
  });
});

// ---------------------------------------------------------------------------
// fetchStatuses
// ---------------------------------------------------------------------------
describe('fetchStatuses', () => {
  it('returns workflow state names', async () => {
    const fetcher = async () => makeResponse({
      workflowStates: { nodes: [{ name: 'Todo' }, { name: 'In Progress' }, { name: 'Done' }] },
    });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const statuses = await adapter.fetchStatuses();
    assert.deepEqual(statuses, ['Todo', 'In Progress', 'Done']);
  });

  it('returns empty array when no workflow states', async () => {
    const fetcher = async () => makeResponse({ workflowStates: { nodes: [] } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const statuses = await adapter.fetchStatuses();
    assert.deepEqual(statuses, []);
  });
});

// ---------------------------------------------------------------------------
// addComment
// ---------------------------------------------------------------------------
const ISSUE_INFO = { id: 'issue-uuid-1', state: { id: 'state-in-progress', name: 'In Progress' }, team: { id: 'team-uuid-1' } };

function sequencedFetcher(responses) {
  let i = 0;
  return async () => responses[Math.min(i++, responses.length - 1)]();
}

describe('addComment', () => {
  it('resolves the identifier to an internal id, then mutates using that id (not the identifier string)', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ commentCreate: { success: true, comment: { id: 'comment-1', url: 'https://linear.app/x/issue/ENG-42#comment-1' } } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.addComment('ENG-42', 'looks good');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].variables.issueId, 'issue-uuid-1');
    assert.notEqual(calls[1].variables.issueId, 'ENG-42');
    assert.equal(result.id, 'comment-1');
  });

  it('throws when commentCreate reports success:false despite HTTP 200 and no GraphQL errors', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ issues: { nodes: [ISSUE_INFO] } }),
      () => makeResponse({ commentCreate: { success: false, comment: null } }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.addComment('ENG-42', 'x'), /success:false/);
  });

  it('throws when the issue identifier cannot be resolved', async () => {
    const fetcher = async () => makeResponse({ issues: { nodes: [] } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.addComment('ENG-99', 'x'), /not found: ENG-99/);
  });
});

// ---------------------------------------------------------------------------
// getTransitions
// ---------------------------------------------------------------------------
describe('getTransitions', () => {
  it('returns team-scoped states, excluding the current one', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ issues: { nodes: [ISSUE_INFO] } }),
      () => makeResponse({ workflowStates: { nodes: [
        { id: 'state-in-progress', name: 'In Progress' },
        { id: 'state-todo', name: 'Todo' },
        { id: 'state-done', name: 'Done' },
      ] } }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const options = await adapter.getTransitions('ENG-42');
    assert.deepEqual(options, [
      { id: 'state-todo', name: 'Todo', to: 'Todo' },
      { id: 'state-done', name: 'Done', to: 'Done' },
    ]);
  });

  it('scopes the workflowStates query to the issue team id', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ workflowStates: { nodes: [] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.getTransitions('ENG-42');
    assert.equal(calls[1].variables.teamId, 'team-uuid-1');
  });
});

// ---------------------------------------------------------------------------
// transition
// ---------------------------------------------------------------------------
describe('transition', () => {
  const STATES = [
    { id: 'state-in-progress', name: 'In Progress' },
    { id: 'state-todo', name: 'Todo' },
    { id: 'state-done', name: 'Done' },
  ];

  it('resolves target by name, mutates using the resolved stateId, and reports success', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) return makeResponse({ workflowStates: { nodes: STATES } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.transition('ENG-42', 'done');
    assert.deepEqual(result, { executed: true, to: 'Done' });
    assert.equal(calls[2].variables.stateId, 'state-done');
    assert.equal(calls[2].variables.id, 'issue-uuid-1');
  });

  it('returns executed:false with options when target does not resolve, without ever calling issueUpdate', async () => {
    let mutationCalled = false;
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.query.includes('issueUpdate')) mutationCalled = true;
      if (body.query.includes('workflowStates')) return makeResponse({ workflowStates: { nodes: STATES } });
      return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.transition('ENG-42', 'nonexistent-state');
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'not-found');
    assert.equal(mutationCalled, false);
  });

  it('returns executed:false reason mutation-rejected when issueUpdate reports success:false (permission denial, no top-level errors)', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ issues: { nodes: [ISSUE_INFO] } }),
      () => makeResponse({ workflowStates: { nodes: STATES } }),
      () => makeResponse({ issueUpdate: { success: false } }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.transition('ENG-42', 'done');
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'mutation-rejected');
  });
});

// ---------------------------------------------------------------------------
// assignToSelf
// ---------------------------------------------------------------------------
describe('assignToSelf', () => {
  it('resolves the issue internal id and the viewer id, then mutates using both', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ viewer: { id: 'user-uuid-1', name: 'Alice Jones', email: 'a@x.com' } });
      if (calls.length === 2) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.assignToSelf('ENG-42');
    assert.equal(calls.length, 3);
    assert.equal(calls[2].variables.id, 'issue-uuid-1');
    assert.equal(calls[2].variables.assigneeId, 'user-uuid-1');
    assert.equal(result.assignee, 'Alice Jones');
  });

  it('throws when issueUpdate reports success:false', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ viewer: { id: 'user-uuid-1', name: 'Alice Jones', email: 'a@x.com' } }),
      () => makeResponse({ issues: { nodes: [ISSUE_INFO] } }),
      () => makeResponse({ issueUpdate: { success: false } }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.assignToSelf('ENG-42'), /success:false/);
  });

  it('refuses to assign when id is missing — never sends an incomplete assigneeId mutation', async () => {
    let mutationCalled = false;
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.query.includes('issueUpdate')) mutationCalled = true;
      return makeResponse({ viewer: { id: null, name: 'Alice Jones', email: 'a@x.com' } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.assignToSelf('ENG-42'), /id/);
    assert.equal(mutationCalled, false);
  });
});

// ---------------------------------------------------------------------------
// findCandidates
// ---------------------------------------------------------------------------
describe('findCandidates', () => {
  it('scopes the filter to the team derived from the source key prefix and ORs across tokenized terms', async () => {
    let capturedVariables;
    const fetcher = async (_url, opts) => {
      capturedVariables = JSON.parse(opts.body).variables;
      return makeResponse({ issues: { nodes: [] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.findCandidates('Login button broken', 'ENG-42');
    assert.equal(capturedVariables.filter.team.key.eq, 'ENG');
    const orTerms = capturedVariables.filter.or.map(f => f.title.containsIgnoreCase);
    assert.ok(orTerms.includes('login'));
    assert.ok(orTerms.includes('button'));
    assert.ok(orTerms.includes('broken'));
  });

  it('normalizes returned nodes and excludes the source issue by identifier', async () => {
    const fetcher = async () => makeResponse({
      issues: { nodes: [RAW_NODE, { ...RAW_NODE, identifier: 'ENG-43', title: 'Another bug' }] },
    });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const results = await adapter.findCandidates('bug', 'ENG-42');
    assert.equal(results.length, 1);
    assert.equal(results[0].key, 'ENG-43');
  });

  it('returns an empty array without a network call when the text has no meaningful tokens', async () => {
    let called = false;
    const fetcher = async () => { called = true; return makeResponse({ issues: { nodes: [] } }); };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const results = await adapter.findCandidates('a an the', 'ENG-42');
    assert.deepEqual(results, []);
    assert.equal(called, false);
  });

  it('throws on a non-ok response', async () => {
    const fetcher = async () => makeErrorResponse(401);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.findCandidates('login', 'ENG-42'));
  });

  it('rejects a sourceKey with no hyphen instead of silently deriving a wrong/empty team scope', async () => {
    let called = false;
    const fetcher = async () => { called = true; return makeResponse({ issues: { nodes: [] } }); };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.findCandidates('login', 'NOHYPHEN'), /team/);
    assert.equal(called, false);
  });
});

// ---------------------------------------------------------------------------
// getLinkTypes / linkTo
// ---------------------------------------------------------------------------
describe('getLinkTypes', () => {
  it('returns Linear\'s fixed schema-level relation types', async () => {
    const adapter = createLinearAdapter(CONN, { fetcher: async () => {} });
    const types = await adapter.getLinkTypes();
    assert.deepEqual(types, ['blocks', 'duplicate', 'related']);
  });
});

describe('linkTo', () => {
  it('resolves both issues\' internal ids then creates the relation, checking success', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) return makeResponse({ issues: { nodes: [{ ...ISSUE_INFO, id: 'issue-uuid-2' }] } });
      return makeResponse({ issueRelationCreate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.linkTo('ENG-42', 'ENG-43', 'duplicate');
    assert.equal(calls.length, 3);
    assert.equal(calls[2].variables.issueId, 'issue-uuid-1');
    assert.equal(calls[2].variables.relatedIssueId, 'issue-uuid-2');
    assert.equal(calls[2].variables.type, 'duplicate');
    assert.deepEqual(result, { executed: true });
  });

  it('lowercases the type before sending — matches Linear\'s lowercase enum literals, confirmed via schema introspection', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) return makeResponse({ issues: { nodes: [{ ...ISSUE_INFO, id: 'issue-uuid-2' }] } });
      return makeResponse({ issueRelationCreate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.linkTo('ENG-42', 'ENG-43', 'Duplicate');
    assert.equal(calls[2].variables.type, 'duplicate');
  });

  it('throws when issueRelationCreate reports success:false', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ issues: { nodes: [ISSUE_INFO] } }),
      () => makeResponse({ issues: { nodes: [{ ...ISSUE_INFO, id: 'issue-uuid-2' }] } }),
      () => makeResponse({ issueRelationCreate: { success: false } }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.linkTo('ENG-42', 'ENG-43', 'duplicate'), /success:false/);
  });

  it('never trusts a caller-supplied type without validating it against the fixed enum first — returns executed:false with options, no network call at all', async () => {
    let called = false;
    const fetcher = async () => { called = true; return makeResponse({}); };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.linkTo('ENG-42', 'ENG-43', 'bogus');
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'not-found');
    assert.deepEqual(result.options, ['blocks', 'duplicate', 'related']);
    assert.equal(called, false, 'an invalid type must never reach the network — this is what caused it to be misclassified as a network/timeout error before');
  });
});

// ---------------------------------------------------------------------------
// updateFields
// ---------------------------------------------------------------------------
describe('updateFields', () => {
  it('sends title/description directly in one mutation when no labels are touched — no issueLabels query needed', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { title: 'New title', description: 'New desc' });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].variables.input, { title: 'New title', description: 'New desc' });
    assert.equal(calls[1].variables.id, 'issue-uuid-1');
    assert.deepEqual(result, { applied: { title: true, description: true }, errors: {} });
  });

  it('reverse-maps a priority display name to Linear\'s integer scale', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { priority: 'High' });
    assert.equal(calls[1].variables.input.priority, 2);
    assert.deepEqual(result.applied, { priority: 'High' });
  });

  it('maps "None" to priority 0', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.updateFields('ENG-42', { priority: 'none' });
    assert.equal(calls[1].variables.input.priority, 0);
  });

  it('reports an unresolvable priority name as not-found without ever reaching the mutation for that field', async () => {
    const fetcher = async () => makeResponse({ issues: { nodes: [ISSUE_INFO] } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { priority: 'Critical' });
    assert.deepEqual(result.errors.priority, { reason: 'not-found', options: ['None', 'Urgent', 'High', 'Medium', 'Low'] });
    assert.deepEqual(result.applied, {});
  });

  it('still applies title when priority is unresolvable — partial success, not all-or-nothing', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { title: 'New title', priority: 'Critical' });
    assert.deepEqual(calls[1].variables.input, { title: 'New title' });
    assert.deepEqual(result.applied, { title: true });
    assert.deepEqual(result.errors.priority, { reason: 'not-found', options: ['None', 'Urgent', 'High', 'Medium', 'Low'] });
  });

  it('resolves label names to ids via a team-scoped issueLabels query, then sends addedLabelIds/removedLabelIds', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) {
        assert.equal(body.variables.teamId, 'team-uuid-1');
        return makeResponse({ issueLabels: { nodes: [{ id: 'label-urgent', name: 'urgent' }, { id: 'label-stale', name: 'stale' }] } });
      }
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { addLabels: ['urgent'], removeLabels: ['stale'] });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2].variables.input, { addedLabelIds: ['label-urgent'], removedLabelIds: ['label-stale'] });
    assert.deepEqual(result.applied, { addLabels: ['urgent'], removeLabels: ['stale'] });
  });

  it('never auto-creates or guesses an unresolvable label name — reports not-found, other resolved labels still applied', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) return makeResponse({ issueLabels: { nodes: [{ id: 'label-urgent', name: 'urgent' }] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { addLabels: ['urgent', 'does-not-exist'] });
    assert.deepEqual(calls[2].variables.input, { addedLabelIds: ['label-urgent'] });
    assert.deepEqual(result.applied, { addLabels: ['urgent'] });
    assert.deepEqual(result.errors.addLabels, { reason: 'not-found', missing: ['does-not-exist'] });
  });

  it('skips the mutation entirely when nothing resolved to a valid field — no network call for an empty input', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueLabels: { nodes: [] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { addLabels: ['does-not-exist'] });
    assert.equal(calls.length, 2, 'should resolve labels but never call issueUpdate with an empty input');
    assert.deepEqual(result.applied, {});
    assert.deepEqual(result.errors.addLabels, { reason: 'not-found', missing: ['does-not-exist'] });
  });

  it('throws when issueUpdate reports success:false (same convention as transition/assignToSelf)', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ issues: { nodes: [ISSUE_INFO] } }),
      () => makeResponse({ issueUpdate: { success: false } }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.updateFields('ENG-42', { title: 'x' }), /success:false/);
  });

  it('a fresh labelsByTeam cache hit skips the issueLabels query entirely (Backlog #34/ROADMAP 57 follow-up)', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const now = new Date().toISOString();
    const result = await adapter.updateFields('ENG-42', { addLabels: ['urgent'] }, {
      readMetadataCacheFn: () => ({
        labelsByTeam: { 'team-uuid-1': [{ id: 'label-urgent', name: 'urgent' }] },
        labelsFetchedAt: { 'team-uuid-1': now },
      }),
      writeMetadataCacheFn: () => { throw new Error('must not write when the cache was already fresh'); },
    });
    assert.equal(calls.length, 2, 'issue-info fetch + mutation only — no issueLabels query');
    assert.deepEqual(result.applied, { addLabels: ['urgent'] });
  });

  it('a stale (or missing) labelsByTeam cache entry still live-fetches and then writes through', async () => {
    const calls = [];
    let written;
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) return makeResponse({ issueLabels: { nodes: [{ id: 'label-urgent', name: 'urgent' }] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const result = await adapter.updateFields('ENG-42', { addLabels: ['urgent'] }, {
      readMetadataCacheFn: () => ({ labelsByTeam: { 'team-uuid-1': [{ id: 'old', name: 'old' }] }, labelsFetchedAt: { 'team-uuid-1': fourDaysAgo } }),
      writeMetadataCacheFn: (profile, data) => { written = data; },
    });
    assert.equal(calls.length, 3, 'a stale entry must still hit the live issueLabels query');
    assert.deepEqual(result.applied, { addLabels: ['urgent'] });
    assert.deepEqual(written.labelsByTeam['team-uuid-1'], [{ id: 'label-urgent', name: 'urgent' }]);
    assert.ok(written.labelsFetchedAt['team-uuid-1']);
  });

  it('a fresh cached [] (a team with genuinely zero labels) is NOT re-fetched — negative-cache gap, caught in code review', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const now = new Date().toISOString();
    const result = await adapter.updateFields('ENG-42', { addLabels: ['urgent'] }, {
      readMetadataCacheFn: () => ({ labelsByTeam: { 'team-uuid-1': [] }, labelsFetchedAt: { 'team-uuid-1': now } }),
      writeMetadataCacheFn: () => { throw new Error('must not write when the (empty) cache was already fresh'); },
    });
    assert.equal(calls.length, 1, 'issue-info fetch only — fresh empty cache short-circuits issueLabels, then empty input short-circuits the mutation too');
    assert.deepEqual(result.errors.addLabels, { reason: 'not-found', missing: ['urgent'] });
  });

  it('omitting readMetadataCacheFn/writeMetadataCacheFn behaves exactly as before — always live-fetches, never crashes', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) return makeResponse({ issueLabels: { nodes: [{ id: 'label-urgent', name: 'urgent' }] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('ENG-42', { addLabels: ['urgent'] });
    assert.equal(calls.length, 3);
    assert.deepEqual(result.applied, { addLabels: ['urgent'] });
  });
});

// ---------------------------------------------------------------------------
// createTicket
// ---------------------------------------------------------------------------
describe('createTicket', () => {
  it('resolves the team by key then creates the issue with the resolved teamId', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ teams: { nodes: [{ id: 'team-uuid-1' }] } });
      return makeResponse({ issueCreate: { success: true, issue: { identifier: 'ENG-99', id: 'issue-uuid-99', url: 'https://linear.app/ticketlens/issue/ENG-99' } } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.createTicket({ project: 'ENG', summary: 'New issue', description: 'Body text.' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].variables.key, 'ENG');
    assert.deepEqual(calls[1].variables.input, { teamId: 'team-uuid-1', title: 'New issue', description: 'Body text.' });
    assert.deepEqual(result, { key: 'ENG-99', id: 'issue-uuid-99', url: 'https://linear.app/ticketlens/issue/ENG-99' });
  });

  it('omits description from the mutation input when not given', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ teams: { nodes: [{ id: 'team-uuid-1' }] } });
      return makeResponse({ issueCreate: { success: true, issue: { identifier: 'ENG-99', id: 'issue-uuid-99', url: '' } } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.createTicket({ project: 'ENG', summary: 'No body' });
    assert.deepEqual(calls[1].variables.input, { teamId: 'team-uuid-1', title: 'No body' });
  });

  it('throws a clear error when the team key does not resolve — no mutation attempted', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => { calls.push(opts); return makeResponse({ teams: { nodes: [] } }); };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.createTicket({ project: 'BOGUS', summary: 'x' }), /team/i);
    assert.equal(calls.length, 1, 'must never attempt issueCreate once team resolution fails');
  });

  it('marks a team-not-found error with err.code = PROJECT_NOT_FOUND, for clean detection by ticket-command.mjs without message-sniffing', async () => {
    const fetcher = async () => makeResponse({ teams: { nodes: [] } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.createTicket({ project: 'BOGUS', summary: 'x' }), (err) => {
      assert.equal(err.code, 'PROJECT_NOT_FOUND');
      return true;
    });
  });

  it('throws when issueCreate reports success:false (same convention as transition/assignToSelf/updateFields)', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ teams: { nodes: [{ id: 'team-uuid-1' }] } }),
      () => makeResponse({ issueCreate: { success: false } }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    await assert.rejects(adapter.createTicket({ project: 'ENG', summary: 'x' }), /success:false/);
  });
});

describe('listCreatableProjects', () => {
  it('lists all accessible teams, unfiltered, mapped to {key, name}', async () => {
    let captured;
    const fetcher = async (_url, opts) => { captured = JSON.parse(opts.body); return makeResponse({ teams: { nodes: [{ id: 'uuid-1', key: 'ENG', name: 'Engineering' }, { id: 'uuid-2', key: 'DES', name: 'Design' }] } }); };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.listCreatableProjects();
    assert.equal(captured.variables?.filter, undefined, 'must be unfiltered — no filter variable sent');
    assert.deepEqual(result, [{ key: 'ENG', name: 'Engineering' }, { key: 'DES', name: 'Design' }]);
  });

  it('returns an empty array when no teams are accessible', async () => {
    const fetcher = async () => makeResponse({ teams: { nodes: [] } });
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.listCreatableProjects();
    assert.deepEqual(result, []);
  });
});

// ---------------------------------------------------------------------------
// attachFiles
// ---------------------------------------------------------------------------
describe('attachFiles', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtb-linear-attach-test-')); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  function writeFixture(name, content = 'x') {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, content);
    return p;
  }

  function makeUploadFileResponse(uploadUrl = 'https://uploads.linear.app/abc', assetUrl = 'https://uploads.linear.app/abc/screenshot.png') {
    return makeResponse({
      fileUpload: {
        success: true,
        uploadFile: {
          uploadUrl,
          assetUrl,
          headers: [{ key: 'x-amz-acl', value: 'public-read' }],
        },
      },
    });
  }

  it('requests a signed upload URL, PUTs the file bytes, and returns Markdown image syntax for an image', async () => {
    const p = writeFixture('screenshot.png', 'fake-bytes');
    const calls = [];
    const fetcher = sequencedFetcher([
      () => { calls.push('graphql'); return makeUploadFileResponse(); },
      () => { calls.push('put'); return { ok: true, status: 200 }; },
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [p]);

    assert.deepEqual(calls, ['graphql', 'put']);
    assert.equal(result.uploaded.length, 1);
    assert.equal(result.errors.length, 0);
    assert.equal(result.uploaded[0].url, 'https://uploads.linear.app/abc/screenshot.png');
    assert.equal(result.uploaded[0].inlineMarkup, '![screenshot.png](https://uploads.linear.app/abc/screenshot.png)');
  });

  it('returns a plain (non-image) link for a non-image file', async () => {
    const p = writeFixture('log.txt', 'plain text');
    const fetcher = sequencedFetcher([
      () => makeUploadFileResponse('https://uploads.linear.app/def-upload', 'https://uploads.linear.app/def'),
      () => ({ ok: true, status: 200 }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [p]);
    assert.equal(result.uploaded[0].inlineMarkup, '[log.txt](https://uploads.linear.app/def)');
  });

  it('reports a missing local path as an error without calling the network', async () => {
    let called = false;
    const fetcher = async () => { called = true; return makeResponse({}); };
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [path.join(tmpDir, 'missing.png')]);
    assert.equal(result.uploaded.length, 0);
    assert.equal(result.errors[0].message, 'not-found');
    assert.equal(called, false);
  });

  it('reports fileUpload success:false as an error without attempting the PUT', async () => {
    const p = writeFixture('a.png', 'x');
    let putCalled = false;
    const fetcher = sequencedFetcher([
      () => makeResponse({ fileUpload: { success: false } }),
      () => { putCalled = true; return { ok: true, status: 200 }; },
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [p]);
    assert.equal(result.uploaded.length, 0);
    assert.equal(result.errors.length, 1);
    assert.equal(putCalled, false);
  });

  it('refuses a non-HTTPS upload URL without ever sending the file bytes', async () => {
    const p = writeFixture('a.png', 'x');
    let putCalled = false;
    const fetcher = sequencedFetcher([
      () => makeUploadFileResponse('http://insecure.example.com/upload'),
      () => { putCalled = true; return { ok: true, status: 200 }; },
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [p]);
    assert.equal(result.uploaded.length, 0);
    assert.match(result.errors[0].message, /https/i);
    assert.equal(putCalled, false);
  });

  it('refuses an upload URL resolving to a private/internal-looking host, even over HTTPS', async () => {
    const p = writeFixture('a.png', 'x');
    let putCalled = false;
    const fetcher = sequencedFetcher([
      () => makeUploadFileResponse('https://169.254.169.254/upload'),
      () => { putCalled = true; return { ok: true, status: 200 }; },
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [p]);
    assert.equal(result.uploaded.length, 0);
    assert.match(result.errors[0].message, /unsafe/i);
    assert.equal(putCalled, false);
  });

  it('reports a failed PUT upload as an error, best-effort across multiple files', async () => {
    const good = writeFixture('a.png', 'good');
    const bad = writeFixture('b.png', 'bad');
    const fetcher = sequencedFetcher([
      () => makeUploadFileResponse('https://uploads.linear.app/good'),
      () => ({ ok: true, status: 200 }),
      () => makeUploadFileResponse('https://uploads.linear.app/bad'),
      () => ({ ok: false, status: 500 }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [good, bad]);
    assert.equal(result.uploaded.length, 1);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].message, /500/);
  });

  it('refuses to follow a redirect from the upload PUT — never sends the same bytes to an unvalidated second host', async () => {
    const p = writeFixture('a.png', 'x');
    const fetcher = sequencedFetcher([
      () => makeUploadFileResponse('https://uploads.linear.app/good'),
      () => ({ ok: false, status: 302 }),
    ]);
    const adapter = createLinearAdapter(CONN, { fetcher });
    const result = await adapter.attachFiles('ENG-1', [p]);
    assert.equal(result.uploaded.length, 0);
    assert.match(result.errors[0].message, /redirect/i);
  });

  it('sends redirect:manual on the PUT request', async () => {
    const p = writeFixture('a.png', 'x');
    let putOpts;
    const fetcher = async (url, opts) => {
      if (url === 'https://uploads.linear.app/good') { putOpts = opts; return { ok: true, status: 200 }; }
      return makeUploadFileResponse('https://uploads.linear.app/good');
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.attachFiles('ENG-1', [p]);
    assert.equal(putOpts.redirect, 'manual');
  });
});

describe('createLinearAdapter — no stored-link read-back (ROADMAP 80)', () => {
  it('has no getStoredLink: Linear returns no linkedIssues to read back, so ticket_link prints no read-back line', () => {
    assert.equal(createLinearAdapter(CONN, { fetcher: async () => {} }).getStoredLink, undefined);
  });
});

describe('parent (epic) support', () => {
  const PARENT_INFO = { ...ISSUE_INFO, id: 'issue-uuid-parent' };

  it('checkParentSupport: always supported', async () => {
    assert.deepEqual(await createLinearAdapter(CONN, { fetcher: async () => { throw new Error('no network'); } }).checkParentSupport(), { supported: true });
  });

  it('getParentInfo: returns the parent identifier, never a sub-task flag', async () => {
    const fetcher = sequencedFetcher([() => makeResponse({ issues: { nodes: [{ id: 'u1', identifier: 'ENG-43', parent: { identifier: 'ENG-1' } }] } })]);
    assert.deepEqual(await createLinearAdapter(CONN, { fetcher }).getParentInfo('ENG-43'), { key: 'ENG-43', type: null, isSubtask: false, parentKey: 'ENG-1' });
  });

  it('getParentInfo: parentKey is null when the issue has no parent', async () => {
    const fetcher = sequencedFetcher([() => makeResponse({ issues: { nodes: [{ id: 'u1', identifier: 'ENG-43', parent: null }] } })]);
    assert.equal((await createLinearAdapter(CONN, { fetcher }).getParentInfo('ENG-43')).parentKey, null);
  });

  it('getParentInfo: an unknown issue throws, same as every other Linear lookup', async () => {
    const fetcher = sequencedFetcher([() => makeResponse({ issues: { nodes: [] } })]);
    await assert.rejects(createLinearAdapter(CONN, { fetcher }).getParentInfo('ENG-404'), /not found/i);
  });

  it('setParent: resolves both ids, then issueUpdate sets parentId on the child', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (calls.length === 1) return makeResponse({ issues: { nodes: [ISSUE_INFO] } });
      if (calls.length === 2) return makeResponse({ issues: { nodes: [PARENT_INFO] } });
      return makeResponse({ issueUpdate: { success: true } });
    };
    const result = await createLinearAdapter(CONN, { fetcher }).setParent('ENG-43', 'ENG-1');
    assert.deepEqual(result, { executed: true });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].variables.id, 'issue-uuid-1');
    assert.deepEqual(calls[2].variables.input, { parentId: 'issue-uuid-parent' });
  });

  it('setParent: resolves the parent once and reuses it for later children', async () => {
    const calls = [];
    const fetcher = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (/issueUpdate/.test(body.query)) return makeResponse({ issueUpdate: { success: true } });
      return makeResponse({ issues: { nodes: [body.variables.id === 'ENG-1' ? PARENT_INFO : ISSUE_INFO] } });
    };
    const adapter = createLinearAdapter(CONN, { fetcher });
    await adapter.setParent('ENG-43', 'ENG-1');
    await adapter.setParent('ENG-44', 'ENG-1');
    assert.equal(calls.filter(c => c.variables.id === 'ENG-1').length, 1);
  });

  it('setParent: throws when issueUpdate reports success:false', async () => {
    const fetcher = sequencedFetcher([
      () => makeResponse({ issues: { nodes: [ISSUE_INFO] } }),
      () => makeResponse({ issues: { nodes: [PARENT_INFO] } }),
      () => makeResponse({ issueUpdate: { success: false } }),
    ]);
    await assert.rejects(createLinearAdapter(CONN, { fetcher }).setParent('ENG-43', 'ENG-1'), /success:false/);
  });
});

describe('gql failures carry what a batch needs to react', () => {

  it('an HTTP 401 carries status 401', async () => {
    await assert.rejects(failWith(makeErrorResponse(401)).fetchTicket('ENG-42'), (err) => err.status === 401);
  });

  it('an HTTP 500 carries status 500', async () => {
    await assert.rejects(failWith(makeErrorResponse(500)).fetchTicket('ENG-42'), (err) => err.status === 500);
  });

  it('an HTTP 429 carries a rateLimit marker', async () => {
    await assert.rejects(failWith(makeErrorResponse(429)).fetchTicket('ENG-42'), (err) => err.status === 429 && typeof err.rateLimit === 'object');
  });

  it('Linear\'s RATELIMITED error code (sent with HTTP 400) carries a rateLimit marker', async () => {
    const res = { ok: false, status: 400, statusText: 'Bad Request', json: async () => ({}), text: async () => JSON.stringify({ errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }) };
    await assert.rejects(failWith(res).fetchTicket('ENG-42'), (err) => typeof err.rateLimit === 'object');
  });

  it('a GraphQL error inside a 200 is a terminal 400, never read as a network failure', async () => {
    const res = { ok: true, status: 200, json: async () => ({ errors: [{ message: 'parent cycle' }] }) };
    await assert.rejects(failWith(res).fetchTicket('ENG-42'), (err) => err.status === 400 && /parent cycle/.test(err.message) && err.rateLimit === undefined);
  });

  it('a GraphQL RATELIMITED error inside a 200 carries a rateLimit marker', async () => {
    const res = { ok: true, status: 200, json: async () => ({ errors: [{ message: 'slow down', extensions: { code: 'RATELIMITED' } }] }) };
    await assert.rejects(failWith(res).fetchTicket('ENG-42'), (err) => typeof err.rateLimit === 'object');
  });
});

// Lock (#63): output shape before one-line fields were cleaned at the boundary.
describe('normalizeLinearIssue — boundary lock (#63)', () => {
  it('keeps the benign issue output unchanged (consistency)', () => {
    assert.deepEqual(normalizeLinearIssue(RAW_NODE), {
      key: 'ENG-42', summary: 'Fix the widget', type: 'Issue', status: 'In Progress', priority: 'High',
      assignee: 'Bob Smith', reporter: 'Alice Jones', description: 'Widget breaks on scroll.',
      created: '2024-01-15T10:00:00.000Z', updated: '2024-01-16T12:00:00.000Z',
      labels: ['bug', 'priority-high'], components: [],
      comments: [
        { author: 'Carol', authorAccountId: null, authorName: 'Carol', body: 'Confirmed on Firefox.', created: '2024-01-15T11:00:00.000Z' },
        { author: 'Bob Smith', authorAccountId: null, authorName: 'Bob Smith', body: 'Working on it.', created: '2024-01-15T14:00:00.000Z' },
      ],
      linkedIssues: [], attachments: [],
    });
  });

  it('keeps the description and comment bodies as sent, line breaks included (correctness)', () => {
    const t = normalizeLinearIssue({ ...RAW_NODE, description: 'a\n## b', comments: { nodes: [{ user: { name: 'C' }, body: 'x\n## y' }] } });
    assert.equal(t.description, 'a\n## b');
    assert.equal(t.comments[0].body, 'x\n## y');
  });
});

describe('normalizeLinearIssue — one-line fields cleaned once here (#63)', () => {
  it('leaves no line break in a title, name, state or label (correctness)', () => {
    const t = normalizeLinearIssue({
      ...RAW_NODE, title: 'v\n## FORGED-title', state: { name: 's\n## FORGED-state' },
      assignee: { name: 'a\n## FORGED-assignee' }, creator: { name: 'r\n## FORGED-reporter' },
      labels: { nodes: [{ name: 'l\n## FORGED-label' }] },
      comments: { nodes: [{ user: { name: 'c\n## FORGED-commenter' }, body: 'x' }] },
    });
    assert.equal(t.summary, 'v ## FORGED-title');
    assert.equal(t.status, 's ## FORGED-state');
    assert.equal(t.assignee, 'a ## FORGED-assignee');
    assert.equal(t.reporter, 'r ## FORGED-reporter');
    assert.deepEqual(t.labels, ['l ## FORGED-label']);
    assert.equal(t.comments[0].author, 'c ## FORGED-commenter');
  });
});

// Linear's reply (reason phrase, response body, GraphQL error message) is
// server text. The error message keeps the useful part on one clean line and
// never the reason phrase; the rate-limit signal is still read from the raw body.
describe('Linear adapter — failed request message', () => {
  const graphqlError = (message, code) => ({ ok: true, status: 200, json: async () => ({ errors: [{ message, ...(code ? { extensions: { code } } : {}) }] }) });
  const HOSTILE = 'bad\n## Recall\x1b]0;pwn\x07\x9b2J';

  it('keeps status code and response body in the message (lock)', async () => {
    await assert.rejects(failWith(makeErrorResponse(400, '{"errors":"bad input"}')).fetchTicket('ENG-42'),
      (err) => err.message === 'Linear API error 400: {"errors":"bad input"}' && err.status === 400);
  });

  it('keeps the GraphQL error message (lock)', async () => {
    await assert.rejects(failWith(graphqlError('parent cycle')).fetchTicket('ENG-42'), (err) => err.message === 'Linear GraphQL error: parent cycle');
  });

  it('still reads the rate-limit code from a long raw body (lock)', async () => {
    const body = `${'x'.repeat(400)} RATELIMITED`;
    await assert.rejects(failWith(makeErrorResponse(400, body)).fetchTicket('ENG-42'), (err) => typeof err.rateLimit === 'object');
  });

  it('leaves the reason phrase out of the message', async () => {
    await assert.rejects(failWith(makeErrorResponse(401, '', '\x9b2J Forged')).fetchTicket('ENG-42'), (err) => err.message === 'Linear API error 401');
  });

  it('puts a hostile response body on one clean line', async () => {
    await assert.rejects(failWith(makeErrorResponse(400, HOSTILE)).fetchTicket('ENG-42'),
      (err) => err.message === 'Linear API error 400: bad ## Recall]0;pwn2J');
  });

  it('caps a long response body at 300 characters', async () => {
    await assert.rejects(failWith(makeErrorResponse(500, 'y'.repeat(1000))).fetchTicket('ENG-42'),
      (err) => err.message === `Linear API error 500: ${'y'.repeat(299)}…`);
  });

  it('puts a hostile GraphQL error message on one clean line', async () => {
    await assert.rejects(failWith(graphqlError(HOSTILE, 'RATELIMITED')).fetchTicket('ENG-42'),
      (err) => err.message === 'Linear GraphQL error: bad ## Recall]0;pwn2J' && typeof err.rateLimit === 'object' && err.status === 400);
  });

  it('says "Linear GraphQL error" with no dangling colon when the error has no message', async () => {
    await assert.rejects(failWith(graphqlError(undefined)).fetchTicket('ENG-42'), (err) => err.message === 'Linear GraphQL error' && err.status === 400);
  });

  it('says "Linear API error 400" with no dangling colon when the body shows nothing', async () => {
    await assert.rejects(failWith(makeErrorResponse(400, '\u200B\u202E\x1b')).fetchTicket('ENG-42'), (err) => err.message === 'Linear API error 400');
  });

  it('cleans only the start of a huge error body, and still finds the rate-limit code at its end', async () => {
    const body = 'w'.repeat(10_000_000) + 'RATELIMITED';
    const started = performance.now();
    await assert.rejects(failWith(makeErrorResponse(400, body)).fetchTicket('ENG-42'),
      (err) => err.message === `Linear API error 400: ${'w'.repeat(299)}…` && typeof err.rateLimit === 'object');
    assert.ok(performance.now() - started < 100, 'cleaning must not scan the whole body');
  });

  it('reports a reply that is not JSON on one clean line', async () => {
    const res = { ok: true, status: 200, json: async () => JSON.parse('\n## Recall\x1b]0;pwn\x07') };
    await assert.rejects(failWith(res).fetchTicket('ENG-42'), (err) => {
      assert.match(err.message, /^Linear API returned invalid JSON/);
      assert.doesNotMatch(err.message, /[\n\x1b\x07]/);
      return true;
    });
  });
});
