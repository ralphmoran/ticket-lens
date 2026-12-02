import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { run } from '../fetch-ticket.mjs';
import * as realDrift from '../lib/drift-tracker.mjs';

// Spec drift, end to end: the real run() path with a real Jira response, so the
// snapshot is built from the ticket shape fetchTicket() really returns.

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(__dirname, '..', '..', '..', '..', 'fixtures', 'jira-fixtures', 'PROD-1234-cloud.json');
const cloudFixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

const ENV = { JIRA_BASE_URL: 'https://test.atlassian.net', JIRA_PAT: 'test-token' };
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const ON_A_BRANCH = { ...realDrift, getCurrentBranch: () => 'test-branch' };

let configDir;

beforeEach(() => { configDir = mkdtempSync(join(tmpdir(), 'tl-drift-e2e-')); });
afterEach(() => { rmSync(configDir, { recursive: true, force: true }); });

function jiraResponse({ status, description }) {
  const raw = structuredClone(cloudFixture);
  raw.fields.status = { name: status };
  raw.fields.description = description;
  return raw;
}

/** One real fetch of PROD-1234. Returns what the user would have seen. */
async function fetchOnce(raw, driftTrackerModule = ON_A_BRANCH) {
  let stdout = '';
  let stderr = '';
  await run(['PROD-1234', '--depth=0', '--no-cache'], {
    env: ENV,
    fetcher: async () => ({ ok: true, json: async () => raw }),
    configDir,
    print: (chunk) => { stdout += chunk; },
    printErr: (chunk) => { stderr += chunk; },
    driftTrackerModule,
  });
  return { stdout, stderr };
}

const snapshot = () => realDrift.readSnapshot('PROD-1234', { profile: 'default', configDir });
const snapshotPath = () => join(configDir, 'drift', 'default', 'PROD-1234.json');

const BEFORE = { status: 'To Do', description: 'Scope v1.\n- Must validate input' };
const AFTER = { status: 'Done', description: 'Scope v2.\n- Must validate input\n- Must log failures' };

describe('spec drift through run() — lock (behaviour that already holds)', () => {
  it('writes no snapshot when not on a git branch', async () => {
    await fetchOnce(jiraResponse(BEFORE), { ...realDrift, getCurrentBranch: () => '' });
    assert.equal(existsSync(join(configDir, 'drift')), false);
  });

  it('a throwing drift module never fails the fetch', async () => {
    const broken = { getCurrentBranch() { throw new Error('boom'); } };
    const { stdout, stderr } = await fetchOnce(jiraResponse(BEFORE), broken);
    assert.ok(stdout.includes('PROD-1234'), 'brief still printed');
    assert.ok(!stderr.includes('drift detected'));
  });

  it('the first fetch prints no drift warning', async () => {
    const { stderr } = await fetchOnce(jiraResponse(BEFORE));
    assert.ok(!stderr.includes('drift detected'));
  });
});

describe('spec drift through run() — fix for backlog #74', () => {
  it('saves the real status and the real description hash, not empty values', async () => {
    await fetchOnce(jiraResponse(BEFORE));
    const saved = snapshot();
    assert.equal(saved.status, 'To Do');
    assert.equal(saved.descriptionHash, sha256(BEFORE.description));
    assert.notEqual(saved.descriptionHash, EMPTY_SHA256);
    assert.equal(saved.requirements.length, 1);
  });

  it('warns when status and description changed between two fetches', async () => {
    await fetchOnce(jiraResponse(BEFORE));
    const { stderr } = await fetchOnce(jiraResponse(AFTER));
    assert.ok(stderr.includes('PROD-1234 spec drift detected'), stderr);
    assert.ok(stderr.includes('status: "To Do" → "Done"'), stderr);
    assert.ok(stderr.includes('description changed'), stderr);
    assert.ok(stderr.includes('requirements: 1 → 2'), stderr);
  });

  it('stays silent when the same ticket is fetched twice', async () => {
    await fetchOnce(jiraResponse(BEFORE));
    const { stderr } = await fetchOnce(jiraResponse(BEFORE));
    assert.ok(!stderr.includes('drift detected'), stderr);
  });

  it('survives a ticket with no description (null) and still records its status', async () => {
    await fetchOnce(jiraResponse({ status: 'Open', description: null }));
    const saved = snapshot();
    assert.equal(saved.status, 'Open');
    assert.equal(saved.descriptionHash, EMPTY_SHA256);
  });

  it('reads the ticket fields once per fetch, not once for compare and again for write', async () => {
    await fetchOnce(jiraResponse(BEFORE));
    const seen = {};
    const spying = {
      ...ON_A_BRANCH,
      snapshotFields: (ticket) => (seen.computed = realDrift.snapshotFields(ticket)),
      writeSnapshot: (key, ticket, opts) => { seen.handedToWriter = opts.fields; return realDrift.writeSnapshot(key, ticket, opts); },
    };
    await fetchOnce(jiraResponse(AFTER), spying);
    assert.ok(seen.computed, 'fields were computed');
    assert.equal(seen.handedToWriter, seen.computed, 'the writer received the very same object');
    assert.equal(snapshot().status, 'Done', 'the precomputed fields are what got written');
  });

  it('a legacy empty snapshot causes no warning and is rewritten with real values', async () => {
    mkdirSync(join(configDir, 'drift', 'default'), { recursive: true });
    writeFileSync(snapshotPath(), JSON.stringify({
      fetchedAt: '2026-04-21T00:00:00.000Z', branch: 'develop', status: '', descriptionHash: EMPTY_SHA256, requirements: [],
    }), 'utf8');

    const first = await fetchOnce(jiraResponse(BEFORE));
    assert.ok(!first.stderr.includes('drift detected'), first.stderr);
    assert.equal(snapshot().status, 'To Do');
    assert.equal(snapshot().descriptionHash, sha256(BEFORE.description));

    const second = await fetchOnce(jiraResponse(AFTER));
    assert.ok(second.stderr.includes('spec drift detected'), second.stderr);
  });
});
