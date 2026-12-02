import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTicketFields } from '../lib/ticket-clean.mjs';
import { normalizeTicket } from '../lib/jira-client.mjs';
import { buildHandoffInput } from '../lib/handoff-assembler.mjs';
import { assembleStandup } from '../lib/standup-assembler.mjs';

// Text an author controls: a line break followed by a heading.
const FORGED = field => `v\n## FORGED-${field}`;
const CLEAN = field => `v ## FORGED-${field}`;

function hostileTicket() {
  return {
    key: 'PROJ-1\n## KEY',
    summary: FORGED('summary'), type: FORGED('type'), status: FORGED('status'), priority: FORGED('priority'),
    assignee: FORGED('assignee'), reporter: FORGED('reporter'), sprint: FORGED('sprint'),
    description: 'd\n## FORGED-description',
    labels: [FORGED('label')], components: [FORGED('component')],
    comments: [{ author: FORGED('author'), authorName: 'a\n b', authorAccountId: 'id\n1', body: 'b\n## FORGED-body', created: '2026-01-01' }],
    linkedIssues: [{
      key: 'PROJ-2\n## KEY', direction: 'outward', linkType: FORGED('linkType'), linkPhrase: FORGED('linkPhrase'),
      summary: FORGED('linkedSummary'), status: FORGED('linkedStatus'), type: FORGED('linkedType'),
    }],
    attachments: [{ id: '1', filename: FORGED('filename'), mimeType: 'text/plain\nx', size: 1, content: 'https://x/1' }],
  };
}

describe('cleanTicketFields — one-line fields (#63)', () => {
  it('puts every one-line field on one clean line (correctness)', () => {
    const t = cleanTicketFields(hostileTicket());
    for (const f of ['summary', 'type', 'status', 'priority', 'assignee', 'reporter', 'sprint']) {
      assert.equal(t[f], CLEAN(f));
    }
    assert.deepEqual(t.labels, [CLEAN('label')]);
    assert.deepEqual(t.components, [CLEAN('component')]);
    assert.equal(t.comments[0].author, CLEAN('author'));
    const link = t.linkedIssues[0];
    for (const f of ['linkType', 'linkPhrase']) assert.equal(link[f], CLEAN(f));
    assert.equal(link.summary, CLEAN('linkedSummary'));
    assert.equal(link.status, CLEAN('linkedStatus'));
    assert.equal(link.type, CLEAN('linkedType'));
    assert.equal(t.attachments[0].filename, CLEAN('filename'));
  });

  it('does not cut long text: caps stay with the renderers (correctness)', () => {
    const long = 'x'.repeat(500);
    assert.equal(cleanTicketFields({ summary: long, labels: [long] }).summary, long);
    assert.equal(cleanTicketFields({ summary: long, labels: [long] }).labels[0], long);
  });

  it('leaves multi-line bodies, identifiers and format fields as sent (correctness)', () => {
    const t = cleanTicketFields(hostileTicket());
    assert.equal(t.description, 'd\n## FORGED-description');
    assert.equal(t.comments[0].body, 'b\n## FORGED-body');
    assert.equal(t.key, 'PROJ-1\n## KEY');
    assert.equal(t.linkedIssues[0].key, 'PROJ-2\n## KEY');
    assert.equal(t.comments[0].authorName, 'a\n b');
    assert.equal(t.comments[0].authorAccountId, 'id\n1');
    assert.equal(t.attachments[0].mimeType, 'text/plain\nx');
  });

  it('passes null, undefined and non-text values through (correctness)', () => {
    const t = cleanTicketFields({ summary: undefined, status: null, priority: 3, labels: ['a', 7, null] });
    assert.equal(t.summary, undefined);
    assert.equal(t.status, null);
    assert.equal(t.priority, 3);
    assert.deepEqual(t.labels, ['a', 7, null]);
  });

  it('adds no field the ticket did not have (correctness)', () => {
    const partial = { key: 'PROJ-1', summary: 'S' };
    assert.deepEqual(cleanTicketFields(partial), partial);
    assert.deepEqual(Object.keys(cleanTicketFields(partial)), ['key', 'summary']);
  });

  it('returns a new object and leaves its input untouched (correctness)', () => {
    const input = hostileTicket();
    const before = JSON.stringify(input);
    const out = cleanTicketFields(input);
    assert.notEqual(out, input);
    assert.equal(JSON.stringify(input), before);
  });

  it('cleans the linked tickets a cached ticket carries (correctness)', () => {
    const t = cleanTicketFields({ summary: 'S', linkedTicketDetails: [hostileTicket()] });
    assert.equal(t.linkedTicketDetails[0].summary, CLEAN('summary'));
    assert.equal(t.linkedTicketDetails[0].comments[0].author, CLEAN('author'));
  });

  it('gives the same result when run twice (correctness)', () => {
    const once = cleanTicketFields(hostileTicket());
    assert.deepEqual(cleanTicketFields(once), once);
  });

  it('returns non-objects and arrays as they came (correctness)', () => {
    assert.equal(cleanTicketFields(null), null);
    assert.equal(cleanTicketFields(undefined), undefined);
    const list = [1, 'a\nb'];
    assert.equal(cleanTicketFields(list), list);
    assert.equal(cleanTicketFields('text'), 'text');
  });
});

describe('normalized tickets are safe for surfaces that never clean (#63)', () => {
  const raw = {
    key: 'PROJ-1',
    fields: {
      summary: FORGED('summary'), status: { name: FORGED('status') }, assignee: { displayName: FORGED('assignee') },
      reporter: { displayName: FORGED('reporter') }, comment: { comments: [{ author: { displayName: FORGED('author') }, body: 'x', created: '2026-01-01' }] },
    },
  };
  const headings = text => text.split('\n').filter(line => /^## FORGED/.test(line));

  it('hands the AI no forged heading from a one-line field in handoff input (consistency)', () => {
    assert.deepEqual(headings(buildHandoffInput(normalizeTicket(raw))), []);
  });

  it('puts no forged heading from a summary into the standup PR text (consistency)', () => {
    const md = assembleStandup(new Map([['PROJ-1', []]]), [normalizeTicket(raw)], { format: 'pr' });
    assert.deepEqual(headings(md), []);
  });
});
