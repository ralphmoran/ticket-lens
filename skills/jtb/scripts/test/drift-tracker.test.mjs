import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

import {
  readSnapshot,
  writeSnapshot,
  snapshotFields,
  detectDrift,
  formatDriftWarning,
  getCurrentBranch,
} from '../lib/drift-tracker.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const EMPTY_SHA256 = sha256('');

let tmpDir;

before(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'drift-tracker-test-'));
});

after(() => {
  rmSync(tmpDir, { recursive: true });
});

// Minimal fs shim that delegates to real node:fs for mkdirSync/writeFileSync/readFileSync/existsSync
import * as realFs from 'node:fs';

function makeFs() {
  return realFs;
}

describe('readSnapshot', () => {
  it('returns null when file absent', () => {
    const result = readSnapshot('PROJ-001', {
      profile: 'default',
      configDir: tmpDir,
      fsModule: makeFs(),
    });
    assert.equal(result, null);
  });

  it('returns parsed object when file exists', () => {
    const profile = 'testprofile';
    const ticketKey = 'PROJ-002';
    const snapshotDir = join(tmpDir, 'drift', profile);
    mkdirSync(snapshotDir, { recursive: true });
    const data = { fetchedAt: '2026-01-01T00:00:00Z', status: 'In Progress', descriptionHash: 'abc', requirements: [] };
    writeFileSync(join(snapshotDir, `${ticketKey}.json`), JSON.stringify(data), 'utf8');

    const result = readSnapshot(ticketKey, {
      profile,
      configDir: tmpDir,
      fsModule: makeFs(),
    });
    assert.deepEqual(result, data);
  });
});

// Normalized ticket: the shape every adapter's fetchTicket() returns (no `fields` key).
const normalizedTicket = (overrides = {}) => ({
  key: 'PROJ-003',
  summary: 'Add login',
  status: 'To Do',
  description: 'Intro.\n- Must validate input\n- Must reject empty passwords',
  ...overrides,
});

describe('writeSnapshot', () => {
  it('writes exactly the five documented snapshot keys', () => {
    writeSnapshot('PROJ-020', normalizedTicket(), { profile: 'keys', configDir: tmpDir, fsModule: makeFs(), branch: 'main' });
    const result = readSnapshot('PROJ-020', { profile: 'keys', configDir: tmpDir, fsModule: makeFs() });
    assert.deepEqual(Object.keys(result).sort(), ['branch', 'descriptionHash', 'fetchedAt', 'requirements', 'status']);
  });

  it('creates directory and file', () => {
    const profile = 'writetest';
    const ticketKey = 'PROJ-003';
    writeSnapshot(ticketKey, normalizedTicket(), {
      profile,
      configDir: tmpDir,
      fsModule: makeFs(),
      branch: 'main',
    });
    const result = readSnapshot(ticketKey, { profile, configDir: tmpDir, fsModule: makeFs() });
    assert.ok(result !== null);
    assert.equal(result.branch, 'main');
    assert.ok(typeof result.descriptionHash === 'string');
    assert.ok(Array.isArray(result.requirements));
  });

  it('stores the normalized ticket status and the hash of its description', () => {
    const ticket = normalizedTicket({ status: 'In Review', description: 'Ship the thing.' });
    writeSnapshot('PROJ-021', ticket, { profile: 'real', configDir: tmpDir, fsModule: makeFs(), branch: 'main' });
    const result = readSnapshot('PROJ-021', { profile: 'real', configDir: tmpDir, fsModule: makeFs() });
    assert.equal(result.status, 'In Review');
    assert.equal(result.descriptionHash, sha256('Ship the thing.'));
    assert.notEqual(result.descriptionHash, EMPTY_SHA256);
  });

  it('writes precomputed fields as given instead of reading the ticket again', () => {
    const fields = { status: 'Precomputed', descriptionHash: sha256('x'), requirements: ['Must be kept'] };
    writeSnapshot('PROJ-022', normalizedTicket({ status: 'Ignored' }), { profile: 'pre', configDir: tmpDir, fsModule: makeFs(), branch: 'main', fields });
    const result = readSnapshot('PROJ-022', { profile: 'pre', configDir: tmpDir, fsModule: makeFs() });
    assert.equal(result.status, 'Precomputed');
    assert.deepEqual(result.requirements, ['Must be kept']);
  });

  it('sanitizes profile name — rejects strings containing /', () => {
    assert.throws(
      () => writeSnapshot('PROJ-010', normalizedTicket(), {
        profile: 'evil/hack',
        configDir: tmpDir,
        fsModule: makeFs(),
      }),
      /Invalid profile name/
    );
  });

  it('sanitizes profile name — rejects strings containing \\', () => {
    assert.throws(
      () => writeSnapshot('PROJ-011', normalizedTicket(), {
        profile: 'evil\\hack',
        configDir: tmpDir,
        fsModule: makeFs(),
      }),
      /Invalid profile name/
    );
  });

  it('sanitizes profile name — rejects strings containing ..', () => {
    assert.throws(
      () => writeSnapshot('PROJ-012', normalizedTicket(), {
        profile: '../evil',
        configDir: tmpDir,
        fsModule: makeFs(),
      }),
      /Invalid profile name/
    );
  });

  it('sanitizes ticket key — rejects path traversal', () => {
    assert.throws(
      () => writeSnapshot('../evil', normalizedTicket(), {
        profile: 'safe',
        configDir: tmpDir,
        fsModule: makeFs(),
      }),
      /Invalid ticket key/
    );
  });
});

describe('snapshotFields', () => {
  it('reads status, description hash and requirements from a normalized ticket', () => {
    const fields = snapshotFields(normalizedTicket());
    assert.equal(fields.status, 'To Do');
    assert.equal(fields.descriptionHash, sha256('Intro.\n- Must validate input\n- Must reject empty passwords'));
    assert.equal(fields.requirements.length, 2);
  });

  it('turns a null status and null description (GitHub, Linear shape) into empty values', () => {
    const fields = snapshotFields(normalizedTicket({ status: null, description: null }));
    assert.equal(fields.status, '');
    assert.equal(fields.descriptionHash, EMPTY_SHA256);
    assert.deepEqual(fields.requirements, []);
  });

  it('gives the same result for the same ticket twice', () => {
    assert.deepEqual(snapshotFields(normalizedTicket()), snapshotFields(normalizedTicket()));
  });
});

describe('detectDrift', () => {
  it('returns { drifted: false } when no prior snapshot (pass null as prior)', () => {
    const current = { status: 'In Progress', descriptionHash: 'abc', requirements: ['Must do X'] };
    const result = detectDrift(current, null);
    assert.equal(result.drifted, false);
    assert.deepEqual(result.changes, []);
  });

  it('returns { drifted: false } when fields identical', () => {
    const snap = { status: 'In Progress', descriptionHash: 'abc', requirements: ['Must do X'], fetchedAt: '2026-01-01', branch: 'main' };
    const current = { status: 'In Progress', descriptionHash: 'abc', requirements: ['Must do X'] };
    const result = detectDrift(current, snap);
    assert.equal(result.drifted, false);
    assert.deepEqual(result.changes, []);
  });

  it('returns { drifted: true, changes } when status changed', () => {
    const prior = { status: 'In Progress', descriptionHash: 'abc', requirements: [], fetchedAt: '2026-01-01', branch: 'main' };
    const current = { status: 'Done', descriptionHash: 'abc', requirements: [] };
    const result = detectDrift(current, prior);
    assert.equal(result.drifted, true);
    assert.ok(result.changes.some(c => c.includes('In Progress') && c.includes('Done')));
  });

  it('returns { drifted: true, changes } when descriptionHash changed', () => {
    const prior = { status: 'In Progress', descriptionHash: 'abc', requirements: [], fetchedAt: '2026-01-01', branch: 'main' };
    const current = { status: 'In Progress', descriptionHash: 'xyz', requirements: [] };
    const result = detectDrift(current, prior);
    assert.equal(result.drifted, true);
    assert.ok(result.changes.some(c => c.includes('description')));
  });

  it('returns { drifted: true, changes } when requirements array changed', () => {
    const prior = { status: 'In Progress', descriptionHash: 'abc', requirements: ['req1', 'req2'], fetchedAt: '2026-01-01', branch: 'main' };
    const current = { status: 'In Progress', descriptionHash: 'abc', requirements: ['req1', 'req2', 'req3'] };
    const result = detectDrift(current, prior);
    assert.equal(result.drifted, true);
    assert.ok(result.changes.some(c => c.includes('requirements') && c.includes('2') && c.includes('3')));
  });

  it('treats a legacy empty snapshot (empty status, empty-string hash) as no prior', () => {
    const legacy = { status: '', descriptionHash: EMPTY_SHA256, requirements: [], fetchedAt: '2026-04-21T00:00:00Z', branch: 'develop' };
    const current = { status: 'In Progress', descriptionHash: sha256('Real text'), requirements: ['Must do X'] };
    const result = detectDrift(current, legacy);
    assert.equal(result.drifted, false);
    assert.deepEqual(result.changes, []);
  });

  it('still compares when only the status is empty', () => {
    const prior = { status: '', descriptionHash: sha256('Old text'), requirements: [] };
    const current = { status: 'Done', descriptionHash: sha256('New text'), requirements: [] };
    const result = detectDrift(current, prior);
    assert.equal(result.drifted, true);
    assert.ok(result.changes.some(c => c.includes('status')));
    assert.ok(result.changes.some(c => c.includes('description')));
  });

  it('still compares when only the description hash is the empty-string hash', () => {
    const prior = { status: 'To Do', descriptionHash: EMPTY_SHA256, requirements: [] };
    const current = { status: 'To Do', descriptionHash: sha256('Now has text'), requirements: [] };
    const result = detectDrift(current, prior);
    assert.equal(result.drifted, true);
    assert.deepEqual(result.changes, ['description changed']);
  });

  it('ignores fetchedAt and branch fields in comparison', () => {
    const prior = { status: 'In Progress', descriptionHash: 'abc', requirements: [], fetchedAt: '2026-01-01T00:00:00Z', branch: 'old-branch' };
    const current = { status: 'In Progress', descriptionHash: 'abc', requirements: [] };
    // Even though fetchedAt and branch differ, no drift detected for those fields
    const result = detectDrift(current, prior);
    assert.equal(result.drifted, false);
  });
});

describe('formatDriftWarning', () => {
  it('returns non-empty string containing the ticket key', () => {
    const result = formatDriftWarning('PROJ-999', ['status: "In Progress" \u2192 "Done"']);
    assert.ok(typeof result === 'string');
    assert.ok(result.length > 0);
    assert.ok(result.includes('PROJ-999'));
  });

  it('includes old and new status values in output', () => {
    const result = formatDriftWarning('PROJ-999', ['status: "In Progress" \u2192 "Done"']);
    assert.ok(result.includes('In Progress'));
    assert.ok(result.includes('Done'));
  });
});

describe('formatDriftWarning — untrusted text', () => {
  it('strips escape sequences and line breaks from change text', () => {
    const evil = 'status: "To Do\u001b[2J\u001b]0;pwned\u0007\nforged line" \u2192 "Done"';
    const result = formatDriftWarning('PROJ-999', [evil]);
    assert.ok(!result.includes('\u001b'), 'no ESC byte');
    assert.ok(!result.includes('\u0007'), 'no BEL byte');
    assert.equal(result.split('\n').length, 3, 'header, one bullet, trailing newline only');
  });

  it('caps an oversized change line', () => {
    const result = formatDriftWarning('PROJ-999', ['status: "' + 'x'.repeat(10_000) + '"']);
    const bullet = result.split('\n')[1].replace('  • ', '');
    assert.equal(bullet.length, 200, 'quoted text capped at exactly 200 characters');
    assert.ok(bullet.endsWith('…'), 'cut text ends with an ellipsis');
  });
});

describe('getCurrentBranch', () => {
  it('returns DETACHED when git output is HEAD', () => {
    const execFn = () => ({ status: 0, stdout: 'HEAD\n' });
    const result = getCurrentBranch({ execFn });
    assert.equal(result, 'DETACHED');
  });

  it('returns branch name string on normal HEAD', () => {
    const execFn = () => ({ status: 0, stdout: 'feat/my-branch\n' });
    const result = getCurrentBranch({ execFn });
    assert.equal(result, 'feat/my-branch');
  });
});
