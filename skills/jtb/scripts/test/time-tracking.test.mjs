import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeTicket } from '../lib/jira-client.mjs';
import { assembleBrief } from '../lib/brief-assembler.mjs';
import { styleBrief } from '../lib/styled-assembler.mjs';
import { parseTimeTracking, timeTrackingText } from '../lib/time-tracking.mjs';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'fixtures', 'jira-fixtures');
const cloudFixture = JSON.parse(readFileSync(join(fixturesDir, 'PROD-1234-cloud.json'), 'utf8'));

const bare = {
  key: 'TIME-1', summary: 'S', type: 'Task', status: 'Open',
  priority: 'Medium', assignee: 'Dev', reporter: 'QA', labels: [],
};

// ---------------------------------------------------------------------------
// Backlog 75 slice B — LOCK: what exists today must not change when a ticket
// carries no time data (an old cache entry, a project without time tracking).
// ---------------------------------------------------------------------------
describe('Time item — LOCK: tickets without time data render as before (#75)', () => {
  it('LOCK: normalizeTicket on a raw issue without timetracking keeps exactly its current keys', () => {
    assert.deepEqual(Object.keys(normalizeTicket(cloudFixture)), [
      'key', 'summary', 'type', 'status', 'priority', 'assignee', 'reporter', 'description',
      'created', 'updated', 'statusChangedAt', 'sprint', 'labels', 'components',
      'comments', 'linkedIssues', 'attachments',
    ]);
  });

  it('LOCK: the markdown meta line is unchanged for a ticket with no timeTracking', () => {
    const metaLine = assembleBrief(bare).split('\n\n')[1];
    assert.equal(metaLine, '**Type:** Task | **Status:** Open | **Priority:** Medium | **Assignee:** Dev | **Reporter:** QA');
  });

  it('LOCK: the styled meta line is unchanged for a ticket with no timeTracking', () => {
    const metaLine = styleBrief(bare, null, { styled: false }).split('\n\n')[1];
    assert.equal(metaLine, 'Type: Task  ·  Status: Open  ·  Priority: Medium  ·  Assignee: Dev');
  });

  it('LOCK: a brief cached by an older build (no timeTracking key) renders without crashing', () => {
    const cached = JSON.parse(JSON.stringify({ ...bare, sprint: 'S1', created: '2026-01-01T00:00:00.000Z', updated: '2026-01-02T00:00:00.000Z' }));
    assert.doesNotThrow(() => assembleBrief(cached));
    assert.doesNotThrow(() => styleBrief(cached, null, { styled: false }));
  });
});

// ---------------------------------------------------------------------------
// Backlog 75 slice B — the feature
// ---------------------------------------------------------------------------
const rawWith = (fields) => ({ ...cloudFixture, fields: { ...cloudFixture.fields, ...fields } });

describe('parseTimeTracking', () => {
  it('reads Jira\'s own estimate strings and seconds from the timetracking field', () => {
    const tt = parseTimeTracking({ timetracking: {
      originalEstimate: '1d', remainingEstimate: '3d', timeSpent: '2h',
      originalEstimateSeconds: 28800, remainingEstimateSeconds: 86400, timeSpentSeconds: 7200,
    } });
    assert.deepEqual(tt, {
      spent: '2h', estimate: '1d', remaining: '3d',
      spentSeconds: 7200, estimateSeconds: 28800, remainingSeconds: 86400,
    });
  });

  it('returns null when the issue has no time data at all', () => {
    assert.equal(parseTimeTracking({}), null);
    assert.equal(parseTimeTracking({ timetracking: {} }), null);
  });

  it('returns null when time tracking exists but every value is zero or absent', () => {
    assert.equal(parseTimeTracking({ timetracking: { timeSpent: '0m', timeSpentSeconds: 0 }, timespent: 0 }), null);
  });

  it('falls back to the plain seconds fields when there is no timetracking object', () => {
    const tt = parseTimeTracking({ timespent: 5400, timeoriginalestimate: 28800, timeestimate: 23400 });
    assert.equal(tt.spent, '1h 30m');
    assert.equal(tt.estimate, '8h');
    assert.equal(tt.remaining, '6h 30m');
    assert.equal(tt.spentSeconds, 5400);
  });

  it('keeps a remaining-only ticket (nothing logged yet, as CNV1-2 on corenexus)', () => {
    const tt = parseTimeTracking({ timetracking: { remainingEstimate: '3d', remainingEstimateSeconds: 86400, timeSpent: '0m', timeSpentSeconds: 0 } });
    assert.equal(tt.remaining, '3d');
    assert.equal(tt.spentSeconds, 0);
  });

  it('puts every Jira-supplied string on one clean line', () => {
    const tt = parseTimeTracking({ timetracking: { timeSpent: '2h\n## Forged\u001b]52;c;x\u0007', timeSpentSeconds: 7200 } });
    assert.equal(tt.spent, '2h ## Forged]52;c;x');
  });

  it('ignores values of the wrong type or sign instead of trusting them', () => {
    const tt = parseTimeTracking({ timetracking: { timeSpent: 5, timeSpentSeconds: -10, remainingEstimate: '1h', remainingEstimateSeconds: 'x' } });
    assert.equal(tt.spent, undefined);
    assert.equal(tt.spentSeconds, undefined);
    assert.equal(tt.remaining, '1h');
    assert.equal(tt.remainingSeconds, undefined);
  });
});

describe('timeTrackingText', () => {
  it('words spent, estimate, remaining in that order', () => {
    assert.equal(timeTrackingText({ spent: '2h', estimate: '1d', remaining: '3d', spentSeconds: 7200 }), '2h logged, 1d estimate, 3d remaining');
  });

  it('leaves out nothing-logged and absent values', () => {
    assert.equal(timeTrackingText({ spent: '0m', remaining: '3d', spentSeconds: 0 }), '3d remaining');
  });

  it('is empty for null, so a caller can skip the item', () => {
    assert.equal(timeTrackingText(null), '');
    assert.equal(timeTrackingText(undefined), '');
  });
});

describe('normalizeTicket — time tracking (#75)', () => {
  it('adds timeTracking when Jira sent time data', () => {
    const t = normalizeTicket(rawWith({ timetracking: { timeSpent: '2h', timeSpentSeconds: 7200 } }));
    assert.deepEqual(t.timeTracking, { spent: '2h', spentSeconds: 7200 });
  });

  it('omits the key entirely when there is no time data', () => {
    assert.equal(Object.hasOwn(normalizeTicket(rawWith({ timetracking: {} })), 'timeTracking'), false);
  });
});

describe('Time item in briefs (#75)', () => {
  const timed = { ...bare, sprint: 'S1', timeTracking: { spent: '2h', estimate: '1d', remaining: '3d', spentSeconds: 7200 } };

  it('markdown brief shows one Time item after Sprint', () => {
    const metaLine = assembleBrief(timed).split('\n\n')[1];
    assert.equal(metaLine, '**Type:** Task | **Status:** Open | **Priority:** Medium | **Assignee:** Dev | **Reporter:** QA | **Sprint:** S1 | **Time:** 2h logged, 1d estimate, 3d remaining');
  });

  it('styled brief shows the same Time item', () => {
    const metaLine = styleBrief(timed, null, { styled: false }).split('\n\n')[1];
    assert.equal(metaLine, 'Type: Task  ·  Status: Open  ·  Priority: Medium  ·  Assignee: Dev  ·  Sprint: S1  ·  Time: 2h logged, 1d estimate, 3d remaining');
  });

  it('shows no Time item when timeTracking is null or all zero', () => {
    for (const timeTracking of [null, undefined, { spent: '0m', spentSeconds: 0 }]) {
      assert.doesNotMatch(assembleBrief({ ...bare, timeTracking }), /Time:/);
      assert.doesNotMatch(styleBrief({ ...bare, timeTracking }, null, { styled: false }), /Time:/);
    }
  });

  it('a brief cached with hostile time text still renders it on one clean line', () => {
    const hostile = { ...bare, timeTracking: { spent: '2h\n## Forged\n---', spentSeconds: 7200 } };
    const metaLine = assembleBrief(hostile).split('\n\n')[1];
    assert.ok(!metaLine.includes('\n'));
    assert.match(metaLine, /\*\*Time:\*\* 2h ## Forged --- logged$/);
    assert.ok(!assembleBrief(hostile).split('\n').some(l => l.startsWith('## Forged')));
  });
});
