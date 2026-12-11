import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeTicket, buildAuthHeader, fetchTicket, fetchCurrentUser, searchTickets, fetchStatuses, fetchProjects, fetchIssueTypes, fetchProjectPriorities, fetchRemoteLinks, parseStatusChangedAt, guardedFetch, validateResolvedHost, validateBaseUrl, isSafeRedirectUrl, defaultLookupFor, postComment, getTransitions, postTransition, assignIssue, fetchAssignableUsers, escapeJql, getIssueLinkTypes, postIssueLink, updateIssue, createIssue, DEFAULT_SEARCH_FIELDS } from '../lib/jira-client.mjs';
import { buildMediaNode } from '../lib/adf-converter.mjs';
import { assembleBrief } from '../lib/brief-assembler.mjs';
import { MAX_LABEL_LENGTH } from '../lib/ticket-brief-fields.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, '..', '..', '..', '..', 'fixtures', 'jira-fixtures');
const cloudFixture = JSON.parse(readFileSync(join(fixturesDir, 'PROD-1234-cloud.json'), 'utf8'));
const serverFixture = JSON.parse(readFileSync(join(fixturesDir, 'PROD-1234-server.json'), 'utf8'));

describe('normalizeTicket', () => {
  it('extracts core fields from Cloud fixture JSON', () => {
    const result = normalizeTicket(cloudFixture);
    assert.equal(result.key, 'PROD-1234');
    assert.equal(result.summary, 'Fix payment validation on checkout');
    assert.equal(result.type, 'Bug');
    assert.equal(result.status, 'In Progress');
    assert.equal(result.priority, 'High');
    assert.equal(result.assignee, 'John Dev');
    assert.equal(result.reporter, 'Sarah QA');
    assert.ok(result.description.includes('payment validation'));
  });

  it('extracts comments with author, body, and date', () => {
    const result = normalizeTicket(cloudFixture);
    assert.equal(result.comments.length, 3);
    assert.equal(result.comments[0].author, 'Sarah QA');
    assert.ok(result.comments[0].body.includes('reproduce this consistently'));
    assert.equal(result.comments[0].created, '2026-02-26T09:15:00.000+0000');
  });

  it('extracts linked issues with direction, type, key, and status', () => {
    const result = normalizeTicket(cloudFixture);
    assert.equal(result.linkedIssues.length, 2);
    assert.deepStrictEqual(result.linkedIssues[0], {
      direction: 'outward',
      linkType: 'Blocks',
      linkPhrase: 'blocks',
      key: 'PROD-1235',
      summary: 'Deploy payment hotfix to production',
      status: 'Blocked',
      type: 'Task',
    });
    assert.equal(result.linkedIssues[1].direction, 'inward');
    assert.equal(result.linkedIssues[1].key, 'PROD-1100');
  });

  it('uses the inward phrase for an inward-direction link (linkPhrase reflects the reader\'s own perspective)', () => {
    const result = normalizeTicket(cloudFixture);
    // linkedIssues[1] is inward ("Relates", symmetric wording either direction)
    assert.equal(result.linkedIssues[1].linkType, 'Relates');
    assert.equal(result.linkedIssues[1].linkPhrase, 'relates to');
  });

  it('uses the outward phrase for an outward-direction Duplicate link', () => {
    const raw = {
      key: 'PROJ-1',
      fields: {
        summary: 'S', issuetype: { name: 'Task' }, status: { name: 'Open' },
        comment: { comments: [] }, attachment: [],
        issuelinks: [{
          type: { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
          outwardIssue: { key: 'PROJ-2', fields: { summary: 'Duplicate target', status: { name: 'Open' }, issuetype: { name: 'Bug' } } },
        }],
      },
    };
    const result = normalizeTicket(raw);
    assert.equal(result.linkedIssues[0].linkType, 'Duplicate');
    assert.equal(result.linkedIssues[0].linkPhrase, 'duplicates');
  });

  it('uses the inward phrase for an inward-direction Duplicate link ("is duplicated by")', () => {
    const raw = {
      key: 'PROJ-1',
      fields: {
        summary: 'S', issuetype: { name: 'Task' }, status: { name: 'Open' },
        comment: { comments: [] }, attachment: [],
        issuelinks: [{
          type: { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
          inwardIssue: { key: 'PROJ-3', fields: { summary: 'Original ticket', status: { name: 'Open' }, issuetype: { name: 'Bug' } } },
        }],
      },
    };
    const result = normalizeTicket(raw);
    assert.equal(result.linkedIssues[0].linkType, 'Duplicate');
    assert.equal(result.linkedIssues[0].linkPhrase, 'is duplicated by');
  });

  it('extracts attachments with id, filename, mimeType, size, and content URL', () => {
    const result = normalizeTicket(cloudFixture);
    assert.equal(result.attachments.length, 2);
    assert.equal(result.attachments[0].filename, 'error-screenshot.png');
    assert.equal(result.attachments[0].mimeType, 'image/png');
    assert.equal(result.attachments[0].size, 245000);
    assert.ok(result.attachments[0].content.includes('error-screenshot.png'));
    assert.ok(result.attachments[0].id != null);
    assert.equal(result.attachments[1].filename, 'server-log.txt');
    assert.equal(result.attachments[1].mimeType, 'text/plain');
  });

  it('normalizeTicket — falls back to null for missing mimeType and content', () => {
    const raw = {
      key: 'T-1',
      fields: {
        summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' },
        attachment: [{ id: 'a1', filename: 'file.png', size: 100 }],
      },
    };
    const result = normalizeTicket(raw);
    assert.equal(result.attachments[0].mimeType, null);
    assert.equal(result.attachments[0].content, null);
  });

  it('handles missing optional fields gracefully', () => {
    const minimal = { key: 'TEST-1', fields: { summary: 'Minimal ticket', issuetype: { name: 'Task' }, status: { name: 'Open' } } };
    const result = normalizeTicket(minimal);
    assert.equal(result.key, 'TEST-1');
    assert.equal(result.assignee, null);
    assert.equal(result.reporter, null);
    assert.equal(result.priority, null);
    assert.equal(result.description, null);
    assert.deepStrictEqual(result.comments, []);
    assert.deepStrictEqual(result.linkedIssues, []);
    assert.deepStrictEqual(result.attachments, []);
    assert.deepStrictEqual(result.labels, []);
    assert.deepStrictEqual(result.components, []);
  });

  it('normalizes Server fixture JSON (name field instead of emailAddress)', () => {
    const result = normalizeTicket(serverFixture);
    assert.equal(result.key, 'PROD-1234');
    assert.equal(result.assignee, 'John Dev');
    assert.equal(result.comments[0].author, 'Sarah QA');
    assert.equal(result.comments.length, 3);
    assert.equal(result.linkedIssues.length, 2);
  });

  it('converts ADF description to plain text', () => {
    const adfTicket = {
      key: 'ADF-1',
      fields: {
        summary: 'ADF test',
        issuetype: { name: 'Task' },
        status: { name: 'Open' },
        description: {
          type: 'doc',
          version: 1,
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Description from ADF' }] },
          ],
        },
      },
    };
    const result = normalizeTicket(adfTicket);
    assert.equal(result.description, 'Description from ADF');
  });

  it('converts ADF comment body to plain text', () => {
    const adfTicket = {
      key: 'ADF-2',
      fields: {
        summary: 'ADF comments',
        issuetype: { name: 'Task' },
        status: { name: 'Open' },
        comment: {
          comments: [
            {
              author: { displayName: 'Dev' },
              body: {
                type: 'doc',
                version: 1,
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'Comment from ADF' }] },
                ],
              },
              created: '2026-03-06T10:00:00.000+0000',
            },
          ],
        },
      },
    };
    const result = normalizeTicket(adfTicket);
    assert.equal(result.comments[0].body, 'Comment from ADF');
  });

  it('keeps plain string description unchanged', () => {
    const result = normalizeTicket(cloudFixture);
    assert.equal(typeof result.description, 'string');
    assert.ok(result.description.includes('payment validation'));
  });
});

describe('buildAuthHeader', () => {
  it('builds Basic auth header for Cloud (email + token)', () => {
    const env = { JIRA_EMAIL: 'john@example.com', JIRA_API_TOKEN: 'mytoken123' };
    const result = buildAuthHeader(env);
    const expected = 'Basic ' + Buffer.from('john@example.com:mytoken123').toString('base64');
    assert.equal(result.Authorization, expected);
  });

  it('builds Bearer auth header for Server (PAT)', () => {
    const env = { JIRA_PAT: 'server-pat-token' };
    const result = buildAuthHeader(env);
    assert.equal(result.Authorization, 'Bearer server-pat-token');
  });
});

describe('fetchTicket', () => {
  it('throws descriptive error on HTTP 401', async () => {
    const mockFetch = async () => ({ ok: false, status: 401, statusText: 'Unauthorized' });
    await assert.rejects(
      () => fetchTicket('PROD-1234', {
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'bad' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.ok(err.message.includes('401'));
        assert.ok(err.message.includes('PROD-1234'));
        assert.ok(!err.message.includes('Unauthorized'), 'statusText must not appear in error message');
        return true;
      }
    );
  });

  it('throws descriptive error on HTTP 404', async () => {
    const mockFetch = async () => ({ ok: false, status: 404, statusText: 'Not Found' });
    await assert.rejects(
      () => fetchTicket('PROD-9999', {
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.ok(err.message.includes('404'));
        assert.ok(err.message.includes('PROD-9999'));
        return true;
      }
    );
  });

  it('depth 0: fetches only the target ticket, no linked details', async () => {
    const calls = [];
    const mockFetch = async (url) => {
      calls.push(url);
      return { ok: true, json: async () => cloudFixture };
    };
    const result = await fetchTicket('PROD-1234', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 0,
    });
    assert.equal(calls.length, 1);
    assert.equal(result.linkedTicketDetails, undefined);
  });

  it('depth 1: fetches target + linked tickets with full details', async () => {
    const linkedFixture = { key: 'PROD-1235', fields: { summary: 'Deploy hotfix', issuetype: { name: 'Task' }, status: { name: 'Blocked' }, comment: { comments: [{ author: { displayName: 'PM' }, body: 'Please expedite', created: '2026-03-01T10:00:00.000+0000' }] } } };
    const calls = [];
    const mockFetch = async (url) => {
      calls.push(url);
      if (url.includes('PROD-1235')) return { ok: true, json: async () => linkedFixture };
      if (url.includes('PROD-1100')) return { ok: true, json: async () => ({ key: 'PROD-1100', fields: { summary: 'Refactor cart', issuetype: { name: 'Story' }, status: { name: 'Done' } } }) };
      return { ok: true, json: async () => cloudFixture };
    };
    const result = await fetchTicket('PROD-1234', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 1,
    });
    assert.equal(calls.length, 3); // target + 2 linked
    assert.equal(result.linkedTicketDetails.length, 2);
    assert.equal(result.linkedTicketDetails[0].key, 'PROD-1235');
    assert.equal(result.linkedTicketDetails[0].comments.length, 1);
    assert.equal(result.linkedTicketDetails[0].comments[0].body, 'Please expedite');
  });

  it('hard cap: stops at 15 total tickets regardless of depth', async () => {
    let callCount = 0;
    const makeTicket = (key, linkedKeys) => ({
      key,
      fields: {
        summary: `Ticket ${key}`,
        issuetype: { name: 'Task' },
        status: { name: 'Open' },
        issuelinks: linkedKeys.map(k => ({
          type: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
          outwardIssue: { key: k, fields: { summary: `Ticket ${k}`, status: { name: 'Open' }, issuetype: { name: 'Task' } } },
        })),
      },
    });
    // Root links to 20 tickets
    const linkedKeys = Array.from({ length: 20 }, (_, i) => `T-${i + 1}`);
    const mockFetch = async (url) => {
      callCount++;
      const key = new URL(url).pathname.split('/').pop();
      if (key === 'ROOT') return { ok: true, json: async () => makeTicket('ROOT', linkedKeys) };
      return { ok: true, json: async () => makeTicket(key, []) };
    };
    const result = await fetchTicket('ROOT', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 1,
    });
    assert.ok(callCount <= 15, `Made ${callCount} API calls, expected <= 15`);
  });

  it('uses v3 endpoint when apiVersion is 3', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => cloudFixture };
    };
    await fetchTicket('PROD-1234', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 0,
      apiVersion: 3,
    });
    assert.ok(capturedUrl.includes('/rest/api/3/issue/PROD-1234'), `Expected v3 URL, got: ${capturedUrl}`);
  });

  it('defaults to v2 endpoint for fetchTicket', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => cloudFixture };
    };
    await fetchTicket('PROD-1234', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 0,
    });
    assert.ok(capturedUrl.includes('/rest/api/2/issue/PROD-1234'));
  });

  it('tracks visited keys to avoid circular references', async () => {
    const calls = [];
    // A links to B, B links back to A
    const ticketA = { key: 'A-1', fields: { summary: 'A', issuetype: { name: 'Task' }, status: { name: 'Open' }, issuelinks: [{ type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { key: 'B-1', fields: { summary: 'B', status: { name: 'Open' }, issuetype: { name: 'Task' } } } }] } };
    const ticketB = { key: 'B-1', fields: { summary: 'B', issuetype: { name: 'Task' }, status: { name: 'Open' }, issuelinks: [{ type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { key: 'A-1', fields: { summary: 'A', status: { name: 'Open' }, issuetype: { name: 'Task' } } } }] } };
    const mockFetch = async (url) => {
      calls.push(url);
      if (url.includes('B-1')) return { ok: true, json: async () => ticketB };
      return { ok: true, json: async () => ticketA };
    };
    const result = await fetchTicket('A-1', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 2,
    });
    assert.equal(calls.length, 2); // A-1 then B-1, no re-fetch of A-1
  });

  it('fetches all sibling linked tickets at depth=1', async () => {
    // ROOT links to A, B, C — all should be fetched
    const makeSimple = (key) => ({
      key,
      fields: { summary: key, issuetype: { name: 'Task' }, status: { name: 'Open' }, issuelinks: [] },
    });
    const root = {
      key: 'ROOT',
      fields: {
        summary: 'Root', issuetype: { name: 'Task' }, status: { name: 'Open' },
        issuelinks: ['A-1', 'B-1', 'C-1'].map(k => ({
          type: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
          outwardIssue: { key: k, fields: { summary: k, status: { name: 'Open' }, issuetype: { name: 'Task' } } },
        })),
      },
    };
    const fetched = new Set();
    const mockFetch = async (url) => {
      const key = new URL(url).pathname.split('/').pop();
      fetched.add(key);
      if (key === 'ROOT') return { ok: true, json: async () => root };
      return { ok: true, json: async () => makeSimple(key) };
    };
    const result = await fetchTicket('ROOT', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 1,
    });
    assert.equal(result.linkedTicketDetails.length, 3, 'all 3 siblings must be fetched');
    assert.ok(fetched.has('A-1') && fetched.has('B-1') && fetched.has('C-1'));
  });

  it('fetches a ticket once when it is linked twice with different link types (ROADMAP 80: otherwise the brief repeats its block)', async () => {
    const linkTo = (key, type, phrase) => ({
      type: { name: type, inward: phrase, outward: phrase },
      outwardIssue: { key, fields: { summary: key, status: { name: 'Open' }, issuetype: { name: 'Task' } } },
    });
    const root = {
      key: 'ROOT',
      fields: {
        summary: 'Root', issuetype: { name: 'Task' }, status: { name: 'Open' },
        issuelinks: [linkTo('A-1', 'Blocks', 'blocks'), linkTo('A-1', 'Relates', 'relates to')],
      },
    };
    const fetchedKeys = [];
    const mockFetch = async (url) => {
      const key = new URL(url).pathname.split('/').pop();
      fetchedKeys.push(key);
      if (key === 'ROOT') return { ok: true, json: async () => root };
      return { ok: true, json: async () => ({ key, fields: { summary: key, issuetype: { name: 'Task' }, status: { name: 'Open' }, issuelinks: [] } }) };
    };
    const result = await fetchTicket('ROOT', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 1,
    });
    assert.deepEqual(result.linkedTicketDetails.map(t => t.key), ['A-1']);
    assert.equal(fetchedKeys.filter(k => k === 'A-1').length, 1, 'A-1 must be requested once');
    assert.equal(result.linkedIssues.length, 2, 'both stored links stay on the parent, so both relations can still be shown');
  });

  it('does not fetch the same ticket twice when it appears in multiple sibling link lists', async () => {
    // ROOT → [A, B]; A → [B, C]. B appears in both ROOT's and A's linked list.
    const makeWithLinks = (key, links) => ({
      key,
      fields: {
        summary: key, issuetype: { name: 'Task' }, status: { name: 'Open' },
        issuelinks: links.map(k => ({
          type: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
          outwardIssue: { key: k, fields: { summary: k, status: { name: 'Open' }, issuetype: { name: 'Task' } } },
        })),
      },
    });
    const fetchCounts = {};
    const mockFetch = async (url) => {
      const key = new URL(url).pathname.split('/').pop();
      fetchCounts[key] = (fetchCounts[key] || 0) + 1;
      if (key === 'ROOT') return { ok: true, json: async () => makeWithLinks('ROOT', ['A-1', 'B-1']) };
      if (key === 'A-1') return { ok: true, json: async () => makeWithLinks('A-1', ['B-1', 'C-1']) };
      return { ok: true, json: async () => makeWithLinks(key, []) };
    };
    await fetchTicket('ROOT', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      depth: 2,
    });
    assert.equal(fetchCounts['B-1'], 1, 'B-1 appears in two link lists but must only be fetched once');
  });

  it('sets err.status on HTTP error', async () => {
    const mockFetch = async () => ({ ok: false, status: 404, statusText: 'Not Found' });
    await assert.rejects(
      () => fetchTicket('PROD-9999', {
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.equal(err.status, 404, 'fetchTicket must set err.status for error-classifier routing');
        return true;
      }
    );
  });
});

describe('fetchCurrentUser', () => {
  it('returns normalized user object from Cloud response', async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        accountId: 'abc-123',
        name: null,
        displayName: 'John Dev',
        emailAddress: 'john@example.com',
      }),
    });
    const result = await fetchCurrentUser({
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    assert.equal(result.accountId, 'abc-123');
    assert.equal(result.displayName, 'John Dev');
    assert.equal(result.emailAddress, 'john@example.com');
  });

  it('returns normalized user object from Server response', async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        name: 'jdev',
        displayName: 'John Dev',
      }),
    });
    const result = await fetchCurrentUser({
      env: { JIRA_BASE_URL: 'https://jira.server.com', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    assert.equal(result.name, 'jdev');
    assert.equal(result.displayName, 'John Dev');
    assert.equal(result.accountId, null);
  });

  it('throws on HTTP error', async () => {
    const mockFetch = async () => ({ ok: false, status: 401, statusText: 'Unauthorized' });
    await assert.rejects(
      () => fetchCurrentUser({
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'bad' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.ok(err.message.includes('401'));
        assert.ok(!err.message.includes('Unauthorized'), 'statusText must not appear in error message');
        return true;
      }
    );
  });

  it('uses v3 endpoint when apiVersion is 3', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ accountId: 'abc', displayName: 'Dev' }) };
    };
    await fetchCurrentUser({
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      apiVersion: 3,
    });
    assert.ok(capturedUrl.includes('/rest/api/3/myself'), `Expected v3 URL, got: ${capturedUrl}`);
  });

  it('sets err.status on HTTP error', async () => {
    const mockFetch = async () => ({ ok: false, status: 401, statusText: 'Unauthorized' });
    await assert.rejects(
      () => fetchCurrentUser({
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'bad' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.equal(err.status, 401, 'fetchCurrentUser must set err.status for error-classifier routing');
        return true;
      }
    );
  });
});

describe('searchTickets', () => {
  it('requests the default field list when no override is passed (lock — must not change for the triage/search path)', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ issues: [] }) };
    };
    await searchTickets('assignee = currentUser()', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    const fields = new URL(capturedUrl).searchParams.get('fields');
    assert.equal(fields, DEFAULT_SEARCH_FIELDS);
    assert.ok(!fields.includes('description'), 'default field list must not request description — that would bloat every triage/search response');
  });

  it('LOCK: the default list keeps every field triage already relied on', () => {
    const fields = DEFAULT_SEARCH_FIELDS.split(',');
    for (const name of ['summary', 'status', 'assignee', 'priority', 'issuetype', 'comment', 'updated', 'statuscategorychangedate', 'created']) {
      assert.ok(fields.includes(name), `default search fields lost "${name}"`);
    }
  });

  it('returns each ticket\'s labels — Jira only sends fields it was asked for, and label rules plus the triage push read ticket.labels', async () => {
    // Behaves like Jira: fields.labels is present only when "labels" was requested.
    const mockFetch = async (url) => {
      const requested = new URL(url).searchParams.get('fields').split(',');
      const fields = { summary: 'Labelled', status: { name: 'Open' }, issuetype: { name: 'Task' } };
      if (requested.includes('labels')) fields.labels = ['tmp-test'];
      return { ok: true, json: async () => ({ issues: [{ key: 'CNV1-26', fields }] }) };
    };
    const tickets = await searchTickets('labels is not EMPTY', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    assert.deepEqual(tickets[0].labels, ['tmp-test']);
  });

  it('honors a caller-supplied fields override instead of the default', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ issues: [] }) };
    };
    await searchTickets('assignee = currentUser()', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      fields: `${DEFAULT_SEARCH_FIELDS},description`,
    });
    const fields = new URL(capturedUrl).searchParams.get('fields');
    assert.equal(fields, `${DEFAULT_SEARCH_FIELDS},description`);
  });

  it('constructs correct URL with JQL and normalizes results', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return {
        ok: true,
        json: async () => ({
          issues: [cloudFixture],
        }),
      };
    };
    const result = await searchTickets('assignee = currentUser()', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    assert.ok(capturedUrl.includes('/rest/api/2/search'));
    assert.ok(capturedUrl.includes('assignee'));
    assert.equal(result.length, 1);
    assert.equal(result[0].key, 'PROD-1234');
    assert.equal(result[0].summary, 'Fix payment validation on checkout');
  });

  it('uses v3 endpoint when apiVersion is 3', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return {
        ok: true,
        json: async () => ({ issues: [cloudFixture] }),
      };
    };
    await searchTickets('assignee = currentUser()', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      apiVersion: 3,
    });
    assert.ok(capturedUrl.includes('/rest/api/3/search/jql'), `Expected v3 URL, got: ${capturedUrl}`);
    assert.ok(!capturedUrl.includes('/rest/api/2/'), 'Should not contain v2 path');
  });

  it('defaults to v2 endpoint when apiVersion not specified', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => ({ issues: [] }) };
    };
    await searchTickets('assignee = currentUser()', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    assert.ok(capturedUrl.includes('/rest/api/2/search'));
  });

  it('normalizes ADF description from v3 response', async () => {
    const v3Fixture = {
      key: 'PROJ-1',
      fields: {
        summary: 'Test ticket',
        issuetype: { name: 'Task' },
        status: { name: 'Open' },
        description: {
          type: 'doc',
          version: 1,
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'ADF description text' }] },
          ],
        },
        comment: {
          comments: [
            {
              author: { displayName: 'Alice' },
              body: {
                type: 'doc',
                version: 1,
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'ADF comment body' }] },
                ],
              },
              created: '2026-03-06T10:00:00.000+0000',
            },
          ],
        },
      },
    };
    const mockFetch = async () => ({ ok: true, json: async () => ({ issues: [v3Fixture] }) });
    const result = await searchTickets('test', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      apiVersion: 3,
    });
    assert.equal(result[0].description, 'ADF description text');
    assert.equal(result[0].comments[0].body, 'ADF comment body');
  });

  it('returns empty array for no results', async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({ issues: [] }),
    });
    const result = await searchTickets('assignee = nobody', {
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    assert.equal(result.length, 0);
  });

  it('throws on HTTP error with detail from response body', async () => {
    const mockFetch = async () => ({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({ errorMessages: ["The value 'QA' does not exist for the field 'status'."] }),
    });
    await assert.rejects(
      () => searchTickets('bad jql', {
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.ok(err.message.includes('400'));
        assert.equal(err.status, 400);
        assert.ok(err.detail.includes('QA'));
        return true;
      }
    );
  });

  it('error message does not embed Jira errorMessages content', async () => {
    const mockFetch = async () => ({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({ errorMessages: ["The value 'QA' does not exist for the field 'status'."] }),
    });
    await assert.rejects(
      () => searchTickets('bad jql', {
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.ok(!err.message.includes('does not exist'), 'Jira errorMessages must not be embedded in err.message');
        assert.equal(err.status, 400);
        assert.ok(err.detail.includes('QA'), 'detail should still carry Jira errorMessages for internal use');
        return true;
      }
    );
  });
});

describe('fetchStatuses', () => {
  it('returns deduplicated sorted status names', async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => [
        { name: 'In Progress' },
        { name: 'Done' },
        { name: 'In Progress' },
        { name: 'Code Review' },
      ],
    });
    const result = await fetchStatuses({
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
    });
    assert.deepStrictEqual(result, ['Code Review', 'Done', 'In Progress']);
  });

  it('throws on HTTP error', async () => {
    const mockFetch = async () => ({ ok: false, status: 401, statusText: 'Unauthorized' });
    await assert.rejects(
      () => fetchStatuses({
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'bad' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.ok(err.message.includes('401'));
        assert.ok(!err.message.includes('Unauthorized'), 'statusText must not appear in error message');
        return true;
      }
    );
  });

  it('uses v3 endpoint when apiVersion is 3', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return { ok: true, json: async () => [{ name: 'Open' }] };
    };
    await fetchStatuses({
      env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
      fetcher: mockFetch,
      apiVersion: 3,
    });
    assert.ok(capturedUrl.includes('/rest/api/3/status'), `Expected v3 URL, got: ${capturedUrl}`);
  });

  it('sets err.status on HTTP error', async () => {
    const mockFetch = async () => ({ ok: false, status: 500, statusText: 'Internal Server Error' });
    await assert.rejects(
      () => fetchStatuses({
        env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' },
        fetcher: mockFetch,
      }),
      (err) => {
        assert.equal(err.status, 500, 'fetchStatuses must set err.status for error-classifier routing');
        return true;
      }
    );
  });
});

describe('fetchProjects', () => {
  const ENV = { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' };

  it('v2 uses /rest/api/2/project and returns key-sorted {key, name} pairs', async () => {
    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = url;
      return {
        ok: true,
        json: async () => [
          { key: 'ZETA', name: 'Zeta App' },
          { key: 'ALPHA', name: 'Alpha App' },
        ],
      };
    };
    const result = await fetchProjects({ env: ENV, fetcher: mockFetch, apiVersion: 2 });
    assert.ok(capturedUrl.includes('/rest/api/2/project'), `Expected v2 URL, got: ${capturedUrl}`);
    assert.deepStrictEqual(result, [
      { key: 'ALPHA', name: 'Alpha App' },
      { key: 'ZETA', name: 'Zeta App' },
    ]);
  });

  it('v3 uses /rest/api/3/project/search and paginates until isLast', async () => {
    const urls = [];
    const pages = [
      { values: [{ key: 'AAA', name: 'A' }], isLast: false },
      { values: [{ key: 'BBB', name: 'B' }], isLast: true },
    ];
    const mockFetch = async (url) => {
      urls.push(url);
      return { ok: true, json: async () => pages[urls.length - 1] };
    };
    const result = await fetchProjects({ env: ENV, fetcher: mockFetch, apiVersion: 3 });
    assert.equal(urls.length, 2, 'should request a second page when isLast is false');
    assert.ok(urls[0].includes('/rest/api/3/project/search'), `Expected v3 search URL, got: ${urls[0]}`);
    assert.ok(urls[1].includes('startAt=1'), `second page should advance startAt, got: ${urls[1]}`);
    assert.deepStrictEqual(result.map(p => p.key), ['AAA', 'BBB']);
  });

  it('v3 pagination stops at the page cap even if the server never says isLast', async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls++;
      return { ok: true, json: async () => ({ values: [{ key: `P${calls}`, name: '' }], isLast: false }) };
    };
    await fetchProjects({ env: ENV, fetcher: mockFetch, apiVersion: 3 });
    assert.ok(calls <= 10, `pagination must be capped (made ${calls} requests)`);
  });

  it('v3 stops when a page returns no values', async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls++;
      return { ok: true, json: async () => ({ values: [], isLast: false }) };
    };
    const result = await fetchProjects({ env: ENV, fetcher: mockFetch, apiVersion: 3 });
    assert.equal(calls, 1);
    assert.deepStrictEqual(result, []);
  });

  it('throws with err.status on HTTP error and does not leak statusText', async () => {
    const mockFetch = async () => ({ ok: false, status: 403, statusText: 'Forbidden secret detail' });
    await assert.rejects(
      () => fetchProjects({ env: ENV, fetcher: mockFetch }),
      (err) => {
        assert.equal(err.status, 403, 'fetchProjects must set err.status for error-classifier routing');
        assert.ok(!err.message.includes('secret detail'), 'statusText must not appear in error message');
        return true;
      }
    );
  });

  it('validates the base URL (SSRF guard) before fetching', async () => {
    let fetched = false;
    const mockFetch = async () => { fetched = true; return { ok: true, json: async () => [] }; };
    await assert.rejects(
      () => fetchProjects({ env: { JIRA_BASE_URL: 'https://169.254.169.254', JIRA_PAT: 'tok' }, fetcher: mockFetch }),
    );
    assert.equal(fetched, false, 'must reject private/metadata IPs before any request');
  });

  it('passes AbortSignal to fetcher when timeoutMs is set', async () => {
    let capturedSignal;
    const spyFetch = async (_url, opts) => {
      capturedSignal = opts?.signal;
      return { ok: true, json: async () => [] };
    };
    await fetchProjects({ env: ENV, fetcher: spyFetch, timeoutMs: 5000 });
    assert.ok(capturedSignal instanceof AbortSignal, 'fetchProjects must pass AbortSignal to fetcher');
  });
});

describe('request timeouts', () => {
  const ENV = { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' };

  it('fetchCurrentUser passes AbortSignal to fetcher when timeoutMs is set', async () => {
    let capturedSignal;
    const spyFetch = async (_url, opts) => {
      capturedSignal = opts?.signal;
      return { ok: true, json: async () => ({ accountId: 'u1', displayName: 'Dev', name: 'dev', emailAddress: 'dev@x.com' }) };
    };
    await fetchCurrentUser({ env: ENV, fetcher: spyFetch, timeoutMs: 5000 });
    assert.ok(capturedSignal instanceof AbortSignal, 'fetchCurrentUser must pass AbortSignal to fetcher');
  });

  it('searchTickets passes AbortSignal to fetcher when timeoutMs is set', async () => {
    let capturedSignal;
    const spyFetch = async (_url, opts) => {
      capturedSignal = opts?.signal;
      return { ok: true, json: async () => ({ issues: [] }) };
    };
    await searchTickets('project = TEST', { env: ENV, fetcher: spyFetch, timeoutMs: 5000 });
    assert.ok(capturedSignal instanceof AbortSignal, 'searchTickets must pass AbortSignal to fetcher');
  });

  it('fetchStatuses passes AbortSignal to fetcher when timeoutMs is set', async () => {
    let capturedSignal;
    const spyFetch = async (_url, opts) => {
      capturedSignal = opts?.signal;
      return { ok: true, json: async () => [] };
    };
    await fetchStatuses({ env: ENV, fetcher: spyFetch, timeoutMs: 5000 });
    assert.ok(capturedSignal instanceof AbortSignal, 'fetchStatuses must pass AbortSignal to fetcher');
  });

  it('fetchCurrentUser works without timeoutMs (backward compatible)', async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({ accountId: 'u1', displayName: 'Dev', name: 'dev', emailAddress: 'dev@x.com' }),
    });
    await assert.doesNotReject(() => fetchCurrentUser({ env: ENV, fetcher: mockFetch }));
  });

  it('fetchCurrentUser includes an AbortSignal by default (no explicit timeoutMs)', async () => {
    let capturedOpts;
    const spyFetch = async (_url, opts) => {
      capturedOpts = opts;
      return { ok: true, json: async () => ({ accountId: 'u1', displayName: 'Dev', name: 'dev', emailAddress: 'dev@x.com' }) };
    };
    await fetchCurrentUser({ env: ENV, fetcher: spyFetch });
    assert.ok(capturedOpts?.signal instanceof AbortSignal, 'must include AbortSignal even without explicit timeoutMs');
  });

  it('searchTickets includes an AbortSignal by default (no explicit timeoutMs)', async () => {
    let capturedOpts;
    const spyFetch = async (_url, opts) => {
      capturedOpts = opts;
      return { ok: true, json: async () => ({ issues: [] }) };
    };
    await searchTickets('project = TEST', { env: ENV, fetcher: spyFetch });
    assert.ok(capturedOpts?.signal instanceof AbortSignal, 'must include AbortSignal even without explicit timeoutMs');
  });

  it('fetchTicket includes an AbortSignal by default (no explicit timeoutMs)', async () => {
    let capturedOpts;
    const spyFetch = async (_url, opts) => {
      capturedOpts = opts;
      return { ok: true, json: async () => cloudFixture };
    };
    await fetchTicket('PROD-1234', { env: ENV, fetcher: spyFetch, depth: 0 });
    assert.ok(capturedOpts?.signal instanceof AbortSignal, 'must include AbortSignal even without explicit timeoutMs');
  });
});

// ---------------------------------------------------------------------------
// fetchRemoteLinks
// ---------------------------------------------------------------------------
describe('fetchRemoteLinks', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  const CONFLUENCE_LINK = {
    id: 1,
    application: { type: 'com.atlassian.confluence', name: 'Confluence' },
    object: { url: 'https://example.atlassian.net/wiki/spaces/PROJ/pages/123456/Page+Title', title: 'Page Title' },
  };
  const NON_CONFLUENCE_LINK = {
    id: 2,
    application: { type: 'com.example.other', name: 'Other' },
    object: { url: 'https://example.com/other', title: 'Other Link' },
  };

  it('returns Confluence links from remote links API', async () => {
    const fetcher = async () => ({ ok: true, json: async () => [CONFLUENCE_LINK] });
    const links = await fetchRemoteLinks('PROJ-1', { env: ENV, fetcher });
    assert.equal(links.length, 1);
    assert.equal(links[0].url, CONFLUENCE_LINK.object.url);
    assert.equal(links[0].title, CONFLUENCE_LINK.object.title);
  });

  it('filters out non-Confluence remote links', async () => {
    const fetcher = async () => ({ ok: true, json: async () => [CONFLUENCE_LINK, NON_CONFLUENCE_LINK] });
    const links = await fetchRemoteLinks('PROJ-1', { env: ENV, fetcher });
    assert.equal(links.length, 1);
    assert.equal(links[0].url, CONFLUENCE_LINK.object.url);
  });

  it('returns empty array when no remote links', async () => {
    const fetcher = async () => ({ ok: true, json: async () => [] });
    const links = await fetchRemoteLinks('PROJ-1', { env: ENV, fetcher });
    assert.deepEqual(links, []);
  });

  it('calls the correct remotelink endpoint', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, json: async () => [] }; };
    await fetchRemoteLinks('PROJ-1', { env: ENV, fetcher });
    assert.ok(capturedUrl.includes('/rest/api/2/issue/PROJ-1/remotelink'), `unexpected URL: ${capturedUrl}`);
  });

  it('returns empty array on non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 403, statusText: 'Forbidden' });
    const result = await fetchRemoteLinks('PROJ-1', { env: ENV, fetcher });
    assert.deepEqual(result, []);
  });
});

describe('postComment', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('sends a plain string body on v2 (Server/DC)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ id: '10', self: 'https://x/comment/10' }) }; };
    const result = await postComment('PROJ-1', 'A plain comment.', { env: ENV, apiVersion: 2, fetcher });
    assert.equal(captured.body.body, 'A plain comment.');
    assert.ok(captured.url.includes('/rest/api/2/issue/PROJ-1/comment'));
    assert.equal(result.id, '10');
  });

  it('wraps the body in ADF on v3 (Cloud) — a plain string is rejected by the real API', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, json: async () => ({ id: '11' }) }; };
    await postComment('PROJ-1', 'A cloud comment.', { env: ENV, apiVersion: 3, fetcher });
    assert.equal(captured.body.type, 'doc');
    assert.equal(captured.body.content[0].content[0].text, 'A cloud comment.');
  });

  it('throws with the response status on a non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 403 });
    await assert.rejects(() => postComment('PROJ-1', 'x', { env: ENV, fetcher }), (err) => err.status === 403);
  });

  it('appends extraAdfNodes after the text content on v3 (Cloud) — real inline media', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, json: async () => ({ id: '11' }) }; };
    const mediaNode = buildMediaNode('uuid-1', 'PROJ-1');
    await postComment('PROJ-1', 'See attached', { env: ENV, apiVersion: 3, fetcher, extraAdfNodes: [mediaNode] });
    assert.equal(captured.body.content.length, 2);
    assert.equal(captured.body.content[0].content[0].text, 'See attached');
    assert.deepEqual(captured.body.content[1], mediaNode);
  });

  it('ignores extraAdfNodes on v2 (Server/DC) — plain string body has no ADF structure to append to', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, json: async () => ({ id: '11' }) }; };
    await postComment('PROJ-1', 'See attached', { env: ENV, apiVersion: 2, fetcher, extraAdfNodes: [buildMediaNode('uuid-1', 'PROJ-1')] });
    assert.equal(captured.body, 'See attached');
  });

  it('omitting extraAdfNodes is byte-identical to before this feature', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, json: async () => ({ id: '11' }) }; };
    await postComment('PROJ-1', 'Plain', { env: ENV, apiVersion: 3, fetcher });
    assert.equal(captured.body.content.length, 1);
  });

  it('returns a browsable /browse/{key}?focusedCommentId= url, not Jira\'s internal rest/api self-link (M-1)', async () => {
    const fetcher = async () => ({ ok: true, json: async () => ({ id: '10', self: 'https://example.atlassian.net/rest/api/2/issue/10120/comment/10' }) });
    const result = await postComment('PROJ-1', 'A plain comment.', { env: ENV, apiVersion: 2, fetcher });
    assert.equal(result.url, 'https://example.atlassian.net/browse/PROJ-1?focusedCommentId=10');
  });
});

describe('getTransitions', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('returns the normalized list of valid transitions for this issue', async () => {
    const fetcher = async () => ({ ok: true, json: async () => ({ transitions: [{ id: '21', name: 'In Progress', to: { name: 'In Progress' } }, { id: '31', name: 'Done', to: { name: 'Done' } }] }) });
    const transitions = await getTransitions('PROJ-1', { env: ENV, fetcher });
    assert.deepEqual(transitions, [{ id: '21', name: 'In Progress', to: 'In Progress' }, { id: '31', name: 'Done', to: 'Done' }]);
  });

  it('makes no POST — discovery is read-only', async () => {
    let method;
    const fetcher = async (url, opts) => { method = opts?.method; return { ok: true, json: async () => ({ transitions: [] }) }; };
    await getTransitions('PROJ-1', { env: ENV, fetcher });
    assert.notEqual(method, 'POST');
  });
});

describe('postTransition', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('posts the resolved transition id', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, method: opts.method, body: JSON.parse(opts.body) }; return { ok: true, status: 204 }; };
    await postTransition('PROJ-1', '31', { env: ENV, fetcher });
    assert.equal(captured.method, 'POST');
    assert.deepEqual(captured.body, { transition: { id: '31' } });
    assert.ok(captured.url.includes('/transitions'));
  });

  it('surfaces a 400 (e.g. missing required screen field) with details, never silently swallowed', async () => {
    const fetcher = async () => ({ ok: false, status: 400, json: async () => ({ errors: { customfield_10010: 'Required field' } }) });
    await assert.rejects(
      () => postTransition('PROJ-1', '31', { env: ENV, fetcher }),
      (err) => err.status === 400 && err.details.errors.customfield_10010 === 'Required field',
    );
  });
});

describe('assignIssue', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('PUTs the given assignee payload to the assignee endpoint', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, method: opts.method, body: JSON.parse(opts.body) }; return { ok: true, status: 204 }; };
    await assignIssue('PROJ-1', { accountId: 'acc-123' }, { env: ENV, fetcher, apiVersion: 3 });
    assert.equal(captured.method, 'PUT');
    assert.deepEqual(captured.body, { accountId: 'acc-123' });
    assert.match(captured.url, /\/issue\/PROJ-1\/assignee$/);
  });

  it('sends whatever assignee shape it is given verbatim (Server/DC uses {name} instead)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    await assignIssue('PROJ-1', { name: 'jdoe' }, { env: ENV, fetcher, apiVersion: 2 });
    assert.deepEqual(captured, { name: 'jdoe' });
  });

  it('throws with .status on a non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 404, json: async () => ({ errorMessages: ['User does not exist'] }) });
    await assert.rejects(
      () => assignIssue('PROJ-1', { accountId: 'acc-123' }, { env: ENV, fetcher }),
      (err) => err.status === 404,
    );
  });

  it('goes through validateBaseUrl/guardedFetch like every other write (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(
      () => assignIssue('PROJ-1', { accountId: 'x' }, { env: badEnv, fetcher: async () => ({ ok: true, status: 204 }) }),
      /blocked/,
    );
  });
});

describe('fetchAssignableUsers', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('throws before any request when query is empty — Jira has no "list everyone" mode', async () => {
    let called = false;
    const fetcher = async () => { called = true; return { ok: true, json: async () => [] }; };
    await assert.rejects(
      () => fetchAssignableUsers('PROJ-1', '', { env: ENV, fetcher, apiVersion: 3 }),
      /non-empty query/,
    );
    assert.equal(called, false);
  });

  it('sends issueKey and query as GET params against the v3 endpoint', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, json: async () => [] }; };
    await fetchAssignableUsers('PROJ-1', 'jane', { env: ENV, fetcher, apiVersion: 3 });
    assert.match(capturedUrl, /\/rest\/api\/3\/user\/assignable\/search\?/);
    const params = new URL(capturedUrl).searchParams;
    assert.equal(params.get('issueKey'), 'PROJ-1');
    assert.equal(params.get('query'), 'jane');
  });

  it('also sends the legacy username param on Server/DC (apiVersion 2) — a real live instance ignores query, only filters on username (ROADMAP 65)', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, json: async () => [] }; };
    await fetchAssignableUsers('PROJ-1', 'johnson', { env: ENV, fetcher, apiVersion: 2 });
    const params = new URL(capturedUrl).searchParams;
    assert.equal(params.get('query'), 'johnson');
    assert.equal(params.get('username'), 'johnson');
  });

  it('does not send username on Cloud (apiVersion 3) — query alone is the documented, working filter there', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, json: async () => [] }; };
    await fetchAssignableUsers('PROJ-1', 'jane', { env: ENV, fetcher, apiVersion: 3 });
    assert.equal(new URL(capturedUrl).searchParams.has('username'), false);
  });

  it('normalizes the returned user objects to {accountId, name, displayName}', async () => {
    const fetcher = async () => ({
      ok: true,
      json: async () => [{ accountId: 'acc-1', displayName: 'Jane Dev', emailAddress: 'jane@example.com', avatarUrls: {} }],
    });
    const result = await fetchAssignableUsers('PROJ-1', 'jane', { env: ENV, fetcher, apiVersion: 3 });
    assert.deepEqual(result, [{ accountId: 'acc-1', name: null, displayName: 'Jane Dev' }]);
  });

  it('throws with .status on a non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 400 });
    await assert.rejects(
      () => fetchAssignableUsers('PROJ-1', 'jane', { env: ENV, fetcher, apiVersion: 3 }),
      (err) => err.status === 400,
    );
  });

  it('goes through validateBaseUrl/guardedFetch like every other read (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(
      () => fetchAssignableUsers('PROJ-1', 'jane', { env: badEnv, fetcher: async () => ({ ok: true, json: async () => [] }) }),
      /blocked/,
    );
  });
});

describe('getIssueLinkTypes', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('returns the normalized list of link types for this Jira instance', async () => {
    const fetcher = async () => ({
      ok: true,
      json: async () => ({
        issueLinkTypes: [
          { id: '1000', name: 'Duplicate', inward: 'Duplicated by', outward: 'Duplicates' },
          { id: '1010', name: 'Blocks', inward: 'Blocked by', outward: 'Blocks' },
        ],
      }),
    });
    const types = await getIssueLinkTypes({ env: ENV, fetcher });
    assert.deepEqual(types, [
      { id: '1000', name: 'Duplicate', inward: 'Duplicated by', outward: 'Duplicates' },
      { id: '1010', name: 'Blocks', inward: 'Blocked by', outward: 'Blocks' },
    ]);
  });

  it('makes no POST — discovery is read-only', async () => {
    let method;
    const fetcher = async (url, opts) => { method = opts?.method; return { ok: true, json: async () => ({ issueLinkTypes: [] }) }; };
    await getIssueLinkTypes({ env: ENV, fetcher });
    assert.notEqual(method, 'POST');
  });

  it('throws with .status on a non-OK response', async () => {
    const fetcher = async () => ({ ok: false, status: 500, json: async () => ({}) });
    await assert.rejects(() => getIssueLinkTypes({ env: ENV, fetcher }), (err) => err.status === 500);
  });

  it('goes through validateBaseUrl/guardedFetch (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(() => getIssueLinkTypes({ env: badEnv, fetcher: async () => ({ ok: true, json: async () => ({}) }) }), /blocked/);
  });
});

describe('postIssueLink', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('POSTs source as inwardIssue and target as outwardIssue — backlog #31: live-verified twice against real Jira Cloud (Blocks + Duplicate, both argument orders, cross-checked from both linked issues) that sending source-as-outwardIssue produces the INVERSE real relationship, despite matching the GET-response self-referential convention', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, method: opts.method, body: JSON.parse(opts.body) }; return { ok: true, status: 204 }; };
    await postIssueLink('PROJ-1', 'PROJ-2', 'Duplicate', { env: ENV, fetcher });
    assert.equal(captured.method, 'POST');
    assert.deepEqual(captured.body, { type: { name: 'Duplicate' }, outwardIssue: { key: 'PROJ-2' }, inwardIssue: { key: 'PROJ-1' } });
    assert.ok(captured.url.includes('/issueLink'));
  });

  it('surfaces a non-OK response with details, never silently swallowed', async () => {
    const fetcher = async () => ({ ok: false, status: 400, json: async () => ({ errorMessages: ['bad link type'] }) });
    await assert.rejects(
      () => postIssueLink('PROJ-1', 'PROJ-2', 'Duplicate', { env: ENV, fetcher }),
      (err) => err.status === 400 && err.details.errorMessages[0] === 'bad link type',
    );
  });

  it('goes through validateBaseUrl/guardedFetch (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(
      () => postIssueLink('PROJ-1', 'PROJ-2', 'Duplicate', { env: badEnv, fetcher: async () => ({ ok: true, status: 204 }) }),
      /blocked/,
    );
  });
});

describe('updateIssue', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('PUTs summary/priority under "fields" as plain values (no labels touched)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = { url, method: opts.method, body: JSON.parse(opts.body) }; return { ok: true, status: 204 }; };
    await updateIssue('PROJ-1', { summary: 'New title', priority: 'High' }, { env: ENV, fetcher, apiVersion: 3 });
    assert.equal(captured.method, 'PUT');
    assert.deepEqual(captured.body, { fields: { summary: 'New title', priority: { name: 'High' } } });
    assert.match(captured.url, /\/issue\/PROJ-1$/);
  });

  it('sends description as a plain string on v2 (Server/DC)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    await updateIssue('PROJ-1', { description: 'Plain text.' }, { env: ENV, fetcher, apiVersion: 2 });
    assert.deepEqual(captured, { fields: { description: 'Plain text.' } });
  });

  it('wraps description in ADF on v3 (Cloud) — same conversion postComment already uses', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    await updateIssue('PROJ-1', { description: 'Cloud text.' }, { env: ENV, fetcher, apiVersion: 3 });
    assert.equal(captured.fields.description.type, 'doc');
    assert.equal(captured.fields.description.content[0].content[0].text, 'Cloud text.');
  });

  it('builds a verb-based "update.labels" array for add/remove, never a plain replace', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    await updateIssue('PROJ-1', { addLabels: ['urgent', 'backend'], removeLabels: ['stale'] }, { env: ENV, fetcher });
    assert.deepEqual(captured, { update: { labels: [{ add: 'urgent' }, { add: 'backend' }, { remove: 'stale' }] } });
  });

  it('sends both "fields" and "update" in the same request when both simple fields and labels are given', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    await updateIssue('PROJ-1', { summary: 'Renamed', addLabels: ['urgent'] }, { env: ENV, fetcher });
    assert.deepEqual(captured, { fields: { summary: 'Renamed' }, update: { labels: [{ add: 'urgent' }] } });
  });

  it('omits "fields"/"update" entirely when nothing relevant is given for that key', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    await updateIssue('PROJ-1', { summary: 'Only this' }, { env: ENV, fetcher });
    assert.deepEqual(captured, { fields: { summary: 'Only this' } });
    assert.ok(!('update' in captured));
  });

  it('surfaces a non-OK response with .status and .details, never silently swallowed', async () => {
    const fetcher = async () => ({ ok: false, status: 400, json: async () => ({ errors: { priority: "field 'priority' is not on the appropriate screen" } }) });
    await assert.rejects(
      () => updateIssue('PROJ-1', { priority: 'NotARealPriority' }, { env: ENV, fetcher }),
      (err) => err.status === 400 && err.details.errors.priority.includes('screen'),
    );
  });

  it('goes through validateBaseUrl/guardedFetch like every other write (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(
      () => updateIssue('PROJ-1', { summary: 'x' }, { env: badEnv, fetcher: async () => ({ ok: true, status: 204 }) }),
      /blocked/,
    );
  });
});

describe('fetchIssueTypes', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('v3 (Cloud) reads the "issueTypes" envelope key and maps to {id, name}', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ issueTypes: [{ id: '10001', name: 'Task' }, { id: '10002', name: 'Bug' }], startAt: 0, maxResults: 50, total: 2 }) };
    };
    const result = await fetchIssueTypes('CNV1', { env: ENV, fetcher, apiVersion: 3 });
    assert.match(capturedUrl, /\/issue\/createmeta\/CNV1\/issuetypes/);
    assert.deepEqual(result, [{ id: '10001', name: 'Task' }, { id: '10002', name: 'Bug' }]);
  });

  it('v2 (Server/DC) reads the "values" envelope key — genuinely different from v3, confirmed against the official WADL', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ values: [{ id: '1', name: 'Story' }], last: true, start: 0, size: 1, total: 1 }) };
    };
    const result = await fetchIssueTypes('PROD', { env: ENV, fetcher, apiVersion: 2 });
    assert.match(capturedUrl, /\/issue\/createmeta\/PROD\/issuetypes/);
    assert.deepEqual(result, [{ id: '1', name: 'Story' }]);
  });

  it('URL-encodes the project key', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, status: 200, json: async () => ({ values: [] }) }; };
    await fetchIssueTypes('PROJ WITH SPACE', { env: ENV, fetcher, apiVersion: 2 });
    assert.ok(!capturedUrl.includes(' '), `URL must not contain a raw space: ${capturedUrl}`);
  });

  it('returns an empty array when the project has no issue types configured', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ issueTypes: [] }) });
    const result = await fetchIssueTypes('CNV1', { env: ENV, fetcher, apiVersion: 3 });
    assert.deepEqual(result, []);
  });

  it('surfaces a non-OK response with .status, never silently swallowed', async () => {
    const fetcher = async () => ({ ok: false, status: 400 });
    await assert.rejects(
      () => fetchIssueTypes('BOGUS', { env: ENV, fetcher }),
      (err) => err.status === 400,
    );
  });

  it('goes through validateBaseUrl/guardedFetch like every other read (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(
      () => fetchIssueTypes('CNV1', { env: badEnv, fetcher: async () => ({ ok: true, status: 200, json: async () => ({}) }) }),
      /blocked/,
    );
  });
});

describe('fetchProjectPriorities', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('v3 (Cloud) reads allowedValues off the "fields" envelope — real shape confirmed live against corenexus', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return {
        ok: true, status: 200, json: async () => ({
          fields: [{ fieldId: 'priority', allowedValues: [{ id: '1', name: 'Highest' }, { id: '3', name: 'Medium' }] }],
        }),
      };
    };
    const result = await fetchProjectPriorities('CNV1', '10003', { env: ENV, fetcher, apiVersion: 3 });
    assert.match(capturedUrl, /\/issue\/createmeta\/CNV1\/issuetypes\/10003/);
    assert.deepEqual(result, [{ id: '1', name: 'Highest' }, { id: '3', name: 'Medium' }]);
  });

  it('v2 (Server/DC) reads a genuinely different "values" (paginated-list) envelope — confirmed live against a Server/DC instance; an earlier version wrongly assumed the same "fields" key as v3', async () => {
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return {
        ok: true, status: 200, json: async () => ({
          maxResults: 50, startAt: 0, total: 1, isLast: true,
          values: [{ fieldId: 'priority', allowedValues: [{ id: '1', name: 'Blocker' }] }],
        }),
      };
    };
    const result = await fetchProjectPriorities('WRK', '1', { env: ENV, fetcher, apiVersion: 2 });
    assert.match(capturedUrl, /\/issue\/createmeta\/WRK\/issuetypes\/1/);
    assert.deepEqual(result, [{ id: '1', name: 'Blocker' }]);
  });

  it('v2 ignores a "fields" key even if present — ties the two envelopes to apiVersion, not to whichever key happens to exist', async () => {
    const fetcher = async () => ({
      ok: true, status: 200, json: async () => ({
        fields: [{ fieldId: 'priority', allowedValues: [{ id: '9', name: 'Should not be read on v2' }] }],
      }),
    });
    const result = await fetchProjectPriorities('WRK', '1', { env: ENV, fetcher, apiVersion: 2 });
    assert.deepEqual(result, [], 'v2 must read "values", not silently fall back to "fields"');
  });

  it('returns an empty array when the priority field is absent from this issue type (v3)', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ fields: [{ fieldId: 'summary' }] }) });
    const result = await fetchProjectPriorities('CNV1', '10001', { env: ENV, fetcher, apiVersion: 3 });
    assert.deepEqual(result, []);
  });

  it('returns an empty array when the priority field has no allowedValues (v3)', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ fields: [{ fieldId: 'priority' }] }) });
    const result = await fetchProjectPriorities('CNV1', '10001', { env: ENV, fetcher, apiVersion: 3 });
    assert.deepEqual(result, []);
  });

  it('returns an empty array when the priority field is absent from this issue type (v2)', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ values: [{ fieldId: 'summary' }] }) });
    const result = await fetchProjectPriorities('WRK', '1', { env: ENV, fetcher, apiVersion: 2 });
    assert.deepEqual(result, []);
  });

  it('URL-encodes the project key and issue type id', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, status: 200, json: async () => ({ values: [] }) }; };
    await fetchProjectPriorities('PROJ WITH SPACE', '100 01', { env: ENV, fetcher, apiVersion: 2 });
    assert.ok(!capturedUrl.includes(' '), `URL must not contain a raw space: ${capturedUrl}`);
  });

  it('surfaces a non-OK response with .status, never silently swallowed', async () => {
    const fetcher = async () => ({ ok: false, status: 400 });
    await assert.rejects(
      () => fetchProjectPriorities('BOGUS', '1', { env: ENV, fetcher }),
      (err) => err.status === 400,
    );
  });

  it('goes through validateBaseUrl/guardedFetch like every other read (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(
      () => fetchProjectPriorities('CNV1', '1', { env: badEnv, fetcher: async () => ({ ok: true, status: 200, json: async () => ({}) }) }),
      /blocked/,
    );
  });
});

describe('createIssue', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('POSTs fields.project/issuetype/summary, no description key when omitted', async () => {
    let captured;
    const fetcher = async (url, opts) => {
      captured = { url, method: opts.method, body: JSON.parse(opts.body) };
      return { ok: true, status: 201, json: async () => ({ id: '10001', key: 'PROD-789', self: 'https://example.atlassian.net/rest/api/3/issue/10001' }) };
    };
    const result = await createIssue({ project: 'PROD', type: 'Task', summary: 'New issue' }, { env: ENV, fetcher, apiVersion: 3 });
    assert.equal(captured.method, 'POST');
    assert.deepEqual(captured.body, { fields: { project: { key: 'PROD' }, issuetype: { name: 'Task' }, summary: 'New issue' } });
    assert.match(captured.url, /\/issue$/);
    assert.deepEqual(result, { key: 'PROD-789', id: '10001', url: 'https://example.atlassian.net/browse/PROD-789' });
  });

  it('sends description as a plain string on v2 (Server/DC)', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 201, json: async () => ({ id: '1', key: 'PROD-1', self: '' }) }; };
    await createIssue({ project: 'PROD', type: 'Task', summary: 'S', description: 'Plain text.' }, { env: ENV, fetcher, apiVersion: 2 });
    assert.equal(captured.fields.description, 'Plain text.');
  });

  it('wraps description in ADF on v3 (Cloud) — same conversion updateIssue/postComment already use', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 201, json: async () => ({ id: '1', key: 'PROD-1', self: '' }) }; };
    await createIssue({ project: 'PROD', type: 'Task', summary: 'S', description: 'Cloud text.' }, { env: ENV, fetcher, apiVersion: 3 });
    assert.equal(captured.fields.description.type, 'doc');
    assert.equal(captured.fields.description.content[0].content[0].text, 'Cloud text.');
  });

  it('surfaces a non-OK response with .status and .details — issuetype validity is never pre-checked client-side', async () => {
    const fetcher = async () => ({ ok: false, status: 400, json: async () => ({ errors: { issuetype: "valid issue type is required" } }) });
    await assert.rejects(
      () => createIssue({ project: 'PROD', type: 'NotARealType', summary: 'S' }, { env: ENV, fetcher }),
      (err) => err.status === 400 && err.details.errors.issuetype.includes('issue type'),
    );
  });

  it('goes through validateBaseUrl/guardedFetch like every other write (SSRF guard not bypassed)', async () => {
    const badEnv = { ...ENV, JIRA_BASE_URL: 'https://169.254.169.254' };
    await assert.rejects(
      () => createIssue({ project: 'PROD', type: 'Task', summary: 'S' }, { env: badEnv, fetcher: async () => ({ ok: true, status: 201, json: async () => ({}) }) }),
      /blocked/,
    );
  });
});

// ─── parseStatusChangedAt ──────────────────────────────────────────────────

describe('parseStatusChangedAt', () => {
  const makeHistory = (toString, created, field = 'status') => ({
    created,
    items: [{ field, from: '1', fromString: 'To Do', to: '2', toString }],
  });

  it('returns null when changelog is absent', () => {
    assert.strictEqual(parseStatusChangedAt(undefined, 'In Progress'), null);
  });

  it('returns null when changelog is null', () => {
    assert.strictEqual(parseStatusChangedAt(null, 'In Progress'), null);
  });

  it('returns null when changelog.histories is empty', () => {
    assert.strictEqual(parseStatusChangedAt({ histories: [] }, 'In Progress'), null);
  });

  it('returns null when no history item matches current status', () => {
    const changelog = { histories: [makeHistory('Done', '2026-01-10T10:00:00Z')] };
    assert.strictEqual(parseStatusChangedAt(changelog, 'In Progress'), null);
  });

  it('returns the created date of a matching status transition', () => {
    const changelog = { histories: [makeHistory('In Progress', '2026-01-15T09:00:00Z')] };
    assert.strictEqual(parseStatusChangedAt(changelog, 'In Progress'), '2026-01-15T09:00:00Z');
  });

  it('returns the MOST RECENT matching transition when multiple exist', () => {
    const changelog = {
      histories: [
        makeHistory('In Progress', '2026-01-05T09:00:00Z'),
        makeHistory('Done',        '2026-01-10T10:00:00Z'),
        makeHistory('In Progress', '2026-01-20T08:00:00Z'), // ← most recent re-entry
      ],
    };
    assert.strictEqual(parseStatusChangedAt(changelog, 'In Progress'), '2026-01-20T08:00:00Z');
  });

  it('ignores non-status field changes in history items', () => {
    const changelog = {
      histories: [
        { created: '2026-01-08T10:00:00Z', items: [{ field: 'assignee', from: null, fromString: null, to: 'u1', toString: 'In Progress' }] },
        makeHistory('In Progress', '2026-01-15T09:00:00Z'),
      ],
    };
    assert.strictEqual(parseStatusChangedAt(changelog, 'In Progress'), '2026-01-15T09:00:00Z');
  });

  it('returns null when currentStatus is null', () => {
    const changelog = { histories: [makeHistory('In Progress', '2026-01-15T09:00:00Z')] };
    assert.strictEqual(parseStatusChangedAt(changelog, null), null);
  });
});

// ─── normalizeTicket — statusChangedAt ────────────────────────────────────

describe('normalizeTicket — statusChangedAt', () => {
  it('is null when raw has no changelog', () => {
    const raw = JSON.parse(JSON.stringify(cloudFixture));
    delete raw.changelog;
    const result = normalizeTicket(raw);
    assert.strictEqual(result.statusChangedAt, null);
  });

  it('falls back to ticket.created when changelog.histories is empty (ticket never transitioned)', () => {
    const raw = { ...cloudFixture, changelog: { histories: [] } };
    const result = normalizeTicket(raw);
    // No transitions → ticket has been in current status since creation
    assert.strictEqual(result.statusChangedAt, cloudFixture.fields.created);
  });

  it('is set to transition created date when matching history exists', () => {
    const currentStatus = normalizeTicket(cloudFixture).status;
    const raw = {
      ...cloudFixture,
      changelog: {
        histories: [{
          created: '2026-03-01T12:00:00Z',
          items: [{ field: 'status', from: '1', fromString: 'To Do', to: '2', toString: currentStatus }],
        }],
      },
    };
    const result = normalizeTicket(raw);
    assert.strictEqual(result.statusChangedAt, '2026-03-01T12:00:00Z');
  });

  it('falls back to ticket.created when changelog present but no matching transition', () => {
    const raw = {
      ...cloudFixture,
      changelog: {
        histories: [{
          created: '2026-01-01T00:00:00Z',
          items: [{ field: 'status', from: '1', fromString: 'To Do', to: '99', toString: 'Done' }],
        }],
      },
    };
    const result = normalizeTicket(raw);
    // No matching transition for current status → falls back to ticket.created
    assert.strictEqual(result.statusChangedAt, cloudFixture.fields.created);
  });
});

// ─── searchTickets — expandChangelog opt ─────────────────────────────────

describe('searchTickets — expandChangelog opt', () => {
  const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_EMAIL: 'u@e.com', JIRA_API_TOKEN: 'tok' };

  function makeFetcher(onUrl) {
    return async (url) => {
      onUrl(url);
      return {
        ok: true,
        json: async () => ({ issues: [] }),
      };
    };
  }

  it('does NOT include expand=changelog by default', async () => {
    let capturedUrl = '';
    await searchTickets('project = PROJ', { env: ENV, fetcher: makeFetcher(u => { capturedUrl = u; }) });
    assert.ok(!capturedUrl.includes('expand'), `should not include expand, got: ${capturedUrl}`);
  });

  it('includes expand=changelog when expandChangelog opt is true', async () => {
    let capturedUrl = '';
    await searchTickets('project = PROJ', { env: ENV, expandChangelog: true, fetcher: makeFetcher(u => { capturedUrl = u; }) });
    assert.ok(capturedUrl.includes('expand=changelog'), `expected expand=changelog in: ${capturedUrl}`);
  });
});

// ─── fetchTicket — expandChangelog opt ──────────────────────────────────

describe('fetchTicket — expandChangelog opt', () => {
  const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_EMAIL: 'u@e.com', JIRA_API_TOKEN: 'tok' };

  function makeFetcher(onUrl) {
    return async (url) => {
      onUrl(url);
      return {
        ok: true,
        json: async () => ({ key: 'PROJ-1', fields: { summary: 'Test', status: { name: 'In Progress' }, issuetype: { name: 'Story' }, assignee: null, priority: null, reporter: null, description: null, created: '2026-01-01T00:00:00Z', updated: '2026-01-01T00:00:00Z', labels: [], components: [], comment: { comments: [] }, issuelinks: [], attachment: [] } }),
      };
    };
  }

  it('does NOT include expand=changelog by default', async () => {
    let capturedUrl = '';
    await fetchTicket('PROJ-1', { env: ENV, fetcher: makeFetcher(u => { capturedUrl = u; }) });
    assert.ok(!capturedUrl.includes('changelog'), `should not include the changelog, got: ${capturedUrl}`);
  });

  it('includes expand=changelog when expandChangelog opt is true', async () => {
    let capturedUrl = '';
    await fetchTicket('PROJ-1', { env: ENV, expandChangelog: true, fetcher: makeFetcher(u => { capturedUrl = u; }) });
    assert.ok(capturedUrl.includes('expand=changelog'), `expected expand=changelog in: ${capturedUrl}`);
  });

  it('does NOT propagate expandChangelog to linked ticket fetches', async () => {
    const capturedUrls = [];
    const fetcher = async (url) => {
      capturedUrls.push(url);
      return {
        ok: true,
        json: async () => ({
          key: capturedUrls.length === 1 ? 'PROJ-1' : 'PROJ-2',
          fields: {
            summary: 'Test', status: { name: 'In Progress' }, issuetype: { name: 'Story' },
            assignee: null, priority: null, reporter: null, description: null,
            created: '2026-01-01T00:00:00Z', updated: '2026-01-01T00:00:00Z',
            labels: [], components: [], comment: { comments: [] }, attachment: [],
            issuelinks: capturedUrls.length === 1
              ? [{ type: { name: 'blocks' }, outwardIssue: { key: 'PROJ-2', fields: { summary: 'Linked', status: { name: 'Done' }, issuetype: { name: 'Task' } } } }]
              : [],
          },
        }),
      };
    };
    await fetchTicket('PROJ-1', { env: ENV, expandChangelog: true, depth: 1, fetcher });
    // Root ticket should have changelog expand
    assert.ok(capturedUrls[0].includes('expand=changelog'), `root should have expand, got: ${capturedUrls[0]}`);
    // Linked ticket must NOT have changelog expand
    if (capturedUrls.length > 1) {
      assert.ok(!capturedUrls[1].includes('expand'), `linked ticket should not have expand, got: ${capturedUrls[1]}`);
    }
  });
});

describe('parseSprint — via normalizeTicket', () => {
  // What Jira sends beside the fields on `expand=schema`; here the Sprint field is customfield_10020.
  const SPRINT_AT_10020 = { customfield_10020: { type: 'array', custom: 'com.pyxis.greenhopper.jira:gh-sprint' } };

  it('shows the sprint in the brief of a fetched ticket', async () => {
    const body = {
      key: 'T-1',
      schema: SPRINT_AT_10020,
      fields: { summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' }, customfield_10020: [{ id: 1, name: 'Sprint 12', state: 'active' }] },
    };
    const ticket = await fetchTicket('T-1', {
      env: { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'tok' },
      depth: 0,
      fetcher: async () => ({ ok: true, json: async () => body }),
    });
    assert.match(assembleBrief(ticket), /\*\*Sprint:\*\* Sprint 12\b/);
  });

  it('extracts sprint name from Cloud v3 array (active sprint)', () => {
    const raw = {
      key: 'T-1',
      schema: SPRINT_AT_10020,
      fields: {
        summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' },
        customfield_10020: [
          { id: 1, name: 'Sprint 11', state: 'closed' },
          { id: 2, name: 'Sprint 12', state: 'active' },
        ],
      },
    };
    assert.equal(normalizeTicket(raw).sprint, 'Sprint 12');
  });

  it('falls back to last sprint when none is active (Cloud v3)', () => {
    const raw = {
      key: 'T-1',
      schema: SPRINT_AT_10020,
      fields: {
        summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Done' },
        customfield_10020: [
          { id: 1, name: 'Sprint 10', state: 'closed' },
          { id: 2, name: 'Sprint 11', state: 'closed' },
        ],
      },
    };
    assert.equal(normalizeTicket(raw).sprint, 'Sprint 11');
  });

  it('extracts sprint name from Jira Server serialised string', () => {
    const raw = {
      key: 'T-1',
      schema: SPRINT_AT_10020,
      fields: {
        summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' },
        customfield_10020: 'com.atlassian.greenhopper.service.sprint.Sprint@1a2b[id=5,rapidViewId=1,state=ACTIVE,name=Sprint 12,startDate=2026-05-01,endDate=2026-05-14,goal=]',
      },
    };
    assert.equal(normalizeTicket(raw).sprint, 'Sprint 12');
  });

  it('returns null when customfield_10020 is absent', () => {
    const raw = { key: 'T-1', schema: SPRINT_AT_10020, fields: { summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' } } };
    assert.equal(normalizeTicket(raw).sprint, null);
  });

  it('returns null when customfield_10020 is null', () => {
    const raw = { key: 'T-1', schema: SPRINT_AT_10020, fields: { summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' }, customfield_10020: null } };
    assert.equal(normalizeTicket(raw).sprint, null);
  });

  it('returns null when Cloud array is empty', () => {
    const raw = { key: 'T-1', schema: SPRINT_AT_10020, fields: { summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' }, customfield_10020: [] } };
    assert.equal(normalizeTicket(raw).sprint, null);
  });
});

// ---------------------------------------------------------------------------
// guardedFetch — redirect refusal (audit 2026-07-07 §4.1)
// ---------------------------------------------------------------------------
function makeHeaders(map = {}) {
  return { get: (k) => map[k.toLowerCase()] ?? null };
}

describe('guardedFetch — redirect refusal', () => {
  it('refuses 302 redirect to blocked metadata endpoint', async () => {
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return { status: 302, headers: makeHeaders({ location: 'http://169.254.169.254/latest/meta-data' }) };
    };
    await assert.rejects(
      () => guardedFetch('https://jira.example.com/rest/api/2/myself', {}, { fetcher, lookup: null }),
      /refusing to follow/
    );
    assert.equal(calls, 1, 'fetcher must be called exactly once — no follow attempt');
  });

  it('refuses redirect to ANY host, even a safe-looking one', async () => {
    const fetcher = async () => ({ status: 302, headers: makeHeaders({ location: 'https://other.example.com/api' }) });
    await assert.rejects(
      () => guardedFetch('https://jira.example.com/rest/api/2/myself', {}, { fetcher, lookup: null }),
      /refusing to follow/
    );
    await assert.rejects(
      () => guardedFetch('https://jira.example.com/rest/api/2/myself', {}, { fetcher, lookup: null }),
      /check JIRA_BASE_URL/
    );
  });

  it('refuses redirect with missing Location header', async () => {
    const fetcher = async () => ({ status: 302, headers: makeHeaders() });
    await assert.rejects(
      () => guardedFetch('https://jira.example.com/rest/api/2/myself', {}, { fetcher, lookup: null }),
      /unknown host/
    );
  });

  it('redirect error contains hostname only — no path, no query', async () => {
    const fetcher = async () => ({ status: 302, headers: makeHeaders({ location: 'https://evil.example.com/steal?token=SECRET123' }) });
    try {
      await guardedFetch('https://jira.example.com/rest/api/2/myself', {}, { fetcher, lookup: null });
      assert.fail('expected rejection');
    } catch (err) {
      assert.ok(err.message.includes('evil.example.com'), 'must name the hostname');
      assert.ok(!err.message.includes('SECRET123'), 'must not leak query token');
      assert.ok(!err.message.includes('/steal'), 'must not leak path');
    }
  });

  it('sets err.status to the redirect status', async () => {
    const fetcher = async () => ({ status: 302, headers: makeHeaders({ location: 'https://other.example.com/x' }) });
    try {
      await guardedFetch('https://jira.example.com/rest/api/2/myself', {}, { fetcher, lookup: null });
      assert.fail('expected rejection');
    } catch (err) {
      assert.equal(err.status, 302);
    }
  });

  it('forces redirect:manual on the underlying fetch', async () => {
    let capturedOpts;
    const fetcher = async (_url, opts) => {
      capturedOpts = opts;
      return { ok: true, status: 200, json: async () => ({}) };
    };
    await guardedFetch('https://jira.example.com/rest/api/2/myself', { headers: { Authorization: 'Bearer x' } }, { fetcher, lookup: null });
    assert.equal(capturedOpts.redirect, 'manual');
  });

  it('passes non-redirect responses through untouched', async () => {
    const sentinel = { ok: true, status: 200, json: async () => ({ foo: 'bar' }) };
    const fetcher = async () => sentinel;
    const result = await guardedFetch('https://jira.example.com/rest/api/2/myself', {}, { fetcher, lookup: null });
    assert.strictEqual(result, sentinel);
  });

  it('fetchTicket refuses redirects end-to-end', async () => {
    const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'tok' };
    const fetcher = async () => ({ status: 302, headers: makeHeaders({ location: 'https://internal.example.com/x' }) });
    await assert.rejects(
      () => fetchTicket('T-1', { env: ENV, fetcher, depth: 0 }),
      /refusing to follow/
    );
  });

  it('fetchCurrentUser refuses redirects end-to-end', async () => {
    const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'tok' };
    const fetcher = async () => ({ status: 302, headers: makeHeaders({ location: 'https://internal.example.com/x' }) });
    await assert.rejects(
      () => fetchCurrentUser({ env: ENV, fetcher }),
      /refusing to follow/
    );
  });
});

// ---------------------------------------------------------------------------
// validateResolvedHost — DNS rebinding guard (audit 2026-07-07 §4.1)
// ---------------------------------------------------------------------------
describe('validateResolvedHost — DNS rebinding guard', () => {
  it('throws when hostname resolves to loopback', async () => {
    const lookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await assert.rejects(() => validateResolvedHost('sneaky.example.com', lookup), /blocked address/);
  });

  it('throws when hostname resolves to AWS metadata endpoint', async () => {
    const lookup = async () => [{ address: '169.254.169.254', family: 4 }];
    await assert.rejects(() => validateResolvedHost('sneaky2.example.com', lookup), /blocked address/);
  });

  it('throws when ANY of multiple resolved addresses is blocked', async () => {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }];
    await assert.rejects(() => validateResolvedHost('multi.example.com', lookup), /blocked address/);
  });

  it('throws on IPv6 loopback and IPv4-mapped loopback', async () => {
    const lookupV6 = async () => [{ address: '::1', family: 6 }];
    await assert.rejects(() => validateResolvedHost('v6.example.com', lookupV6), /blocked address/);
    const lookupMapped = async () => [{ address: '::ffff:127.0.0.1', family: 6 }];
    await assert.rejects(() => validateResolvedHost('mapped.example.com', lookupMapped), /blocked address/);
  });

  it('passes public addresses', async () => {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    await assert.doesNotReject(() => validateResolvedHost('public.example.com', lookup));
  });

  it('resolver errors fail closed', async () => {
    const lookup = async () => { throw new Error('ENOTFOUND'); };
    await assert.rejects(() => validateResolvedHost('missing.example.com', lookup), /ENOTFOUND/);
  });

  it('no-op when lookup is null', async () => {
    await assert.doesNotReject(() => validateResolvedHost('anything.invalid', null));
    const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'tok' };
    const fetcher = async () => ({ ok: true, status: 200, json: async () => cloudFixture });
    await assert.doesNotReject(() => fetchTicket('PROD-1234', { env: ENV, fetcher, depth: 0 }));
  });

  it('dedupes genuinely concurrent lookups for the same hostname+resolver', async () => {
    // Two calls in flight at the SAME instant (e.g. Promise.all over linked-ticket
    // fetches) must share one resolution — this is what the cache exists for.
    let calls = 0;
    const lookup = async () => { calls++; return [{ address: '93.184.216.34', family: 4 }]; };
    await Promise.all([
      validateResolvedHost('concurrent.example.com', lookup),
      validateResolvedHost('concurrent.example.com', lookup),
    ]);
    assert.equal(calls, 1, 'concurrent calls for the same hostname must dedupe to one lookup');
  });

  it('re-resolves on sequential calls after the first has settled (closes rebinding window)', async () => {
    // A cache that never expires would trust the FIRST resolution for the entire
    // process lifetime — giving a DNS-rebinding attacker the whole CLI run's
    // wall-clock duration to flip the record, not just a single-request race.
    let calls = 0;
    const lookup = async () => { calls++; return [{ address: '93.184.216.34', family: 4 }]; };
    await validateResolvedHost('sequential.example.com', lookup);
    await validateResolvedHost('sequential.example.com', lookup);
    assert.equal(calls, 2, 'a second call after the first settles must re-resolve, not reuse a stale verdict');
  });

  it('re-resolves and blocks when a hostname rebinds between sequential calls', async () => {
    let call = 0;
    const lookup = async () => {
      call++;
      return call === 1
        ? [{ address: '93.184.216.34', family: 4 }]   // first call: public, passes
        : [{ address: '127.0.0.1', family: 4 }];       // second call: rebound to loopback
    };
    await assert.doesNotReject(() => validateResolvedHost('rebinder.example.com', lookup));
    await assert.rejects(() => validateResolvedHost('rebinder.example.com', lookup), /blocked address/);
  });

  it('fetchTicket rejects before fetching when DNS-blocked', async () => {
    const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'tok' };
    let fetcherCalled = false;
    const fetcher = async () => { fetcherCalled = true; return { ok: true, status: 200, json: async () => cloudFixture }; };
    const lookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await assert.rejects(() => fetchTicket('T-1', { env: ENV, fetcher, lookup, depth: 0 }), /blocked address/);
    assert.equal(fetcherCalled, false, 'fetcher must never be called when DNS validation fails');
  });

  it('blocks IPv6 ULA fd00::/8 (real-world Docker/K8s/router range)', async () => {
    const lookup = async () => [{ address: 'fd12:3456:789a::1', family: 6 }];
    await assert.rejects(() => validateResolvedHost('ula.example.com', lookup), /blocked address/);
  });

  it('blocks IPv6 link-local across the full fe80::/10 range, not just the fe80 literal', async () => {
    const lookupFe90 = async () => [{ address: 'fe90::1', family: 6 }];
    await assert.rejects(() => validateResolvedHost('linklocal1.example.com', lookupFe90), /blocked address/);
    const lookupFeb0 = async () => [{ address: 'feb0::1', family: 6 }];
    await assert.rejects(() => validateResolvedHost('linklocal2.example.com', lookupFeb0), /blocked address/);
  });

  it('blocks the full 0.0.0.0/8 range, not just the literal 0.0.0.0', async () => {
    const lookup = async () => [{ address: '0.1.2.3', family: 4 }];
    await assert.rejects(() => validateResolvedHost('zero.example.com', lookup), /blocked address/);
  });

  it('blocks 100.64.0.0/10 Carrier-Grade NAT range', async () => {
    const lookup = async () => [{ address: '100.70.1.1', family: 4 }];
    await assert.rejects(() => validateResolvedHost('cgn.example.com', lookup), /blocked address/);
  });

  it('does not over-block addresses just outside the CGN range', async () => {
    const lookupBelow = async () => [{ address: '100.63.1.1', family: 4 }];
    await assert.doesNotReject(() => validateResolvedHost('below-cgn.example.com', lookupBelow));
    const lookupAbove = async () => [{ address: '100.128.1.1', family: 4 }];
    await assert.doesNotReject(() => validateResolvedHost('above-cgn.example.com', lookupAbove));
  });
});

describe('validateBaseUrl / isSafeRedirectUrl — blocklist coverage', () => {
  it('allows a normal public HTTPS hostname (regression guard)', () => {
    assert.doesNotThrow(() => validateBaseUrl('https://jira.example.com'));
    assert.equal(isSafeRedirectUrl('https://cdn.example.com/file.pdf'), true);
  });

  it('blocks IPv6 ULA fd00::/8', () => {
    assert.throws(() => validateBaseUrl('https://[fd12:3456:789a::1]'), /blocked/);
    assert.equal(isSafeRedirectUrl('https://[fd12:3456:789a::1]/x'), false);
  });

  it('blocks fc-prefixed ULA addresses beyond the literal fc00', () => {
    assert.throws(() => validateBaseUrl('https://[fc01::1]'), /blocked/);
  });

  it('blocks the full fe80::/10 link-local range', () => {
    assert.throws(() => validateBaseUrl('https://[fe90::1]'), /blocked/);
    assert.throws(() => validateBaseUrl('https://[feb0::1]'), /blocked/);
  });

  it('blocks the full 0.0.0.0/8 range', () => {
    assert.throws(() => validateBaseUrl('https://0.1.2.3'), /blocked/);
  });

  it('blocks 100.64.0.0/10 Carrier-Grade NAT range and allows addresses just outside it', () => {
    assert.throws(() => validateBaseUrl('https://100.70.1.1'), /blocked/);
    assert.doesNotThrow(() => validateBaseUrl('https://100.63.1.1'));
    assert.doesNotThrow(() => validateBaseUrl('https://100.128.1.1'));
  });

  it('blocks localhost with a trailing FQDN dot', () => {
    assert.throws(() => validateBaseUrl('https://localhost.'), /blocked/);
    assert.equal(isSafeRedirectUrl('https://localhost./x'), false);
  });
});

describe('allowPrivateIp — VPN-gated on-prem Jira trust exception', () => {
  it('validateResolvedHost skips the DNS lookup entirely when allowPrivateIp is true', async () => {
    let calls = 0;
    const lookup = async () => { calls++; return [{ address: '10.61.20.32', family: 4 }]; };
    await assert.doesNotReject(() => validateResolvedHost('onprem.example.com', lookup, true));
    assert.equal(calls, 0, 'must not perform the DNS lookup at all when trust is already established');
  });

  it('validateResolvedHost still blocks a private-IP resolution by default (regression)', async () => {
    const lookup = async () => [{ address: '10.61.20.32', family: 4 }];
    await assert.rejects(() => validateResolvedHost('onprem2.example.com', lookup), /blocked address/);
  });

  it('validateResolvedHost throws a typed PRIVATE_IP_BLOCKED error carrying hostname and address', async () => {
    const lookup = async () => [{ address: '10.61.20.32', family: 4 }];
    try {
      await validateResolvedHost('typed.example.com', lookup);
      assert.fail('expected validateResolvedHost to throw');
    } catch (err) {
      assert.equal(err.code, 'PRIVATE_IP_BLOCKED');
      assert.equal(err.blockedHostname, 'typed.example.com');
      assert.equal(err.blockedAddress, '10.61.20.32');
    }
  });

  it('validateBaseUrl skips the blocklist check when allowPrivateIp is true', () => {
    assert.doesNotThrow(() => validateBaseUrl('https://10.61.20.32', true));
    assert.doesNotThrow(() => validateBaseUrl('https://localhost', true));
  });

  it('validateBaseUrl still enforces HTTPS even when allowPrivateIp is true', () => {
    assert.throws(() => validateBaseUrl('http://10.61.20.32', true), /HTTPS/);
  });

  it('validateBaseUrl still blocks by default when allowPrivateIp is omitted (regression)', () => {
    assert.throws(() => validateBaseUrl('https://10.61.20.32'), /blocked/);
  });

  it('validateBaseUrl throws a typed PRIVATE_IP_BLOCKED error with a null address (string check, no resolution)', () => {
    try {
      validateBaseUrl('https://10.61.20.32');
      assert.fail('expected validateBaseUrl to throw');
    } catch (err) {
      assert.equal(err.code, 'PRIVATE_IP_BLOCKED');
      assert.equal(err.blockedHostname, '10.61.20.32');
      assert.equal(err.blockedAddress, null);
    }
  });

  it('isSafeRedirectUrl has no allowPrivateIp parameter and never trusts, permanently', () => {
    assert.equal(isSafeRedirectUrl.length, 1, 'signature must stay single-argument — redirect targets never gain a trust escape hatch');
    assert.equal(isSafeRedirectUrl('https://10.61.20.32/x', true), false, 'a truthy 2nd positional argument must have zero effect');
  });

  it('guardedFetch threads allowPrivateIp to validateResolvedHost but leaves 3xx refusal untouched', async () => {
    const lookup = async () => [{ address: '10.61.20.32', family: 4 }];
    const fetcher = async () => ({ status: 200, ok: true, headers: { get: () => null } });
    await assert.doesNotReject(() =>
      guardedFetch('https://onprem3.example.com/x', {}, { fetcher, lookup, allowPrivateIp: true })
    );

    const redirectFetcher = async () => ({ status: 302, headers: { get: () => 'https://elsewhere.example.com' } });
    await assert.rejects(
      () => guardedFetch('https://onprem4.example.com/x', {}, { fetcher: redirectFetcher, lookup, allowPrivateIp: true }),
      /refusing to follow/,
      'redirect refusal must fire regardless of allowPrivateIp — it is an orthogonal protection'
    );
  });

  it('fetchCurrentUser connects to a private-IP-resolving host when allowPrivateIp is true', async () => {
    const ENV = { JIRA_BASE_URL: 'https://onprem5.example.com', JIRA_PAT: 'tok' };
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ accountId: 'x' }) });
    const lookup = async () => [{ address: '10.61.20.32', family: 4 }];
    await assert.doesNotReject(() => fetchCurrentUser({ env: ENV, fetcher, lookup, allowPrivateIp: true }));
  });

  it('fetchCurrentUser still blocks a private-IP-resolving host by default (regression)', async () => {
    const ENV = { JIRA_BASE_URL: 'https://onprem6.example.com', JIRA_PAT: 'tok' };
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ accountId: 'x' }) });
    const lookup = async () => [{ address: '10.61.20.32', family: 4 }];
    await assert.rejects(() => fetchCurrentUser({ env: ENV, fetcher, lookup }), /blocked address/);
  });
});

describe('defaultLookupFor — shared lookup-default helper', () => {
  it('returns the real resolver when the fetcher is globalThis.fetch', () => {
    const fn = defaultLookupFor(globalThis.fetch);
    assert.equal(typeof fn, 'function');
  });

  it('returns null when the fetcher is a mock', async () => {
    const mockFetch = async () => ({});
    assert.equal(defaultLookupFor(mockFetch), null);
  });
});

describe('escapeJql — single source of truth for JQL string-literal escaping', () => {
  it('escapes double quotes', () => {
    assert.equal(escapeJql('say "hi"'), 'say \\"hi\\"');
  });

  it('escapes backslashes before quotes so escaping cannot be undone by ordering', () => {
    assert.equal(escapeJql('a\\b'), 'a\\\\b');
  });

  it('leaves plain text untouched', () => {
    assert.equal(escapeJql('login button broken'), 'login button broken');
  });
});

// ─── Lock: shapes the epic-parent feature must not change (backlog #70) ──────

describe('lock — shared Jira shapes stay as they are', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };

  it('normalizeTicket exposes exactly these keys — no parent or subtask leaks into every brief', () => {
    assert.deepEqual(Object.keys(normalizeTicket(cloudFixture)).sort(), [
      'assignee', 'attachments', 'comments', 'components', 'created', 'description', 'key', 'labels',
      'linkedIssues', 'priority', 'reporter', 'sprint', 'status', 'statusChangedAt', 'summary', 'type', 'updated',
    ]);
  });

  it('updateIssue never sends a parent field when only summary is given', async () => {
    let captured;
    const fetcher = async (url, opts) => { captured = JSON.parse(opts.body); return { ok: true, status: 204 }; };
    await updateIssue('PROJ-1', { summary: 'Only this' }, { env: ENV, fetcher, apiVersion: 3 });
    assert.deepEqual(Object.keys(captured.fields), ['summary']);
  });
});

describe('extraFields (custom fields such as Epic Name)', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };
  const capture = () => {
    const seen = {};
    seen.fetcher = async (url, opts) => { seen.body = JSON.parse(opts.body); return { ok: true, status: 201, json: async () => ({ key: 'PROJ-9', id: '9' }) }; };
    return seen;
  };

  it('createIssue adds extraFields next to the core fields', async () => {
    const seen = capture();
    await createIssue({ project: 'PROJ', type: 'Epic', summary: 'Checkout', extraFields: { customfield_10011: 'Checkout' } }, { env: ENV, fetcher: seen.fetcher });
    assert.deepEqual(seen.body, { fields: { customfield_10011: 'Checkout', project: { key: 'PROJ' }, issuetype: { name: 'Epic' }, summary: 'Checkout' } });
  });

  it('createIssue: extraFields can never override project, issuetype or summary', async () => {
    const seen = capture();
    await createIssue({ project: 'PROJ', type: 'Task', summary: 'Real', extraFields: { summary: 'Hijack', project: { key: 'EVIL' }, issuetype: { name: 'Bug' } } }, { env: ENV, fetcher: seen.fetcher });
    assert.deepEqual(seen.body.fields, { project: { key: 'PROJ' }, issuetype: { name: 'Task' }, summary: 'Real' });
  });

  it('createIssue: the body is unchanged when no extraFields are given', async () => {
    const seen = capture();
    await createIssue({ project: 'PROJ', type: 'Task', summary: 'Plain', description: 'Body' }, { env: ENV, fetcher: seen.fetcher, apiVersion: 2 });
    assert.deepEqual(seen.body, { fields: { project: { key: 'PROJ' }, issuetype: { name: 'Task' }, summary: 'Plain', description: 'Body' } });
  });

  it('updateIssue sends extraFields on their own', async () => {
    const seen = capture();
    await updateIssue('PROJ-1', { extraFields: { customfield_10011: 'Renamed' } }, { env: ENV, fetcher: seen.fetcher, apiVersion: 3 });
    assert.deepEqual(seen.body, { fields: { customfield_10011: 'Renamed' } });
  });

  it('updateIssue merges extraFields with the named fields; the named fields win on a clash', async () => {
    const seen = capture();
    await updateIssue('PROJ-1', { summary: 'Real', extraFields: { customfield_10011: 'Renamed', summary: 'Hijack' } }, { env: ENV, fetcher: seen.fetcher, apiVersion: 3 });
    assert.deepEqual(seen.body, { fields: { customfield_10011: 'Renamed', summary: 'Real' } });
  });
});

describe('extraFields accept custom field ids only', () => {
  const ENV = { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok' };
  const capture = () => {
    const seen = {};
    seen.fetcher = async (url, opts) => { seen.body = JSON.parse(opts.body); return { ok: true, status: 201, json: async () => ({ key: 'PROJ-9', id: '9' }) }; };
    return seen;
  };

  it('updateIssue drops a core-field key even when the named field was not given', async () => {
    const seen = capture();
    await updateIssue('PROJ-1', { description: 'x', extraFields: { summary: 'Hijack', assignee: { id: 'x' }, customfield_10011: 'Name' } }, { env: ENV, fetcher: seen.fetcher, apiVersion: 2 });
    assert.deepEqual(Object.keys(seen.body.fields).sort(), ['customfield_10011', 'description']);
  });

  it('createIssue drops keys that are not custom fields', async () => {
    const seen = capture();
    await createIssue({ project: 'PROJ', type: 'Epic', summary: 'S', extraFields: { reporter: { id: 'x' }, customfield_10011: 'Name', 'customfield_1;': 'x' } }, { env: ENV, fetcher: seen.fetcher });
    assert.deepEqual(Object.keys(seen.body.fields).sort(), ['customfield_10011', 'issuetype', 'project', 'summary']);
  });
});

// Lock (#63): what normalizeTicket returned before one-line fields were cleaned at
// the boundary. Written first; green before the change, so each assertion
// describes behaviour that must survive it.
describe('normalizeTicket — boundary lock (#63)', () => {
  const golden = name => JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
  const plain = value => JSON.parse(JSON.stringify(value));

  it('keeps the Cloud fixture output unchanged (consistency)', () => {
    assert.deepEqual(plain(normalizeTicket(cloudFixture)), golden('PROD-1234-cloud.normalized.json'));
  });

  it('keeps the Server fixture output unchanged (consistency)', () => {
    assert.deepEqual(plain(normalizeTicket(serverFixture)), golden('PROD-1234-server.normalized.json'));
  });

  it('leaves summary undefined and status null when Jira sends neither (correctness)', () => {
    const t = normalizeTicket({ key: 'PROJ-1', fields: { issuelinks: [] } });
    assert.equal(t.summary, undefined);
    assert.equal(t.status, null);
  });

  it('keeps description and comment bodies as sent, line breaks included (correctness)', () => {
    const t = normalizeTicket({ key: 'PROJ-1', fields: {
      description: 'a\n## b',
      comment: { comments: [{ author: { displayName: 'A' }, body: 'x\n## y', created: '2026-01-01T00:00:00Z' }] },
    } });
    assert.equal(t.description, 'a\n## b');
    assert.equal(t.comments[0].body, 'x\n## y');
  });

  it('keeps keys, account ids and author names as sent (correctness)', () => {
    const t = normalizeTicket({ key: 'PROJ-1', fields: {
      comment: { comments: [{ author: { displayName: 'A', accountId: 'acc 1', name: 'a  b' }, body: 'x' }] },
      issuelinks: [{ type: { name: 'Blocks', outward: 'blocks' }, outwardIssue: { key: 'PROJ-2', fields: { summary: 'S' } } }],
    } });
    assert.equal(t.key, 'PROJ-1');
    assert.equal(t.comments[0].authorAccountId, 'acc 1');
    assert.equal(t.comments[0].authorName, 'a  b');
    assert.equal(t.linkedIssues[0].key, 'PROJ-2');
  });

  it('keeps a label longer than the display cap whole (correctness)', () => {
    const long = 'x'.repeat(MAX_LABEL_LENGTH + 20);
    assert.equal(normalizeTicket({ key: 'PROJ-1', fields: { labels: [long] } }).labels[0], long);
  });
});

describe('normalizeTicket — one-line fields cleaned once here (#63)', () => {
  const forged = field => `v\n## FORGED-${field}`;
  const clean = field => `v ## FORGED-${field}`;
  const raw = {
    key: 'PROJ-1',
    schema: { customfield_10020: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
    fields: {
      summary: forged('summary'), issuetype: { name: forged('type') }, status: { name: forged('status') },
      priority: { name: forged('priority') }, assignee: { displayName: forged('assignee') }, reporter: { displayName: forged('reporter') },
      customfield_10020: [{ state: 'active', name: forged('sprint') }],
      labels: [forged('label')], components: [{ name: forged('component') }],
      comment: { comments: [{ author: { displayName: forged('author') }, body: 'x', created: '2026-01-01T00:00:00Z' }] },
      issuelinks: [{
        type: { name: forged('linkType'), outward: forged('linkPhrase'), inward: 'x' },
        outwardIssue: { key: 'PROJ-2', fields: { summary: forged('linkedSummary'), status: { name: forged('linkedStatus') }, issuetype: { name: forged('linkedType') } } },
      }],
      attachment: [{ id: '1', filename: forged('filename'), mimeType: 'text/plain', size: 1, content: 'https://x/1' }],
    },
  };

  it('leaves no line break or heading start in any one-line field (correctness)', () => {
    const t = normalizeTicket(raw);
    assert.equal(t.summary, clean('summary'));
    assert.equal(t.type, clean('type'));
    assert.equal(t.status, clean('status'));
    assert.equal(t.priority, clean('priority'));
    assert.equal(t.assignee, clean('assignee'));
    assert.equal(t.reporter, clean('reporter'));
    assert.equal(t.sprint, clean('sprint'));
    assert.deepEqual(t.labels, [clean('label')]);
    assert.deepEqual(t.components, [clean('component')]);
    assert.equal(t.comments[0].author, clean('author'));
    assert.equal(t.linkedIssues[0].linkType, clean('linkType'));
    assert.equal(t.linkedIssues[0].linkPhrase, clean('linkPhrase'));
    assert.equal(t.linkedIssues[0].summary, clean('linkedSummary'));
    assert.equal(t.linkedIssues[0].status, clean('linkedStatus'));
    assert.equal(t.linkedIssues[0].type, clean('linkedType'));
    assert.equal(t.attachments[0].filename, clean('filename'));
  });

  it('cleans the tickets a search returns too (correctness)', async () => {
    const fetcher = async () => ({ ok: true, json: async () => ({ issues: [raw] }) });
    const [t] = await searchTickets('project = PROJ', { env: { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'tok' }, fetcher });
    assert.equal(t.summary, clean('summary'));
  });
});

describe('fetchTicket — fields opt (backlog #65, ROADMAP 86)', () => {
  const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_EMAIL: 'u@e.com', JIRA_API_TOKEN: 'tok' };
  const linkOnly = {
    key: 'PROJ-1',
    fields: { issuelinks: [{ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'PROJ-2', fields: { summary: 'Target', status: { name: 'Open' }, issuetype: { name: 'Task' } } } }] },
  };

  const urlFor = async (opts = {}, body = linkOnly) => {
    let url = '';
    await fetchTicket('PROJ-1', { env: ENV, depth: 0, fetcher: async (u) => { url = u; return { ok: true, json: async () => body }; }, ...opts });
    return url;
  };

  it('LOCK: with no options the issue URL asks only for the schema (correctness)', async () => {
    assert.equal(await urlFor(), 'https://jira.example.com/rest/api/2/issue/PROJ-1?expand=schema');
  });

  it('LOCK: expandChangelog adds the changelog to the same expand (correctness)', async () => {
    assert.equal(await urlFor({ expandChangelog: true }), 'https://jira.example.com/rest/api/2/issue/PROJ-1?expand=changelog%2Cschema');
  });

  it('LOCK: a response with only issuelinks normalizes without throwing; absent fields stay empty (correctness)', async () => {
    const ticket = normalizeTicket(linkOnly);
    assert.equal(ticket.linkedIssues.length, 1);
    assert.equal(ticket.linkedIssues[0].key, 'PROJ-2');
    assert.ok(ticket.summary == null, 'absent summary is empty, never an invented value');
    assert.ok(ticket.status == null, 'absent status is empty, never an invented value');
    assert.equal(ticket.description, null);
    assert.deepEqual(ticket.comments, []);
    assert.deepEqual(ticket.attachments, []);
    assert.deepEqual(ticket.labels, []);
  });

  it('LOCK: fetchTicket on an issuelinks-only response returns the links at depth 0 (correctness)', async () => {
    const ticket = await fetchTicket('PROJ-1', { env: ENV, depth: 0, fetcher: async () => ({ ok: true, json: async () => linkOnly }) });
    assert.equal(ticket.linkedIssues[0].linkPhrase, 'blocks');
  });

  it('RED: fields=issuelinks is sent as a query parameter (correctness)', async () => {
    assert.equal(await urlFor({ fields: 'issuelinks' }), 'https://jira.example.com/rest/api/2/issue/PROJ-1?fields=issuelinks');
  });

  it('RED: fields and expandChangelog are both sent, each once (correctness)', async () => {
    assert.equal(await urlFor({ fields: 'issuelinks', expandChangelog: true }), 'https://jira.example.com/rest/api/2/issue/PROJ-1?expand=changelog&fields=issuelinks');
  });

  it('LOCK: an empty fields value sends no fields parameter (correctness)', async () => {
    assert.equal(await urlFor({ fields: '' }), 'https://jira.example.com/rest/api/2/issue/PROJ-1?expand=schema');
  });

  it('RED: a fields value is encoded, so it cannot add query parameters (correctness)', async () => {
    const url = await urlFor({ fields: 'issuelinks&expand=changelog' });
    assert.equal(new URL(url).searchParams.get('fields'), 'issuelinks&expand=changelog');
    assert.equal(new URL(url).searchParams.get('expand'), null);
  });
});
