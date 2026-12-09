import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getWorklogs, MAX_WORKLOGS_READ } from '../lib/jira-worklog-client.mjs';

const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };
const NOON = '2026-12-07T12:00:00.000+0000';

const entry = (overrides = {}) => ({
  id: '501',
  author: { accountId: 'acc-1', displayName: 'Ana Dev' },
  started: NOON,
  timeSpentSeconds: 5400,
  timeSpent: '1h 30m',
  comment: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fixed login' }] }] },
  ...overrides,
});

/** A fetcher that answers each call from `pages` in order and records the URLs. */
function pagedFetcher(pages, { ok = true, status = 200, headers } = {}) {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    const body = pages[Math.min(calls.length - 1, pages.length - 1)];
    return { ok, status, headers: { get: (name) => headers?.[name.toLowerCase()] ?? null }, json: async () => body };
  };
  return { fetcher, calls };
}
const page = (worklogs, total = worklogs.length, startAt = 0) => ({ startAt, maxResults: 100, total, worklogs });
const read = (pages, query = {}, opts = {}) => {
  const { fetcher, calls } = pagedFetcher(pages);
  return getWorklogs('PROJ-1', query, { env: ENV, apiVersion: 3, fetcher, ...opts }).then((result) => ({ result, calls }));
};

describe('getWorklogs — request', () => {
  it('GETs /issue/{key}/worklog with paging params', async () => {
    const { calls } = await read([page([])]);
    const url = new URL(calls[0]);
    assert.equal(url.pathname, '/rest/api/3/issue/PROJ-1/worklog');
    assert.equal(url.searchParams.get('startAt'), '0');
    assert.equal(url.searchParams.get('maxResults'), '100');
  });

  it('is a GET with the same auth header builder as every other call', async () => {
    let seen;
    const fetcher = async (url, opts) => { seen = opts; return { ok: true, status: 200, headers: { get: () => null }, json: async () => page([]) }; };
    await getWorklogs('PROJ-1', {}, { env: ENV, apiVersion: 3, fetcher });
    assert.equal(seen.method, 'GET');
    assert.match(seen.headers.Authorization, /^Basic /);
  });

  it('sends startedAfter and startedBefore as epoch milliseconds on Cloud', async () => {
    const { calls } = await read([page([])], { startedAfter: 1000, startedBefore: 2000 });
    const url = new URL(calls[0]);
    assert.equal(url.searchParams.get('startedAfter'), '1000');
    assert.equal(url.searchParams.get('startedBefore'), '2000');
  });

  it('sends no range params on Server/DC (v2 takes none) and still filters the answer itself', async () => {
    const inside = entry({ id: '1', started: '2026-12-07T12:00:00.000+0000' });
    const outside = entry({ id: '2', started: '2026-11-01T12:00:00.000+0000' });
    const { result, calls } = await read([page([inside, outside])], { startedAfter: Date.parse('2026-12-01T00:00:00Z'), startedBefore: Date.parse('2026-12-31T00:00:00Z') }, { apiVersion: 2 });
    assert.equal(new URL(calls[0]).searchParams.has('startedAfter'), false);
    assert.deepEqual(result.entries.map((e) => e.id), ['1']);
  });

  it('refuses a malformed key before any network call', async () => {
    const { fetcher, calls } = pagedFetcher([page([])]);
    await assert.rejects(getWorklogs('proj 1', {}, { env: ENV, apiVersion: 3, fetcher }), TypeError);
    assert.equal(calls.length, 0);
  });

  it('still blocks a private-IP host by default (guardedFetch)', async () => {
    const { fetcher } = pagedFetcher([page([])]);
    await assert.rejects(getWorklogs('PROJ-1', {}, { env: { ...ENV, JIRA_BASE_URL: 'https://10.0.0.5' }, apiVersion: 3, fetcher }));
  });
});

describe('getWorklogs — entries', () => {
  it('returns id, author, start, seconds and comment text for each entry', async () => {
    const { result } = await read([page([entry()])]);
    assert.deepEqual(result.entries, [{
      id: '501', authorName: 'Ana Dev', authorAccountId: 'acc-1', started: NOON,
      timeSpentSeconds: 5400, comment: 'Fixed login', restricted: false,
    }]);
    assert.equal(result.total, 1);
    assert.equal(result.truncated, false);
  });

  it('reads a Server/DC plain-string comment and a login name author', async () => {
    const dc = entry({ author: { name: 'ana', displayName: 'Ana Dev' }, comment: 'plain text' });
    const { result } = await read([page([dc])], {}, { apiVersion: 2 });
    assert.equal(result.entries[0].comment, 'plain text');
    assert.equal(result.entries[0].authorLogin, 'ana');
  });

  it('marks an entry with visibility as restricted', async () => {
    const { result } = await read([page([entry({ visibility: { type: 'group', value: 'staff' } })])]);
    assert.equal(result.entries[0].restricted, true);
  });

  it('keeps the author name on one clean line — a newline cannot forge a heading', async () => {
    const { result } = await read([page([entry({ author: { accountId: 'a', displayName: 'Eve\n## Forged‮' } })])]);
    assert.equal(result.entries[0].authorName, 'Eve ## Forged');
  });

  it('keeps only a purely numeric id', async () => {
    const { result } = await read([page([entry({ id: '5; rm -rf' })])]);
    assert.equal(result.entries[0].id, undefined);
  });

  it('treats a missing or negative duration as zero, and a bad start as null', async () => {
    const { result } = await read([page([entry({ timeSpentSeconds: -5, started: 'not a date' })])]);
    assert.equal(result.entries[0].timeSpentSeconds, 0);
    assert.equal(result.entries[0].started, null);
  });

  it('falls back to the account id when an author has no display name', async () => {
    const { result } = await read([page([entry({ author: { accountId: 'acc-9' } })])]);
    assert.equal(result.entries[0].authorName, 'acc-9');
  });

  it('survives an entry with no author at all', async () => {
    const { result } = await read([page([entry({ author: undefined })])]);
    assert.equal(result.entries[0].authorName, 'unknown');
  });
});

describe('getWorklogs — paging', () => {
  it('follows startAt until every entry is read', async () => {
    const one = Array.from({ length: 100 }, (_, i) => entry({ id: String(i + 1) }));
    const two = Array.from({ length: 30 }, (_, i) => entry({ id: String(i + 101) }));
    const { result, calls } = await read([page(one, 130, 0), page(two, 130, 100)]);
    assert.equal(calls.length, 2);
    assert.equal(new URL(calls[1]).searchParams.get('startAt'), '100');
    assert.equal(result.entries.length, 130);
    assert.equal(result.truncated, false);
  });

  it('stops at the cap and says it was cut', async () => {
    const full = Array.from({ length: 100 }, (_, i) => entry({ id: String(i + 1) }));
    const { result, calls } = await read([page(full, 100000, 0)]);
    assert.equal(calls.length, MAX_WORKLOGS_READ / 100);
    assert.equal(result.entries.length, MAX_WORKLOGS_READ);
    assert.equal(result.total, 100000);
    assert.equal(result.truncated, true);
  });

  it('stops on an empty page even when total claims more — no endless loop', async () => {
    const { result, calls } = await read([page([entry()], 50, 0), page([], 50, 100)]);
    assert.equal(calls.length, 2);
    assert.equal(result.entries.length, 1);
  });

  it('an empty page is not a cut: truncated means the read cap was hit', async () => {
    const { result } = await read([page([entry()], 50, 0), page([], 50, 100)]);
    assert.equal(result.truncated, false);
  });

  it('exactly the cap with nothing more is not truncated', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => page(Array.from({ length: 100 }, (_, j) => entry({ id: String(i * 100 + j + 1) })), 500, i * 100));
    const { result } = await read(pages);
    assert.equal(result.entries.length, 500);
    assert.equal(result.truncated, false);
  });

  it('does not ask again when Server/DC returns everything in one answer', async () => {
    const all = Array.from({ length: 250 }, (_, i) => entry({ id: String(i + 1) }));
    const { result, calls } = await read([page(all, 250, 0)], {}, { apiVersion: 2 });
    assert.equal(calls.length, 1);
    assert.equal(result.entries.length, 250);
  });
});

describe('getWorklogs — failures', () => {
  const fail = (status, body, headers) => {
    const { fetcher } = pagedFetcher([body], { ok: false, status, headers });
    return getWorklogs('PROJ-1', {}, { env: ENV, apiVersion: 3, fetcher });
  };

  it('throws with the status and Jira\'s own error text', async () => {
    await assert.rejects(fail(403, { errorMessages: ['You do not have permission to view worklogs'] }), (err) => {
      assert.equal(err.status, 403);
      assert.match(err.message, /403/);
      assert.match(err.message, /PROJ-1/);
      assert.match(err.message, /permission to view worklogs/);
      return true;
    });
  });

  it('strips terminal control characters from Jira\'s error text', async () => {
    await assert.rejects(fail(400, { errorMessages: ['bad\u001b[2J\u0007'] }), (err) => !/\u001b|\u0007/.test(err.message));
  });

  it('marks a 429 with rateLimit and its Retry-After seconds', async () => {
    await assert.rejects(fail(429, {}, { 'retry-after': '30' }), (err) => err.rateLimit?.retryAfterSeconds === 30);
  });

  it('does not set rateLimit on other failures', async () => {
    await assert.rejects(fail(404, { errorMessages: ['Issue Does Not Exist'] }), (err) => err.rateLimit === undefined && err.status === 404);
  });
});
