import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubAdapter, normalizeGitHubIssue, parseGitHubRepo } from '../../lib/adapters/github-adapter.mjs';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const RAW_ISSUE = {
  id: 123456789,
  number: 42,
  title: 'Fix the widget',
  state: 'open',
  body: 'Widget breaks on scroll.',
  user: { login: 'alice' },
  assignee: { login: 'bob' },
  assignees: [{ login: 'bob' }],
  labels: [{ name: 'bug' }, { name: 'priority-high' }],
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-01-16T12:00:00Z',
};

const RAW_COMMENTS = [
  {
    user: { login: 'carol' },
    body: 'Confirmed on Firefox.',
    created_at: '2024-01-15T11:00:00Z',
  },
  {
    user: { login: 'bob' },
    body: 'Working on it.',
    created_at: '2024-01-15T14:00:00Z',
  },
];

const CONN = {
  baseUrl: 'https://github.com/acme/widgets',
  apiToken: 'ghp_test_token',
  ticketPrefixes: ['WGT'],
};

function makeIssueResponse(issue = RAW_ISSUE, status = 200) {
  return { ok: status < 400, status, json: async () => issue };
}

function makeCommentsResponse(comments = RAW_COMMENTS, status = 200) {
  return { ok: status < 400, status, json: async () => comments };
}

// ---------------------------------------------------------------------------
// parseGitHubRepo
// ---------------------------------------------------------------------------
describe('parseGitHubRepo', () => {
  it('extracts owner and repo from standard URL', () => {
    const { owner, repo } = parseGitHubRepo('https://github.com/acme/widgets');
    assert.equal(owner, 'acme');
    assert.equal(repo, 'widgets');
  });

  it('handles trailing slash', () => {
    const { owner, repo } = parseGitHubRepo('https://github.com/acme/widgets/');
    assert.equal(owner, 'acme');
    assert.equal(repo, 'widgets');
  });

  it('throws when repo path is missing', () => {
    assert.throws(() => parseGitHubRepo('https://github.com'), /OWNER\/REPO/);
  });

  it('throws when only owner is present', () => {
    assert.throws(() => parseGitHubRepo('https://github.com/acme'), /OWNER\/REPO/);
  });

  it('throws on invalid URL', () => {
    assert.throws(() => parseGitHubRepo('not-a-url'), /Invalid/i);
  });
});

// ---------------------------------------------------------------------------
// normalizeGitHubIssue
// ---------------------------------------------------------------------------
describe('normalizeGitHubIssue', () => {
  it('maps key using prefix and issue number', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, [], 'WGT');
    assert.equal(t.key, 'WGT-42');
  });

  it('defaults key prefix to GH', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.key, 'GH-42');
  });

  it('maps summary to title', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.summary, 'Fix the widget');
  });

  it('maps type to Issue', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.type, 'Issue');
  });

  it('maps status to GitHub state', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.status, 'open');
  });

  it('maps priority to null (GitHub has none)', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.priority, null);
  });

  it('maps assignee from first assignees entry', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.assignee, 'bob');
  });

  it('maps reporter from user.login', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.reporter, 'alice');
  });

  it('maps description from body', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.description, 'Widget breaks on scroll.');
  });

  it('maps null body to null description', () => {
    const t = normalizeGitHubIssue({ ...RAW_ISSUE, body: null }, []);
    assert.equal(t.description, null);
  });

  it('maps labels array', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.deepEqual(t.labels, ['bug', 'priority-high']);
  });

  it('maps components to empty array', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.deepEqual(t.components, []);
  });

  it('maps linkedIssues to empty array', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.deepEqual(t.linkedIssues, []);
  });

  it('maps attachments to empty array', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.deepEqual(t.attachments, []);
  });

  it('maps comments array', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, RAW_COMMENTS);
    assert.equal(t.comments.length, 2);
    assert.equal(t.comments[0].author, 'carol');
    assert.equal(t.comments[0].body, 'Confirmed on Firefox.');
    assert.equal(t.comments[0].created, '2024-01-15T11:00:00Z');
  });

  it('handles missing assignee gracefully', () => {
    const t = normalizeGitHubIssue({ ...RAW_ISSUE, assignee: null, assignees: [] }, []);
    assert.equal(t.assignee, null);
  });

  it('maps id from raw.id — the internal id ticket_link needs for duplicate_issue_id, distinct from the repo-local number', () => {
    const t = normalizeGitHubIssue(RAW_ISSUE, []);
    assert.equal(t.id, 123456789);
  });
});

// ---------------------------------------------------------------------------
// createGitHubAdapter — type and shape
// ---------------------------------------------------------------------------
describe('createGitHubAdapter', () => {
  it('returns type github', () => {
    const adapter = createGitHubAdapter(CONN, { fetcher: async () => {} });
    assert.equal(adapter.type, 'github');
  });

  it('exposes all four methods', () => {
    const adapter = createGitHubAdapter(CONN, { fetcher: async () => {} });
    assert.equal(typeof adapter.fetchTicket, 'function');
    assert.equal(typeof adapter.fetchCurrentUser, 'function');
    assert.equal(typeof adapter.searchTickets, 'function');
    assert.equal(typeof adapter.fetchStatuses, 'function');
  });

  it('throws when baseUrl has no repo path', () => {
    assert.throws(
      () => createGitHubAdapter({ ...CONN, baseUrl: 'https://github.com' }),
      /OWNER\/REPO/,
    );
  });
});

// ---------------------------------------------------------------------------
// fetchTicket
// ---------------------------------------------------------------------------
describe('fetchTicket', () => {
  it('fetches issue and comments and returns normalized ticket', async () => {
    const calls = [];
    const fetcher = async (url) => {
      calls.push(url);
      if (url.endsWith('/comments')) return makeCommentsResponse();
      return makeIssueResponse();
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const ticket = await adapter.fetchTicket('WGT-42');
    assert.equal(ticket.key, 'WGT-42');
    assert.equal(ticket.summary, 'Fix the widget');
    assert.equal(ticket.comments.length, 2);
  });

  it('calls the correct GitHub API URL', async () => {
    const calls = [];
    const fetcher = async (url) => {
      calls.push(url);
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      return makeIssueResponse();
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await adapter.fetchTicket('WGT-42');
    assert.ok(calls.some(u => u.includes('/repos/acme/widgets/issues/42')), `expected issue URL, got: ${calls}`);
    assert.ok(calls.some(u => u.endsWith('/comments')), `expected comments URL, got: ${calls}`);
  });

  it('sends Authorization header with token', async () => {
    let capturedAuth;
    const fetcher = async (url, opts) => {
      capturedAuth = opts?.headers?.Authorization;
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      return makeIssueResponse();
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await adapter.fetchTicket('WGT-42');
    assert.equal(capturedAuth, 'Bearer ghp_test_token');
  });

  it('throws on non-OK issue response', async () => {
    const fetcher = async (url) => {
      if (url.endsWith('/comments')) return makeCommentsResponse([], 200);
      return makeIssueResponse(RAW_ISSUE, 404);
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.fetchTicket('WGT-99'), /GitHub API error 404/);
  });

  it('uses empty comments array when comments fetch fails', async () => {
    const fetcher = async (url) => {
      if (url.endsWith('/comments')) return makeCommentsResponse([], 403);
      return makeIssueResponse();
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const ticket = await adapter.fetchTicket('WGT-42');
    assert.deepEqual(ticket.comments, []);
  });

  it('extracts issue number from multi-word prefix key', async () => {
    const calls = [];
    const fetcher = async (url) => {
      calls.push(url);
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      return makeIssueResponse();
    };
    const conn = { ...CONN, ticketPrefixes: ['ACME'] };
    const adapter = createGitHubAdapter(conn, { fetcher });
    await adapter.fetchTicket('ACME-42');
    assert.ok(calls.some(u => u.includes('/issues/42')));
  });
});

// ---------------------------------------------------------------------------
// fetchCurrentUser
// ---------------------------------------------------------------------------
describe('fetchCurrentUser', () => {
  it('returns displayName and email', async () => {
    const fetcher = async () => ({
      ok: true,
      json: async () => ({ login: 'alice', name: 'Alice Smith', email: 'alice@example.com' }),
    });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const user = await adapter.fetchCurrentUser();
    assert.equal(user.displayName, 'Alice Smith');
    assert.equal(user.email, 'alice@example.com');
  });

  it('also returns login — the real username needed for assignment, not just a display label', async () => {
    const fetcher = async () => ({
      ok: true,
      json: async () => ({ login: 'alice', name: 'Alice Smith', email: 'alice@example.com' }),
    });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const user = await adapter.fetchCurrentUser();
    assert.equal(user.login, 'alice');
  });

  it('falls back to login when name is null', async () => {
    const fetcher = async () => ({
      ok: true,
      json: async () => ({ login: 'alice', name: null, email: null }),
    });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const user = await adapter.fetchCurrentUser();
    assert.equal(user.displayName, 'alice');
    assert.equal(user.email, null);
  });

  it('throws on non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 401 });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.fetchCurrentUser(), /GitHub API error 401/);
  });
});

// ---------------------------------------------------------------------------
// searchTickets
// ---------------------------------------------------------------------------
describe('searchTickets', () => {
  it('returns normalized tickets from open assigned issues', async () => {
    const fetcher = async () => ({
      ok: true,
      json: async () => [RAW_ISSUE, { ...RAW_ISSUE, number: 43, title: 'Another bug' }],
    });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const tickets = await adapter.searchTickets('assignee = currentUser()');
    assert.equal(tickets.length, 2);
    assert.equal(tickets[0].key, 'WGT-42');
    assert.equal(tickets[1].key, 'WGT-43');
  });

  it('returns empty array when no issues', async () => {
    const fetcher = async () => ({ ok: true, json: async () => [] });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const tickets = await adapter.searchTickets('');
    assert.deepEqual(tickets, []);
  });

  it('calls correct API endpoint', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => [] };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await adapter.searchTickets('');
    assert.ok(capturedUrl.includes('/repos/acme/widgets/issues'), `unexpected URL: ${capturedUrl}`);
    assert.ok(capturedUrl.includes('assignee=me'), `expected assignee=me, got: ${capturedUrl}`);
  });

  it('throws on non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 403 });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.searchTickets(''), /GitHub API error 403/);
  });
});

// ---------------------------------------------------------------------------
// fetchStatuses
// ---------------------------------------------------------------------------
describe('fetchStatuses', () => {
  it('returns open and closed', async () => {
    const adapter = createGitHubAdapter(CONN, { fetcher: async () => {} });
    const statuses = await adapter.fetchStatuses();
    assert.deepEqual(statuses, ['open', 'closed']);
  });
});

// ---------------------------------------------------------------------------
// addComment
// ---------------------------------------------------------------------------
function noHeaders() { return { get: () => null }; }

describe('addComment', () => {
  it('posts to the issue comments endpoint and returns id/url', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, status: 201, headers: noHeaders(), json: async () => ({ id: 555, html_url: 'https://github.com/acme/widgets/issues/42#issuecomment-555' }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.addComment('WGT-42', 'looks good');
    assert.equal(calls[0].url, 'https://api.github.com/repos/acme/widgets/issues/42/comments');
    assert.equal(calls[0].opts.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { body: 'looks good' });
    assert.equal(result.id, '555');
  });

  it('throws with .status on non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 404, headers: noHeaders(), json: async () => ({ message: 'Not Found' }) });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.addComment('WGT-42', 'x'), (err) => err.status === 404);
  });

  it('classifies a primary rate limit (403, remaining=0, no retry-after)', async () => {
    const headers = { get: (k) => (k === 'x-ratelimit-remaining' ? '0' : k === 'x-ratelimit-reset' ? '1700000000' : null) };
    const fetcher = async () => ({ ok: false, status: 403, headers, json: async () => ({}) });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.addComment('WGT-42', 'x'), (err) => err.rateLimit?.kind === 'primary-rate-limit' && err.rateLimit.resetAt === 1700000000);
  });

  it('classifies a secondary rate limit (403 with retry-after)', async () => {
    const headers = { get: (k) => (k === 'retry-after' ? '30' : null) };
    const fetcher = async () => ({ ok: false, status: 403, headers, json: async () => ({}) });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.addComment('WGT-42', 'x'), (err) => err.rateLimit?.kind === 'secondary-rate-limit' && err.rateLimit.retryAfterSeconds === 30);
  });

  it('classifies a secondary rate limit with default backoff (403, no retry-after, remaining not 0)', async () => {
    const headers = { get: () => null };
    const fetcher = async () => ({ ok: false, status: 403, headers, json: async () => ({}) });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.addComment('WGT-42', 'x'), (err) => err.rateLimit?.kind === 'secondary-rate-limit' && err.rateLimit.retryAfterSeconds === 60);
  });
});

// ---------------------------------------------------------------------------
// getTransitions / transition
// ---------------------------------------------------------------------------
describe('getTransitions', () => {
  it('offers "closed" when issue is open', async () => {
    const fetcher = async (url) => {
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      return makeIssueResponse({ ...RAW_ISSUE, state: 'open' });
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const options = await adapter.getTransitions('WGT-42');
    assert.deepEqual(options, [{ id: 'closed', name: 'Close issue', to: 'closed' }]);
  });

  it('offers "open" when issue is closed', async () => {
    const fetcher = async (url) => {
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      return makeIssueResponse({ ...RAW_ISSUE, state: 'closed' });
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const options = await adapter.getTransitions('WGT-42');
    assert.deepEqual(options, [{ id: 'open', name: 'Reopen issue', to: 'open' }]);
  });
});

describe('transition', () => {
  it('PATCHes state and returns executed:true on a valid target', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      if (opts?.method === 'PATCH') return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) };
      return makeIssueResponse({ ...RAW_ISSUE, state: 'open' });
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.transition('WGT-42', 'closed');
    assert.deepEqual(result, { executed: true, to: 'closed' });
    const patch = calls.find(c => c.opts?.method === 'PATCH');
    assert.deepEqual(JSON.parse(patch.opts.body), { state: 'closed' });
  });

  it('is idempotent — returns executed:false when already in target state, no PATCH sent', async () => {
    let patchCalled = false;
    const fetcher = async (url, opts) => {
      if (opts?.method === 'PATCH') patchCalled = true;
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      return makeIssueResponse({ ...RAW_ISSUE, state: 'open' });
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.transition('WGT-42', 'open');
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'already-in-target-state');
    assert.equal(patchCalled, false);
  });

  it('returns executed:false with reason not-found for an unresolvable target', async () => {
    let patchCalled = false;
    const fetcher = async (url, opts) => {
      if (opts?.method === 'PATCH') patchCalled = true;
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      return makeIssueResponse({ ...RAW_ISSUE, state: 'open' });
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.transition('WGT-42', 'in-review');
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'not-found');
    assert.equal(patchCalled, false);
  });

  it('throws with .status on a failed PATCH', async () => {
    const fetcher = async (url, opts) => {
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      if (opts?.method === 'PATCH') return { ok: false, status: 422, headers: noHeaders(), json: async () => ({ message: 'Unprocessable' }) };
      return makeIssueResponse({ ...RAW_ISSUE, state: 'open' });
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.transition('WGT-42', 'closed'), (err) => err.status === 422);
  });
});

// ---------------------------------------------------------------------------
// assignToSelf
// ---------------------------------------------------------------------------
describe('assignToSelf', () => {
  it('PATCHes the issue with the current user login as sole assignee', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith('/user')) return { ok: true, json: async () => ({ login: 'alice', name: 'Alice Smith', email: 'alice@example.com' }) };
      return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.assignToSelf('WGT-42');
    const patch = calls.find(c => c.opts?.method === 'PATCH');
    assert.equal(patch.url, 'https://api.github.com/repos/acme/widgets/issues/42');
    assert.deepEqual(JSON.parse(patch.opts.body), { assignees: ['alice'] });
    assert.equal(result.assignee, 'Alice Smith');
  });

  it('throws with .status on a failed PATCH', async () => {
    const fetcher = async (url, opts) => {
      if (url.endsWith('/user')) return { ok: true, json: async () => ({ login: 'alice' }) };
      return { ok: false, status: 422, headers: noHeaders(), json: async () => ({ message: 'Unprocessable' }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.assignToSelf('WGT-42'), (err) => err.status === 422);
  });

  it('refuses to assign when login is missing — never sends an incomplete assignees array', async () => {
    let patchCalled = false;
    const fetcher = async (url, opts) => {
      if (opts?.method === 'PATCH') patchCalled = true;
      if (url.endsWith('/user')) return { ok: true, json: async () => ({ login: null, name: 'Alice' }) };
      return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.assignToSelf('WGT-42'), /login/);
    assert.equal(patchCalled, false);
  });
});

describe('findCandidates — duplicate-detection candidate search', () => {
  it('queries the GitHub search endpoint scoped to the repo, URL-encoding the search text', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ items: [] }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await adapter.findCandidates('login button broken', 'WGT-42');
    const url = new URL(capturedUrl);
    assert.equal(url.pathname, '/search/issues');
    const q = decodeURIComponent(url.searchParams.get('q'));
    assert.match(q, /repo:acme\/widgets/);
    assert.match(q, /is:issue/);
    assert.match(q, /login button broken/);
  });

  it('neutralizes GitHub search qualifiers embedded in ticket text — a crafted title cannot inject a second repo:/org: scope (CWE-943 confused-deputy regression)', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ items: [] }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await adapter.findCandidates('Login broken repo:evilorg/secret-repo is:pr type:pull', 'WGT-42');
    const q = decodeURIComponent(new URL(capturedUrl).searchParams.get('q'));
    // Only the adapter's own repo:/is:issue qualifiers may survive — ticket
    // text can contribute plain search words, but never colon-qualifier
    // syntax (repo:/org:/is:/type:/etc), since that's the injection vector.
    assert.equal((q.match(/repo:/g) ?? []).length, 1);
    assert.equal((q.match(/is:/g) ?? []).length, 1);
    assert.equal((q.match(/type:/g) ?? []).length, 0);
    assert.ok(!q.includes('secret-repo'), 'no qualifier value with a slash should survive as one token');
  });

  it('caps the search text so long ticket descriptions cannot exceed GitHub search query limits', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ items: [] }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const longText = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
    await adapter.findCandidates(longText, 'WGT-42');
    const q = decodeURIComponent(new URL(capturedUrl).searchParams.get('q'));
    assert.ok(q.length < 300, `query should be capped, got ${q.length} chars`);
  });

  it('normalizes returned items to the standard ticket shape, excluding the source issue', async () => {
    const fetcher = async () => ({
      ok: true,
      json: async () => ({
        items: [
          { number: 42, title: 'Source issue itself', body: '' },
          { number: 7, title: 'Login broken on mobile', body: 'details' },
        ],
      }),
    });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const results = await adapter.findCandidates('login', 'WGT-42');
    assert.equal(results.length, 1);
    assert.equal(results[0].key, 'WGT-7');
    assert.equal(results[0].summary, 'Login broken on mobile');
  });

  it('throws with .status on a failed search request', async () => {
    const fetcher = async () => ({ ok: false, status: 422, headers: noHeaders(), json: async () => ({ message: 'bad query' }) });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.findCandidates('login', 'WGT-1'), (err) => err.status === 422);
  });
});

// ---------------------------------------------------------------------------
// getLinkTypes / linkTo
// ---------------------------------------------------------------------------
describe('getLinkTypes', () => {
  it('returns the static duplicate-only list — GitHub has no generic link-type concept, unlike Jira/Linear', async () => {
    const adapter = createGitHubAdapter(CONN, { fetcher: async () => {} });
    const types = await adapter.getLinkTypes();
    assert.deepEqual(types, ['duplicate']);
  });
});

describe('linkTo', () => {
  it('closes the source issue as a duplicate, resolving the target\'s internal id via fetchTicket', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      if (!opts?.method) return makeIssueResponse({ ...RAW_ISSUE, number: 2, id: 999 });
      return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.linkTo('WGT-42', 'WGT-2', 'duplicate');
    const patch = calls.find(c => c.opts?.method === 'PATCH');
    assert.equal(patch.url, 'https://api.github.com/repos/acme/widgets/issues/42');
    assert.deepEqual(JSON.parse(patch.opts.body), { state: 'closed', state_reason: 'duplicate', duplicate_issue_id: 999 });
    assert.deepEqual(result, { executed: true, closedAsDuplicateOf: 'WGT-2' });
  });

  it('rejects any type other than "duplicate" instead of sending a malformed request', async () => {
    const adapter = createGitHubAdapter(CONN, { fetcher: async () => { throw new Error('should not fetch'); } });
    await assert.rejects(() => adapter.linkTo('WGT-42', 'WGT-2', 'Blocks'), /duplicate/);
  });

  it('throws with .status on a failed PATCH', async () => {
    const fetcher = async (url, opts) => {
      if (url.endsWith('/comments')) return makeCommentsResponse([]);
      if (!opts?.method) return makeIssueResponse({ ...RAW_ISSUE, number: 2, id: 999 });
      return { ok: false, status: 422, headers: noHeaders(), json: async () => ({ message: 'Unprocessable' }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(adapter.linkTo('WGT-42', 'WGT-2', 'duplicate'), (err) => err.status === 422);
  });
});

// ---------------------------------------------------------------------------
// updateFields
// ---------------------------------------------------------------------------
describe('updateFields', () => {
  it('PATCHes title and description together in one call', async () => {
    const calls = [];
    const fetcher = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) }; };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('WGT-42', { title: 'New title', description: 'New body' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/repos/acme/widgets/issues/42');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { title: 'New title', body: 'New body' });
    assert.deepEqual(result, { applied: { title: true, description: true }, errors: {} });
  });

  it('adds labels via the dedicated additive endpoint, never a full-replace call', async () => {
    const calls = [];
    const fetcher = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) }; };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('WGT-42', { addLabels: ['urgent', 'backend'] });
    assert.equal(calls[0].url, 'https://api.github.com/repos/acme/widgets/issues/42/labels');
    assert.equal(calls[0].opts.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { labels: ['urgent', 'backend'] });
    assert.deepEqual(result.applied.addLabels, ['urgent', 'backend']);
  });

  it('removes labels one at a time via DELETE, never a full-replace call', async () => {
    const calls = [];
    const fetcher = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) }; };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('WGT-42', { removeLabels: ['stale', 'wontfix'] });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.github.com/repos/acme/widgets/issues/42/labels/stale');
    assert.equal(calls[0].opts.method, 'DELETE');
    assert.equal(calls[1].url, 'https://api.github.com/repos/acme/widgets/issues/42/labels/wontfix');
    assert.deepEqual(result.applied.removeLabels, ['stale', 'wontfix']);
  });

  it('treats a 404 on label removal as already-absent success, not a failure', async () => {
    const fetcher = async () => ({ ok: false, status: 404, headers: noHeaders(), json: async () => ({ message: 'Label does not exist' }) });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('WGT-42', { removeLabels: ['already-gone'] });
    assert.deepEqual(result.applied.removeLabels, ['already-gone']);
    assert.deepEqual(result.errors, {});
  });

  it('URL-encodes a label name containing special characters in the DELETE path', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) }; };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await adapter.updateFields('WGT-42', { removeLabels: ['needs/review'] });
    assert.equal(capturedUrl, 'https://api.github.com/repos/acme/widgets/issues/42/labels/needs%2Freview');
  });

  it('reports a partial failure — title/description succeed, an independent label op fails — without losing what succeeded', async () => {
    const fetcher = async (url, opts) => {
      if (opts.method === 'PATCH') return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) };
      return { ok: false, status: 422, headers: noHeaders(), json: async () => ({ message: 'Invalid label' }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('WGT-42', { title: 'New title', addLabels: ['bogus-label'] });
    assert.deepEqual(result.applied, { title: true });
    assert.equal(result.errors.addLabels?.status, 422);
  });

  it('attempts every requested field even after an earlier one fails — best-effort, not stop-on-first-error', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push(url);
      if (opts.method === 'PATCH') return { ok: false, status: 422, headers: noHeaders(), json: async () => ({}) };
      return { ok: true, status: 200, headers: noHeaders(), json: async () => ({}) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.updateFields('WGT-42', { title: 'x', addLabels: ['urgent'] });
    assert.ok(calls.some(u => u.endsWith('/labels')), 'label endpoint should still be called after the title PATCH failed');
    assert.deepEqual(result.applied.addLabels, ['urgent']);
    assert.equal(result.errors.title?.status, 422);
  });

  it('rejects a priority change outright — GitHub Issues has no native priority field', async () => {
    const adapter = createGitHubAdapter(CONN, { fetcher: async () => { throw new Error('should not fetch'); } });
    await assert.rejects(() => adapter.updateFields('WGT-42', { priority: 'High' }), /priority/i);
  });
});

describe('createTicket', () => {
  it('POSTs title/body to the repo fixed by the profile — project/type are ignored, repo has no such concept', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, status: 201, headers: noHeaders(), json: async () => ({ id: 987654321, number: 55, html_url: 'https://github.com/acme/widgets/issues/55' }) };
    };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    const result = await adapter.createTicket({ project: 'ignored', type: 'ignored', summary: 'New issue', description: 'Body text.' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/repos/acme/widgets/issues');
    assert.equal(calls[0].opts.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { title: 'New issue', body: 'Body text.' });
    assert.deepEqual(result, { key: 'WGT-55', id: '987654321', url: 'https://github.com/acme/widgets/issues/55' });
  });

  it('omits body entirely when description is not given', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 201, headers: noHeaders(), json: async () => ({ id: 1, number: 1, html_url: '' }) }; };
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await adapter.createTicket({ summary: 'No body' });
    assert.deepEqual(captured, { title: 'No body' });
  });

  it('surfaces a non-OK response via the same rate-limit-aware classification as every other write', async () => {
    const fetcher = async () => ({ ok: false, status: 422, headers: noHeaders(), json: async () => ({ message: 'Validation failed' }) });
    const adapter = createGitHubAdapter(CONN, { fetcher });
    await assert.rejects(() => adapter.createTicket({ summary: 'x' }), (err) => err.status === 422);
  });
});

describe('createGitHubAdapter — no stored-link read-back (ROADMAP 80)', () => {
  it('has no getStoredLink: GitHub has no link direction to verify, so ticket_link prints no read-back line', () => {
    assert.equal(createGitHubAdapter(CONN, { fetcher: async () => {} }).getStoredLink, undefined);
  });
});

describe('lock — GitHub has no parent support', () => {
  it('exposes no setParent, so the parent command refuses GitHub tickets', () => {
    const adapter = createGitHubAdapter(CONN, { fetcher: async () => { throw new Error('no network'); } });
    assert.equal(typeof adapter.setParent, 'undefined');
  });
});

// Lock (#63): output shape before one-line fields were cleaned at the boundary.
describe('normalizeGitHubIssue — boundary lock (#63)', () => {
  it('keeps the benign issue output unchanged (consistency)', () => {
    assert.deepEqual(normalizeGitHubIssue(RAW_ISSUE, RAW_COMMENTS, 'WGT'), {
      key: 'WGT-42', id: 123456789, summary: 'Fix the widget', type: 'Issue', status: 'open', priority: null,
      assignee: 'bob', reporter: 'alice', description: 'Widget breaks on scroll.',
      created: '2024-01-15T10:00:00Z', updated: '2024-01-16T12:00:00Z',
      labels: ['bug', 'priority-high'], components: [],
      comments: RAW_COMMENTS.map(c => ({ author: c.user.login, authorAccountId: null, authorName: c.user.login, body: c.body, created: c.created_at })),
      linkedIssues: [], attachments: [],
    });
  });

  it('keeps the issue body and comment bodies as sent, line breaks included (correctness)', () => {
    const t = normalizeGitHubIssue({ ...RAW_ISSUE, body: 'a\n## b' }, [{ user: { login: 'c' }, body: 'x\n## y' }]);
    assert.equal(t.description, 'a\n## b');
    assert.equal(t.comments[0].body, 'x\n## y');
  });
});

describe('normalizeGitHubIssue — one-line fields cleaned once here (#63)', () => {
  it('leaves no line break in a title, login or label (correctness)', () => {
    const t = normalizeGitHubIssue(
      { ...RAW_ISSUE, title: 'v\n## FORGED-title', user: { login: 'u\n## FORGED-user' }, assignees: [{ login: 'a\n## FORGED-assignee' }], labels: [{ name: 'l\n## FORGED-label' }] },
      [{ user: { login: 'c\n## FORGED-commenter' }, body: 'x' }],
    );
    assert.equal(t.summary, 'v ## FORGED-title');
    assert.equal(t.reporter, 'u ## FORGED-user');
    assert.equal(t.assignee, 'a ## FORGED-assignee');
    assert.deepEqual(t.labels, ['l ## FORGED-label']);
    assert.equal(t.comments[0].author, 'c ## FORGED-commenter');
  });
});

// The reason phrase after the status code is chosen by whatever answered the
// request (a proxy, a captive portal). It must never reach the error message,
// the same rule jira-client follows.
describe('GitHub adapter — failed issue fetch message', () => {
  const failingWith = (statusText) => createGitHubAdapter(CONN, {
    fetcher: async (url) => (url.endsWith('/comments')
      ? makeCommentsResponse([], 200)
      : { ...makeIssueResponse({}, 404), statusText }),
  });

  it('leaves the reason phrase out of the message', async () => {
    await assert.rejects(failingWith('Not Found').fetchTicket('WGT-99'), (err) => err.message === 'GitHub API error 404 fetching WGT-99');
  });

  it('leaves a hostile reason phrase out of the message', async () => {
    const hostile = '\x9b2J\x1b]0;pwn\x07 Forged';
    await assert.rejects(failingWith(hostile).fetchTicket('WGT-99'), (err) => err.message === 'GitHub API error 404 fetching WGT-99');
  });
});
