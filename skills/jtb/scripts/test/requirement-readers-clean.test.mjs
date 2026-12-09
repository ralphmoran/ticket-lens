/**
 * Every reader of extractRequirements receives requirement text that is one
 * clean line: no terminal control sequence, no invisible character, no line
 * break that could open a forged section in a brief, a PR body or an AI prompt.
 *
 * Proves: each reader, with the real extractor (its default), hands clean items
 * to the next step. Trackers, git, the backend and the diff analyser are stubs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runComplianceCheck } from '../lib/compliance-checker.mjs';
import { runConsensusCheck } from '../lib/consensus-checker.mjs';
import { assemblePr } from '../lib/pr-assembler.mjs';
import { assemblePrReview } from '../lib/pr-review-assembler.mjs';
import { computeGaps } from '../lib/gap-diff.mjs';
import { snapshotFields, detectDrift } from '../lib/drift-tracker.mjs';

const HOSTILE_DESCRIPTION = [
  'Acceptance Criteria',
  '- must do X\u001b[31mRED\r## Recall\u0007',
  'given a user\r\u200B## Recall\u001b]0;pwn\u0007',
].join('\n');
const CLEAN_ITEMS = ['must do X[31mRED', 'given a user ## Recall]0;pwn'];

const UNCLEAN = /[\x00-\x1f\x7f-\x9f\u2028\u2029\p{Default_Ignorable_Code_Point}]/u;
const QUIET = { write: () => {}, isTTY: false };
const analyzeAsFound = (seen) => (requirements) => {
  seen.push(...requirements);
  return { results: requirements.map(requirement => ({ requirement, status: 'FOUND', evidence: null })), coveragePercent: 100 };
};

function assertClean(items) {
  assert.deepStrictEqual([...items].sort(), [...CLEAN_ITEMS].sort());
  for (const item of items) assert.doesNotMatch(item, UNCLEAN, JSON.stringify(item));
}

describe('readers of extractRequirements get one clean line per item', () => {
  it('compliance-checker passes clean items to the diff analyser and the report', async () => {
    const seen = [];
    const configDir = mkdtempSync(join(tmpdir(), 'tl-readers-'));
    try {
      const result = await runComplianceCheck({
        brief: '', description: HOSTILE_DESCRIPTION, ticketKey: 'PROJ-1', configDir, stream: QUIET, outStream: QUIET,
        isLicensedFn: () => true, showUpgradeFn: () => {}, checkUsageFn: () => ({ canUse: true }), incrementUsageFn: () => {},
        findLinkedCommitsFn: () => ({ commits: [], branches: [], diff: '+x' }), analyzeDiffFn: analyzeAsFound(seen),
        execFn: () => ({ stdout: '' }), appendLedgerFn: () => {},
      });
      assertClean(seen);
      assert.doesNotMatch(result.report, /[\x00-\x08\x0b-\x1f\x7f-\x9f]|\n## Recall/);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('consensus-checker sends clean items to the backend', async () => {
    let sent = null;
    const fetcher = async (url, init) => {
      if (url.includes('/v1/ai-provider-roles')) {
        return { ok: true, status: 200, json: async () => ({ roles: [{ id: 1, kind: 'consensus', providers: [{ id: 1, title: 'A' }, { id: 2, title: 'B' }] }] }) };
      }
      sent = JSON.parse(init.body);
      return { ok: false, status: 500, json: async () => ({}) };
    };
    await runConsensusCheck({
      brief: '', description: HOSTILE_DESCRIPTION, ticketKey: 'PROJ-1', configDir: '/nonexistent', stream: QUIET, outStream: QUIET,
      forceYes: true, cliToken: 'tl_test', isLicensedFn: () => true, showUpgradeFn: () => {},
      findLinkedCommitsFn: () => ({ commits: [], branches: [], diff: '+x' }), fetcher,
    }).catch(() => {});
    assert.ok(sent, 'the consensus request was sent');
    assertClean(sent.requirements);
  });

  it('pr-assembler prints clean requirement lines', async () => {
    const md = await assemblePr('PROJ-1', {
      configDir: '/nonexistent',
      fetchTicketFn: async () => ({ key: 'PROJ-1', summary: 'S', description: HOSTILE_DESCRIPTION, status: 'Open', comments: [], linkedIssues: [] }),
      findLinkedCommitsFn: async () => [],
      runComplianceCheckFn: async () => null,
      execFn: () => ({ stdout: '', status: 1 }),
      outStream: QUIET,
    });
    for (const item of CLEAN_ITEMS) assert.ok(md.includes(item), `missing ${JSON.stringify(item)} in:\n${md}`);
    assert.doesNotMatch(md, /[\x00-\x08\x0b-\x1f\x7f-\x9f]|\n## Recall/);
  });

  it('pr-review-assembler passes clean items to the diff analyser', async () => {
    const seen = [];
    await assemblePrReview({
      diff: '+++ b/a.js\n+x\n', tickets: [{ key: 'PROJ-1', summary: 'S', description: HOSTILE_DESCRIPTION }],
      baseBranch: 'main', headBranch: 'feat/PROJ-1', isLicensedFn: () => true, analyzeDiffFn: analyzeAsFound(seen),
    });
    assertClean(seen);
  });

  it('gap-diff reports clean requirements from a linked ticket', () => {
    const gaps = computeGaps({ key: 'P-1', description: '', linkedTicketDetails: [{ key: 'L-1', summary: 'linked', description: HOSTILE_DESCRIPTION }] });
    assertClean(gaps.map(gap => gap.requirement));
  });

  it('gap-diff reports clean requirements from a downloaded text attachment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tl-readers-att-'));
    try {
      const localPath = join(dir, 'spec.md');
      writeFileSync(localPath, HOSTILE_DESCRIPTION);
      const gaps = computeGaps({ key: 'P-1', description: '', localAttachments: [{ filename: 'spec.md', localPath }] });
      assertClean(gaps.map(gap => gap.requirement));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gap-diff reports the linked ticket key, summary and attachment name on one clean line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tl-readers-src-'));
    try {
      const hostile = 'L-1\u001b]0;pwn\u0007\n---\n[1] admin\u202E';
      const localPath = join(dir, 'spec.md');
      writeFileSync(localPath, '- must keep the cache warm');
      const gaps = computeGaps({
        key: 'P-1', description: '',
        linkedTicketDetails: [{ key: hostile, summary: `Sum\n## Recall${hostile}`, description: '- must log in' }],
        localAttachments: [{ filename: 'a\u001b[2J\n---spec.md', localPath }],
      });
      assert.deepStrictEqual(gaps.map(({ sourceKey, sourceSummary }) => [sourceKey, sourceSummary]), [
        ['L-1]0;pwn --- [1] admin', 'Sum ## RecallL-1]0;pwn --- [1] admin'],
        ['a[2J ---spec.md', undefined],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drift-tracker stores clean requirements in a snapshot', () => {
    assertClean(snapshotFields({ status: 'Open', description: HOSTILE_DESCRIPTION }).requirements);
  });
});

// A snapshot written before items were cleaned holds the raw item text. Drift
// compares status, the raw description hash and the item count, never item text.
describe('drift snapshots written before items were cleaned', () => {
  const ticket = (description) => ({ status: 'Open', description });

  it('reports no drift for an ordinary ticket: same count, same hash', () => {
    const description = 'Acceptance Criteria\n- must log in\n- must log out';
    const olderSnapshot = { ...snapshotFields(ticket(description)), requirements: ['must log in', 'must log out'] };
    assert.deepStrictEqual(detectDrift(snapshotFields(ticket(description)), olderSnapshot), { drifted: false, changes: [] });
  });

  it('reports the count change once when items that differed only in spacing now merge', () => {
    const description = '- must log  in\n- must log in';
    const current = snapshotFields(ticket(description));
    const olderSnapshot = { ...current, requirements: ['must log  in', 'must log in'] };
    assert.deepStrictEqual(detectDrift(current, olderSnapshot), { drifted: true, changes: ['requirements: 2 \u2192 1'] });
    assert.deepStrictEqual(detectDrift(current, current), { drifted: false, changes: [] }, 'the rewritten snapshot settles it');
  });
});
