import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readCliToken, saveCliToken, saveCliTokenTier, readCliTokenTier, deleteCliToken, CLI_TOKEN_HMAC_SALT } from '../lib/cli-auth.mjs';
import { writeLicense } from '../lib/license.mjs';
import { readOrCreateMachineSecret, signHmac } from '../lib/machine-secret.mjs';
import { makeSigner, licenseClaims, sha256Hex, trustOf } from './helpers/token-fixture.mjs';

const DAY_MS = 86400000;
// freshMark defaults to syncedAt so existing grace-period-focused fixtures keep
// exercising exactly what they did before freshMark existed (Date.now() is always
// >= a syncedAt that's in the past, so the rollback check never fires for them).
function signedTierFixture(dir, { tier, syncedAt, freshMark = syncedAt, tierSig }) {
  fs.mkdirSync(dir, { recursive: true });
  const secret = readOrCreateMachineSecret(dir);
  const sig = tierSig ?? signHmac({ tier, syncedAt, freshMark }, `${CLI_TOKEN_HMAC_SALT}:${secret}`);
  fs.writeFileSync(
    path.join(dir, 'cli-token.json'),
    JSON.stringify({ token: 'tok-abc123', tier, syncedAt, freshMark, tierSig: sig })
  );
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tl-cli-auth-'));
}

describe('saveCliToken', () => {
  it('writes cli-token.json with mode 0o600', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-abc123', dir);
      const mode = fs.statSync(path.join(dir, 'cli-token.json')).mode & 0o777;
      assert.equal(mode, 0o600, `cli-token.json must be chmod 600, got ${mode.toString(8)}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates the config directory if it does not exist', () => {
    const dir = path.join(os.tmpdir(), `tl-cli-auth-noexist-${Date.now()}`);
    try {
      saveCliToken('tok-xyz', dir);
      assert.ok(fs.existsSync(path.join(dir, 'cli-token.json')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes freshMark equal to syncedAt when a tier is given — every real sync is a trusted checkpoint', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-abc123', dir, 'team');
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8'));
      assert.equal(raw.freshMark, raw.syncedAt);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('readCliToken', () => {
  it('returns the stored token string', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-abc123', dir);
      assert.equal(readCliToken(dir), 'tok-abc123');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when cli-token.json does not exist', () => {
    const dir = tmpDir();
    try {
      assert.equal(readCliToken(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null for a corrupted cli-token.json', () => {
    const dir = tmpDir();
    try {
      fs.writeFileSync(path.join(dir, 'cli-token.json'), '{broken');
      assert.equal(readCliToken(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('readCliTokenTier', () => {
  it('returns the tier when signed by saveCliToken', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-abc123', dir, 'team');
      assert.equal(readCliTokenTier(dir), 'team');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns the tier when signed by saveCliTokenTier', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-abc123', dir);
      saveCliTokenTier('pro', dir);
      assert.equal(readCliTokenTier(dir), 'pro');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when cli-token.json does not exist', () => {
    const dir = tmpDir();
    try {
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when no tier was ever saved (token-only file)', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-abc123', dir);
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a hand-edited tier that was not re-signed — closes the spoofing bypass', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-abc123', dir, 'free');
      const filePath = path.join(dir, 'cli-token.json');
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      raw.tier = 'team'; // tamper: elevate tier without re-signing
      fs.writeFileSync(filePath, JSON.stringify(raw));
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a legacy shape with tier but no tierSig — no unsigned-trust fallback', () => {
    const dir = tmpDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'cli-token.json'),
        JSON.stringify({ token: 'tok-abc123', tier: 'team', syncedAt: new Date().toISOString() })
      );
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a pre-grace-period file with tier+tierSig but no syncedAt — self-heals via next login/sync', () => {
    const dir = tmpDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const secret = readOrCreateMachineSecret(dir);
      const tierSig = signHmac({ tier: 'team' }, `${CLI_TOKEN_HMAC_SALT}:${secret}`);
      fs.writeFileSync(
        path.join(dir, 'cli-token.json'),
        JSON.stringify({ token: 'tok-abc123', tier: 'team', tierSig })
      );
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a forged tierSig signed with the wrong secret', () => {
    const dir = tmpDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date().toISOString();
      fs.writeFileSync(
        path.join(dir, 'cli-token.json'),
        JSON.stringify({ token: 'tok-abc123', tier: 'team', syncedAt: now, freshMark: now, tierSig: 'a'.repeat(64) })
      );
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a pre-freshMark file with tier+syncedAt+tierSig but no freshMark — self-heals via next login/sync', () => {
    const dir = tmpDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const secret = readOrCreateMachineSecret(dir);
      const syncedAt = new Date().toISOString();
      const tierSig = signHmac({ tier: 'team', syncedAt }, `${CLI_TOKEN_HMAC_SALT}:${secret}`);
      fs.writeFileSync(
        path.join(dir, 'cli-token.json'),
        JSON.stringify({ token: 'tok-abc123', tier: 'team', syncedAt, tierSig })
      );
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a read where the clock is behind the persisted freshMark — clock rollback detected', () => {
    const dir = tmpDir();
    try {
      // A freshMark set ahead of "now" is what a real system-clock rollback looks
      // like from readCliTokenTier's point of view: the last honestly-observed
      // wall-clock time is later than what the clock reports right now.
      signedTierFixture(dir, {
        tier: 'team',
        syncedAt: new Date().toISOString(),
        freshMark: new Date(Date.now() + DAY_MS).toISOString(),
      });
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ratchets freshMark forward on an honest read without disturbing tier or syncedAt', () => {
    const dir = tmpDir();
    try {
      const syncedAt = new Date().toISOString();
      const staleFreshMark = new Date(Date.now() - 3600000).toISOString(); // 1 hour behind "now"
      signedTierFixture(dir, { tier: 'team', syncedAt, freshMark: staleFreshMark });

      assert.equal(readCliTokenTier(dir), 'team');

      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8'));
      assert.ok(
        new Date(raw.freshMark).getTime() > new Date(staleFreshMark).getTime(),
        'freshMark must move forward to the read time, not stay pinned to its old value'
      );
      assert.equal(raw.tier, 'team');
      assert.equal(raw.syncedAt, syncedAt, 'ratcheting freshMark must never touch syncedAt — that stays tied to real server contact');

      // The re-signed file must still verify on a subsequent read.
      assert.equal(readCliTokenTier(dir), 'team');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stays valid just inside the grace period (6 days since sync)', () => {
    const dir = tmpDir();
    try {
      signedTierFixture(dir, { tier: 'team', syncedAt: new Date(Date.now() - 6 * DAY_MS).toISOString() });
      assert.equal(readCliTokenTier(dir), 'team');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stays valid just inside the grace-period boundary (a few seconds short of 7 days)', () => {
    // Deliberately not exactly `7 * DAY_MS` — readCliTokenTier compares against a
    // live Date.now() at read time, so an exact boundary would be flaky (the few ms
    // between fixture creation and the read would tip it over 7.0 days).
    const dir = tmpDir();
    try {
      signedTierFixture(dir, { tier: 'team', syncedAt: new Date(Date.now() - 7 * DAY_MS + 5000).toISOString() });
      assert.equal(readCliTokenTier(dir), 'team');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('degrades to null once the grace period has elapsed (8 days since sync)', () => {
    const dir = tmpDir();
    try {
      signedTierFixture(dir, { tier: 'team', syncedAt: new Date(Date.now() - 8 * DAY_MS).toISOString() });
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a syncedAt tampered forward to fake freshness — signature covers both fields', () => {
    const dir = tmpDir();
    try {
      const staleSyncedAt = new Date(Date.now() - 8 * DAY_MS).toISOString();
      signedTierFixture(dir, { tier: 'team', syncedAt: staleSyncedAt });
      const filePath = path.join(dir, 'cli-token.json');
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      raw.syncedAt = new Date().toISOString(); // tamper: backdate the file forward without re-signing
      fs.writeFileSync(filePath, JSON.stringify(raw));
      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a real license.json signature replayed as tierSig — distinct salts prevent cross-file reuse', () => {
    const dir = tmpDir();
    try {
      // Same machine secret backs both files — the salt is what must keep them apart.
      writeLicense({ tier: 'team', key: 'TL-real' }, dir);
      const licenseSig = JSON.parse(fs.readFileSync(path.join(dir, 'license.json'), 'utf8')).sig;

      saveCliToken('tok-abc123', dir, 'team');
      const tokenPath = path.join(dir, 'cli-token.json');
      const raw = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
      raw.tierSig = licenseSig; // replay a valid signature from the other file
      fs.writeFileSync(tokenPath, JSON.stringify(raw));

      assert.equal(readCliTokenTier(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('deleteCliToken', () => {
  it('clears the token so readCliToken returns null', () => {
    const dir = tmpDir();
    try {
      saveCliToken('tok-to-delete', dir);
      deleteCliToken(dir);
      assert.equal(readCliToken(dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does nothing when cli-token.json does not exist', () => {
    const dir = tmpDir();
    try {
      assert.doesNotThrow(() => deleteCliToken(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});


// ── backlog 76: server-signed tier token ────────────────────────────────────
describe('signed tier token', () => {
  const TOKEN = 'tok-abc123';
  const tierClaims = (tier, over = {}) => licenseClaims('unused', { tier, typ: 'tier', sub: sha256Hex(TOKEN), days: 7, ...over });
  const pastCutoff = (signer) => trustOf(signer, { legacyUntilMs: Date.now() - DAY_MS });
  const beforeCutoff = (signer) => trustOf(signer, { legacyUntilMs: Date.now() + DAY_MS });

  it('returns the tier from a valid token, not the unsigned field', () => {
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team', s.sign(tierClaims('pro')));
    assert.equal(readCliTokenTier(dir, pastCutoff(s)), 'pro');
  });

  it('rejects a locally signed tier after the cutoff when no token backs it', () => {   // T8
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team');
    assert.equal(readCliTokenTier(dir, pastCutoff(s)), null);
  });

  it('accepts a locally signed tier before the cutoff', () => {   // T9
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team');
    assert.equal(readCliTokenTier(dir, beforeCutoff(s)), 'team');
  });

  it('rejects a forged tier token after the cutoff', () => {   // T8
    const dir = tmpDir();
    const real = makeSigner();
    const attacker = makeSigner();
    saveCliToken(TOKEN, dir, 'team', attacker.sign(tierClaims('team')));
    assert.equal(readCliTokenTier(dir, pastCutoff(real)), null);
  });

  it('rejects a tier token issued for a different CLI token', () => {
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team', s.sign(tierClaims('team', { sub: sha256Hex('another-token') })));
    assert.equal(readCliTokenTier(dir, pastCutoff(s)), null);
  });

  it('rejects a license-typed token used as a tier token', () => {
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team', s.sign(tierClaims('team', { typ: 'license' })));
    assert.equal(readCliTokenTier(dir, pastCutoff(s)), null);
  });

  it('rejects an expired tier token', () => {
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team', s.sign(tierClaims('team', { nowMs: Date.now() - 10 * DAY_MS })));
    assert.equal(readCliTokenTier(dir, pastCutoff(s)), null);
  });

  it('keeps the token across the freshMark ratchet rewrite', () => {
    const dir = tmpDir();
    const s = makeSigner();
    const tierToken = s.sign(tierClaims('team'));
    signedTierFixture(dir, { tier: 'team', syncedAt: new Date(Date.now() - 3600000).toISOString() });
    const file = path.join(dir, 'cli-token.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), tierToken }));
    assert.equal(readCliTokenTier(dir, pastCutoff(s)), 'team');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tierToken, tierToken);
  });

  it('saveCliTokenTier stores and replaces the token; a response without one drops it', () => {
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team', s.sign(tierClaims('team')));
    saveCliTokenTier('team', dir);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8')).tierToken, undefined);
    const fresh = s.sign(tierClaims('pro'));
    saveCliTokenTier('pro', dir, fresh);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8')).tierToken, fresh);
  });

  it('does not store a tier token the embedded keys cannot verify (junk or fake server)', () => {
    const dir = tmpDir();
    const real = makeSigner();
    const attacker = makeSigner();
    saveCliToken(TOKEN, dir, 'team', attacker.sign(tierClaims('team')), beforeCutoff(real));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8')).tierToken, undefined);
    saveCliToken(TOKEN, dir, 'team', 'x'.repeat(100000), beforeCutoff(real));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8')).tierToken, undefined);
  });

  it('keeps a still-valid token for the same tier when the response carries none', () => {
    const dir = tmpDir();
    const s = makeSigner();
    const good = s.sign(tierClaims('team'));
    saveCliToken(TOKEN, dir, 'team', good, beforeCutoff(s));
    saveCliTokenTier('team', dir, undefined, beforeCutoff(s));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8')).tierToken, good);
  });

  it('drops the old token when the server reports a different tier', () => {
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team', s.sign(tierClaims('team')), beforeCutoff(s));
    saveCliTokenTier('free', dir, undefined, beforeCutoff(s));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'cli-token.json'), 'utf8')).tierToken, undefined);
  });

  it('does not treat a non-string tierToken as proof', () => {
    const dir = tmpDir();
    const s = makeSigner();
    saveCliToken(TOKEN, dir, 'team', { not: 'a string' });
    assert.equal(readCliTokenTier(dir, pastCutoff(s)), null);
  });
});
