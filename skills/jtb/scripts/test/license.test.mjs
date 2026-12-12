import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { readLicense, writeLicense, isLicensed, activateLicense, revalidateLicense, checkLicense, revalidateIfStale, showUpgradePrompt, skipLicenseActive, SKIP_LICENSE_ALLOWED, LICENSE_TIERS, LICENSE_HMAC_SALT, GRACE_DAYS } from '../lib/license.mjs';
import { DEFAULT_API_BASE } from '../lib/api-utils.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { swapConst } from '../../../../scripts/preflight.mjs';
import { saveCliToken } from '../lib/cli-auth.mjs';
import { makeSigner, licenseClaims, sha256Hex, trustOf } from './helpers/token-fixture.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-license-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const validLicense = {
  key: 'AAAA-BBBB-CCCC-DDDD',
  tier: 'pro',
  email: 'dev@example.com',
  validatedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 365 * 86400000).toISOString(),
  provider: 'lemonsqueezy',
};

describe('readLicense', () => {
  it('returns null when license.json does not exist', () => {
    const result = readLicense(tmpDir);
    assert.equal(result, null);
  });

  it('reads a valid license file', () => {
    writeLicense(validLicense, tmpDir);
    const result = readLicense(tmpDir);
    assert.equal(result.key, 'AAAA-BBBB-CCCC-DDDD');
    assert.equal(result.tier, 'pro');
    assert.equal(result.email, 'dev@example.com');
  });

  it('returns null for corrupted JSON', () => {
    fs.writeFileSync(path.join(tmpDir, 'license.json'), '{broken');
    const result = readLicense(tmpDir);
    assert.equal(result, null);
  });
});

describe('writeLicense', () => {
  it('writes license data to license.json', () => {
    writeLicense(validLicense, tmpDir);
    const raw = fs.readFileSync(path.join(tmpDir, 'license.json'), 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.key, validLicense.key);
    assert.equal(parsed.tier, validLicense.tier);
  });

  it('creates config directory if it does not exist', () => {
    const nested = path.join(tmpDir, 'subdir');
    writeLicense(validLicense, nested);
    const raw = fs.readFileSync(path.join(nested, 'license.json'), 'utf8');
    assert.ok(raw.includes(validLicense.key));
  });

  it('overwrites existing license file', () => {
    writeLicense(validLicense, tmpDir);
    const updated = { ...validLicense, tier: 'team' };
    writeLicense(updated, tmpDir);
    const result = readLicense(tmpDir);
    assert.equal(result.tier, 'team');
  });
});

describe('isLicensed', () => {
  it('returns true for free tier without any license', () => {
    assert.equal(isLicensed('free', tmpDir), true);
  });

  it('returns false for pro tier without a license', () => {
    assert.equal(isLicensed('pro', tmpDir), false);
  });

  it('returns true for pro tier with valid pro license', () => {
    writeLicense(validLicense, tmpDir);
    assert.equal(isLicensed('pro', tmpDir), true);
  });

  it('returns true for pro tier with team license (higher tier)', () => {
    writeLicense({ ...validLicense, tier: 'team' }, tmpDir);
    assert.equal(isLicensed('pro', tmpDir), true);
  });

  it('returns false for team tier with pro license (lower tier)', () => {
    writeLicense(validLicense, tmpDir);
    assert.equal(isLicensed('team', tmpDir), false);
  });

  it('returns false when license is expired', () => {
    const expired = { ...validLicense, expiresAt: new Date(Date.now() - 86400000).toISOString() };
    writeLicense(expired, tmpDir);
    assert.equal(isLicensed('pro', tmpDir), false);
  });

  it('returns true when expiresAt is missing (lifetime license)', () => {
    const lifetime = { ...validLicense };
    delete lifetime.expiresAt;
    writeLicense(lifetime, tmpDir);
    assert.equal(isLicensed('pro', tmpDir), true);
  });
});

describe('LICENSE_TIERS', () => {
  it('defines tier hierarchy: free < pro < team', () => {
    assert.ok(LICENSE_TIERS.free < LICENSE_TIERS.pro);
    assert.ok(LICENSE_TIERS.pro < LICENSE_TIERS.team);
  });

  it('ranks enterprise above team', () => {
    assert.ok(LICENSE_TIERS.team < LICENSE_TIERS.enterprise);
  });
});

describe('isLicensed — enterprise', () => {
  it('grants pro and team features to an enterprise license', () => {
    writeLicense({ ...validLicense, tier: 'enterprise' }, tmpDir);
    assert.equal(isLicensed('pro', tmpDir), true);
    assert.equal(isLicensed('team', tmpDir), true);
  });

  it('does not grant team features to a pro license', () => {
    writeLicense(validLicense, tmpDir);
    assert.equal(isLicensed('team', tmpDir), false);
  });
});

describe('GRACE_DAYS (exported)', () => {
  it('is the 30-day offline grace window used by the license-active check', () => {
    assert.equal(GRACE_DAYS, 30);
  });
});

describe('activateLicense', () => {
  function mockFetcher(response) {
    return async () => ({
      ok: response.ok ?? true,
      status: response.status ?? 200,
      json: async () => response.body,
    });
  }

  it('stores license on successful LemonSqueezy activation', async () => {
    const fetcher = mockFetcher({
      ok: true,
      body: {
        activated: true,
        valid: true,
        license_key: { key: 'AAAA-BBBB-CCCC-DDDD' },
        instance: { id: 'inst-123' },
        meta: {
          variant_name: 'Pro',
          customer_email: 'dev@example.com',
          ends_at: null,
        },
      },
    });
    const result = await activateLicense('AAAA-BBBB-CCCC-DDDD', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, true);
    assert.equal(result.tier, 'pro');
    const stored = readLicense(tmpDir);
    assert.equal(stored.key, 'AAAA-BBBB-CCCC-DDDD');
    assert.equal(stored.tier, 'pro');
    assert.equal(stored.provider, 'lemonsqueezy');
    assert.equal(stored.instanceId, 'inst-123');
  });

  it('returns error for invalid license key', async () => {
    const fetcher = mockFetcher({
      ok: true,
      body: { activated: false, valid: false, error: 'That license does not exist.' },
    });
    const result = await activateLicense('INVALID-KEY', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, false);
    assert.ok(result.error.includes('does not exist'));
    assert.equal(readLicense(tmpDir), null);
  });

  it('returns error on network failure', async () => {
    const fetcher = async () => { throw new Error('Network timeout'); };
    const result = await activateLicense('AAAA-BBBB-CCCC-DDDD', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, false);
    assert.ok(result.error.includes('Network timeout'));
  });

  it('extracts team tier from variant_name', async () => {
    const fetcher = mockFetcher({
      ok: true,
      body: {
        activated: true,
        valid: true,
        license_key: { key: 'TEAM-KEY-1234' },
        instance: { id: 'inst-456' },
        meta: {
          variant_name: 'Team',
          customer_email: 'lead@company.com',
          ends_at: null,
        },
      },
    });
    const result = await activateLicense('TEAM-KEY-1234', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.tier, 'team');
  });

  it('defaults to pro tier when variant_name is empty', async () => {
    const fetcher = mockFetcher({
      ok: true,
      body: {
        activated: true,
        valid: true,
        license_key: { key: 'SOME-KEY' },
        instance: { id: 'inst-789' },
        meta: {
          variant_name: '',
          customer_email: 'dev@example.com',
          ends_at: null,
        },
      },
    });
    const result = await activateLicense('SOME-KEY', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.tier, 'pro');
  });

  it('LOCK: still activates a non-TL- key against LemonSqueezy when TICKETLENS_API_URL is unset', async () => {
    const original = process.env.TICKETLENS_API_URL;
    delete process.env.TICKETLENS_API_URL;
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ activated: true, valid: true, license_key: { key: 'AAAA-BBBB-CCCC-DDDD' }, instance: {}, meta: {} }) };
    };
    try {
      const result = await activateLicense('AAAA-BBBB-CCCC-DDDD', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.success, true);
      assert.equal(capturedUrl, 'https://api.lemonsqueezy.com/v1/licenses/activate');
    } finally {
      if (original !== undefined) process.env.TICKETLENS_API_URL = original;
    }
  });

  it('activates a TL- key against the default API when TICKETLENS_API_URL is unset, never LemonSqueezy', async () => {
    const original = process.env.TICKETLENS_API_URL;
    delete process.env.TICKETLENS_API_URL;
    const urls = [];
    const fetcher = async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ activated: true, valid: true, license_key: { key: 'TL-1234-5678' }, instance: {}, meta: {} }) };
    };
    try {
      const result = await activateLicense('TL-1234-5678', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.success, true);
      assert.deepEqual(urls, [`${DEFAULT_API_BASE}/v1/licenses/activate`]);
      assert.equal(readLicense(tmpDir).key, 'TL-1234-5678');
    } finally {
      if (original !== undefined) process.env.TICKETLENS_API_URL = original;
    }
  });

  it('routes a lowercase tl- key to the default API the same way, case-insensitively', async () => {
    const original = process.env.TICKETLENS_API_URL;
    delete process.env.TICKETLENS_API_URL;
    const urls = [];
    const fetcher = async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ activated: false, valid: false, error: 'nope' }) }; };
    try {
      await activateLicense('tl-lowercase-typo-5678', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.deepEqual(urls, [`${DEFAULT_API_BASE}/v1/licenses/activate`]);
    } finally {
      if (original !== undefined) process.env.TICKETLENS_API_URL = original;
    }
  });

  it('treats an empty TICKETLENS_API_URL as unset for a TL- key: default API, never LemonSqueezy', async () => {
    const original = process.env.TICKETLENS_API_URL;
    process.env.TICKETLENS_API_URL = '';
    const urls = [];
    const fetcher = async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ activated: false, valid: false }) }; };
    try {
      await activateLicense('TL-1234-5678', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.deepEqual(urls, [`${DEFAULT_API_BASE}/v1/licenses/activate`]);
    } finally {
      if (original === undefined) delete process.env.TICKETLENS_API_URL;
      else process.env.TICKETLENS_API_URL = original;
    }
  });

  it('activates a TL- key against TICKETLENS_API_URL when it is set', async () => {
    const original = process.env.TICKETLENS_API_URL;
    process.env.TICKETLENS_API_URL = 'http://localhost';
    let capturedUrl;
    const fetcher = async (url) => {
      capturedUrl = url;
      return { ok: true, status: 200, json: async () => ({ activated: true, valid: true, license_key: { key: 'TL-1234-5678' }, instance: {}, meta: {} }) };
    };
    try {
      const result = await activateLicense('TL-1234-5678', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.success, true);
      assert.equal(capturedUrl, 'http://localhost/v1/licenses/activate');
    } finally {
      if (original === undefined) delete process.env.TICKETLENS_API_URL;
      else process.env.TICKETLENS_API_URL = original;
    }
  });

  it('trims whitespace around a TL- key before routing and storing it', async () => {
    const original = process.env.TICKETLENS_API_URL;
    delete process.env.TICKETLENS_API_URL;
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ activated: true, valid: true, license_key: {}, instance: {}, meta: {} }) };
    };
    try {
      await activateLicense('  TL-1234-5678\n', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(calls[0].url, `${DEFAULT_API_BASE}/v1/licenses/activate`);
      assert.equal(calls[0].body.license_key, 'TL-1234-5678');
      assert.equal(readLicense(tmpDir).key, 'TL-1234-5678');
    } finally {
      if (original !== undefined) process.env.TICKETLENS_API_URL = original;
    }
  });

  it('stores expiresAt when subscription has end date', async () => {
    const endsAt = '2027-03-12T00:00:00Z';
    const fetcher = mockFetcher({
      ok: true,
      body: {
        activated: true,
        valid: true,
        license_key: { key: 'EXP-KEY' },
        instance: { id: 'inst-exp' },
        meta: { variant_name: 'Pro', customer_email: 'dev@example.com', ends_at: endsAt },
      },
    });
    const result = await activateLicense('EXP-KEY', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, true);
    const stored = readLicense(tmpDir);
    assert.equal(stored.expiresAt, endsAt);
  });
});

describe('revalidateLicense', () => {
  function mockFetcher(response) {
    return async () => ({
      ok: true,
      json: async () => response,
    });
  }

  it('updates validatedAt on successful revalidation', async () => {
    writeLicense({ ...validLicense, validatedAt: '2026-01-01T00:00:00Z' }, tmpDir);
    const fetcher = mockFetcher({ valid: true, meta: {} });
    const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, true);
    const stored = readLicense(tmpDir);
    assert.notEqual(stored.validatedAt, '2026-01-01T00:00:00Z');
  });

  it('marks license expired when API says invalid', async () => {
    writeLicense(validLicense, tmpDir);
    const fetcher = mockFetcher({ valid: false });
    const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, false);
    const stored = readLicense(tmpDir);
    assert.ok(stored.expiresAt);
  });

  it('returns cached success on network failure', async () => {
    writeLicense(validLicense, tmpDir);
    const fetcher = async () => { throw new Error('offline'); };
    const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, true);
    assert.equal(result.cached, true);
  });

  it('returns error when no license exists', async () => {
    const fetcher = mockFetcher({ valid: true });
    const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(result.success, false);
  });

  describe('TL- key with TICKETLENS_API_URL unset', () => {
    const staleDays = (n) => new Date(Date.now() - n * 86400000).toISOString();
    let original;
    beforeEach(() => { original = process.env.TICKETLENS_API_URL; delete process.env.TICKETLENS_API_URL; });
    afterEach(() => {
      if (original === undefined) delete process.env.TICKETLENS_API_URL;
      else process.env.TICKETLENS_API_URL = original;
    });

    it('refreshes validatedAt against the default API, never LemonSqueezy', async () => {
      writeLicense({ ...validLicense, key: 'TL-1234-5678', validatedAt: staleDays(40) }, tmpDir);
      const urls = [];
      const fetcher = async (url) => { urls.push(url); return { json: async () => ({ valid: true, meta: {} }) }; };
      const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.success, true);
      assert.equal(result.cached, undefined);
      assert.deepEqual(urls, [`${DEFAULT_API_BASE}/v1/licenses/validate`]);
      assert.ok(Date.now() - new Date(readLicense(tmpDir).validatedAt) < 60000, 'validatedAt must be fresh');
      assert.equal(isLicensed('pro', tmpDir), true);
    });

    it('expires the license when the server says it is no longer valid', async () => {
      writeLicense({ ...validLicense, key: 'TL-1234-5678', validatedAt: staleDays(2) }, tmpDir);
      const fetcher = async () => ({ json: async () => ({ valid: false }) });
      const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.success, false);
      await new Promise((r) => setTimeout(r, 5)); // expiresAt is stamped "now"; let the clock pass it
      assert.equal(isLicensed('pro', tmpDir), false);
    });

    it('does not expire the license on an error body that carries no verdict', async () => {
      for (const [status, body] of [[429, { message: 'Too Many Attempts.' }], [500, { message: 'Server Error' }], [200, {}], [200, { valid: 'false' }]]) {
        const before = staleDays(10);
        writeLicense({ ...validLicense, key: 'TL-1234-5678', validatedAt: before }, tmpDir);
        const fetcher = async () => ({ ok: status < 400, status, json: async () => body });
        const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
        assert.equal(result.cached, true, `status ${status}`);
        const stored = readLicense(tmpDir);
        assert.equal(stored.validatedAt, before, `status ${status}`);
        assert.equal(stored.expiresAt, validLicense.expiresAt, `status ${status}`);
      }
    });

    it('still expires the license on a 404 that carries an explicit valid:false verdict', async () => {
      writeLicense({ ...validLicense, key: 'TL-1234-5678', validatedAt: staleDays(2) }, tmpDir);
      const fetcher = async () => ({ ok: false, status: 404, json: async () => ({ valid: false, error: 'license_key not found' }) });
      const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.success, false);
      assert.ok(new Date(readLicense(tmpDir).expiresAt) <= new Date());
    });

    it('keeps the cached result and the old validatedAt when the network fails', async () => {
      const before = staleDays(10);
      writeLicense({ ...validLicense, key: 'TL-1234-5678', validatedAt: before }, tmpDir);
      const fetcher = async () => { throw new Error('offline'); };
      const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.success, true);
      assert.equal(result.cached, true);
      assert.equal(readLicense(tmpDir).validatedAt, before);
    });

    it('keeps the old validatedAt when the server answers with a non-JSON body', async () => {
      const before = staleDays(10);
      writeLicense({ ...validLicense, key: 'TL-1234-5678', validatedAt: before }, tmpDir);
      const fetcher = async () => ({ json: async () => { throw new SyntaxError('Unexpected token'); } });
      const result = await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
      assert.equal(result.cached, true);
      assert.equal(readLicense(tmpDir).validatedAt, before);
    });

    it('lets the startup refresh fire once for a stale TL- key', async () => {
      writeLicense({ ...validLicense, key: 'TL-1234-5678', validatedAt: staleDays(8) }, tmpDir);
      let calls = 0;
      const fetcher = async () => { calls += 1; return { json: async () => ({ valid: true, meta: {} }) }; };
      revalidateIfStale({ configDir: tmpDir, fetcher });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(calls, 1);
    });
  });
});

describe('checkLicense', () => {
  it('returns free status when no license exists', () => {
    const status = checkLicense(tmpDir);
    assert.equal(status.tier, 'free');
    assert.equal(status.active, false);
  });

  it('returns active status for valid license', () => {
    writeLicense(validLicense, tmpDir);
    const status = checkLicense(tmpDir);
    assert.equal(status.tier, 'pro');
    assert.equal(status.active, true);
    assert.equal(status.email, 'dev@example.com');
  });

  it('returns expired status for expired license', () => {
    const expired = { ...validLicense, expiresAt: new Date(Date.now() - 86400000).toISOString() };
    writeLicense(expired, tmpDir);
    const status = checkLicense(tmpDir);
    assert.equal(status.tier, 'pro');
    assert.equal(status.active, false);
    assert.equal(status.expired, true);
  });
});

describe('readLicense — HMAC verification', () => {
  it('returns signed payload when sig is valid', () => {
    writeLicense(validLicense, tmpDir);
    const result = readLicense(tmpDir);
    assert.equal(result?.key, validLicense.key);
    assert.equal(result?.tier, validLicense.tier);
    assert.equal(result?.sig, undefined, 'sig must not be exposed in returned payload');
  });

  it('returns null when license tier is tampered after signing', () => {
    writeLicense(validLicense, tmpDir);
    const filePath = path.join(tmpDir, 'license.json');
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    raw.tier = 'team'; // tamper: elevate tier without re-signing
    fs.writeFileSync(filePath, JSON.stringify(raw));
    assert.equal(readLicense(tmpDir), null);
  });

  it('rejects unsigned files (no sig field) — closes forge-from-scratch bypass', () => {
    // A file with no sig field is indistinguishable from an attacker who
    // fabricated license.json from scratch without ever activating a key.
    fs.writeFileSync(path.join(tmpDir, 'license.json'), JSON.stringify(validLicense));
    assert.equal(readLicense(tmpDir), null);
  });

  it('rejects a real cli-token.json tierSig replayed as sig — distinct salts prevent cross-file reuse', () => {
    // Same machine secret backs both files — the salt is what must keep them apart.
    saveCliToken('tok-abc123', tmpDir, 'team');
    const tierSig = JSON.parse(fs.readFileSync(path.join(tmpDir, 'cli-token.json'), 'utf8')).tierSig;

    writeLicense(validLicense, tmpDir);
    const filePath = path.join(tmpDir, 'license.json');
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    raw.sig = tierSig; // replay a valid signature from the other file
    fs.writeFileSync(filePath, JSON.stringify(raw));

    assert.equal(readLicense(tmpDir), null);
  });
});

describe('isLicensed — grace period', () => {
  it('returns false when validatedAt is older than 30 days', () => {
    const staleDate = new Date(Date.now() - 31 * 86400000).toISOString();
    writeLicense({ ...validLicense, validatedAt: staleDate }, tmpDir);
    assert.equal(isLicensed('pro', tmpDir), false);
  });

  it('returns true when validatedAt is within 30 days', () => {
    const recentDate = new Date(Date.now() - 29 * 86400000).toISOString();
    writeLicense({ ...validLicense, validatedAt: recentDate }, tmpDir);
    assert.equal(isLicensed('pro', tmpDir), true);
  });
});

describe('revalidateIfStale', () => {
  it('does not call fetcher when no license exists', () => {
    let called = false;
    const fetcher = async () => { called = true; return { json: async () => ({}) }; };
    revalidateIfStale({ configDir: tmpDir, fetcher });
    assert.equal(called, false);
  });

  it('does not call fetcher when validatedAt is within 7 days', () => {
    writeLicense({ ...validLicense, validatedAt: new Date().toISOString() }, tmpDir);
    let called = false;
    const fetcher = async () => { called = true; return { json: async () => ({}) }; };
    revalidateIfStale({ configDir: tmpDir, fetcher });
    assert.equal(called, false);
  });

  it('fires revalidateLicense when validatedAt is older than 7 days', async () => {
    const staleDate = new Date(Date.now() - 8 * 86400000).toISOString();
    writeLicense({ ...validLicense, validatedAt: staleDate }, tmpDir);
    let called = false;
    const fetcher = async () => {
      called = true;
      return { json: async () => ({ valid: true, meta: {} }) };
    };
    revalidateIfStale({ configDir: tmpDir, fetcher });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(called, 'fetcher should be called for stale license');
  });
});

describe('showUpgradePrompt', () => {
  it('writes styled upgrade box to the provided stream', () => {
    let out = '';
    const stream = { write: (s) => { out += s; }, isTTY: false };
    showUpgradePrompt('team', '--assignee', { stream });
    assert.ok(out.includes('Team'), 'should mention required tier');
    assert.ok(out.includes('--assignee'), 'should mention the feature flag');
    assert.ok(out.includes('ticketlens activate'), 'should include activation command');
  });

  it('writes styled upgrade box for pro tier', () => {
    let out = '';
    const stream = { write: (s) => { out += s; }, isTTY: false };
    showUpgradePrompt('pro', '--compliance', { stream });
    assert.ok(out.includes('Pro'));
    assert.ok(out.includes('--compliance'));
  });

  // LOCK: upgrade prompt always includes a ticketlens.app URL — domain must survive any URL path change
  it('LOCK: output contains ticketlens.app upgrade domain', () => {
    let out = '';
    const stream = { write: (s) => { out += s; }, isTTY: false };
    showUpgradePrompt('pro', '--summarize', { stream });
    assert.ok(out.includes('ticketlens.app'), 'upgrade prompt must include ticketlens.app URL');
  });

  // RED: upgrade URL must use /#pricing anchor so the landing page section exists
  it('RED: upgrade prompt URL uses /#pricing anchor', () => {
    let out = '';
    const stream = { write: (s) => { out += s; }, isTTY: false };
    showUpgradePrompt('pro', '--summarize', { stream });
    assert.ok(out.includes('/#pricing'), 'upgrade prompt must link to /#pricing, not /pricing');
  });
});

describe('isLicensed — TICKETLENS_SKIP_LICENSE bypass', () => {
  afterEach(() => { delete process.env.TICKETLENS_SKIP_LICENSE; });

  it('returns true for pro tier when TICKETLENS_SKIP_LICENSE=true, no license file', () => {
    process.env.TICKETLENS_SKIP_LICENSE = 'true';
    assert.equal(isLicensed('pro', tmpDir), true);
  });

  it('returns true for team tier when TICKETLENS_SKIP_LICENSE=true, no license file', () => {
    process.env.TICKETLENS_SKIP_LICENSE = 'true';
    assert.equal(isLicensed('team', tmpDir), true);
  });

  it('does not bypass when TICKETLENS_SKIP_LICENSE is absent', () => {
    assert.equal(isLicensed('pro', tmpDir), false);
  });
});

describe('skipLicenseActive — published builds ignore the switch', () => {
  it('LOCK: a source build allows the switch (publish step flips this constant)', () => {
    assert.equal(SKIP_LICENSE_ALLOWED, true);
  });

  it('is active for the exact value "true" when allowed', () => {
    assert.equal(skipLicenseActive({ TICKETLENS_SKIP_LICENSE: 'true' }, true), true);
  });

  it('is never active when the build disallows it', () => {
    assert.equal(skipLicenseActive({ TICKETLENS_SKIP_LICENSE: 'true' }, false), false);
  });

  it('ignores every other spelling, even when allowed', () => {
    for (const v of ['TRUE', 'True', '1', 'yes', ' true', 'true ', '']) {
      assert.equal(skipLicenseActive({ TICKETLENS_SKIP_LICENSE: v }, true), false, JSON.stringify(v));
    }
    assert.equal(skipLicenseActive({}, true), false);
  });
});

describe('isLicensed — wiring in a published build', () => {
  const libDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib');
  let copyDir;
  beforeEach(() => { copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-lib-copy-')); });
  afterEach(() => { fs.rmSync(copyDir, { recursive: true, force: true }); });

  async function loadCopy(allowed) {
    fs.cpSync(libDir, path.join(copyDir, 'lib'), { recursive: true });
    const file = path.join(copyDir, 'lib', 'license.mjs');
    fs.writeFileSync(file, swapConst(fs.readFileSync(file, 'utf8'), 'SKIP_LICENSE_ALLOWED', String(allowed)));
    return import(`${pathToFileURL(file).href}?allowed=${allowed}-${Date.now()}`);
  }

  it('control: a copy that allows the switch honours the variable', async () => {
    const mod = await loadCopy(true);
    process.env.TICKETLENS_SKIP_LICENSE = 'true';
    try { assert.equal(mod.isLicensed('pro', tmpDir), true); }
    finally { delete process.env.TICKETLENS_SKIP_LICENSE; }
  });

  it('a copy built with the switch off ignores the variable, even with a local API URL', async () => {
    const mod = await loadCopy(false);
    const originalUrl = process.env.TICKETLENS_API_URL;
    process.env.TICKETLENS_SKIP_LICENSE = 'true';
    process.env.TICKETLENS_API_URL = 'http://localhost';
    try { assert.equal(mod.isLicensed('pro', tmpDir), false); }
    finally {
      delete process.env.TICKETLENS_SKIP_LICENSE;
      if (originalUrl === undefined) delete process.env.TICKETLENS_API_URL;
      else process.env.TICKETLENS_API_URL = originalUrl;
    }
  });
});

describe('activateLicense — TICKETLENS_API_URL routing', () => {
  const successBody = {
    activated: true, valid: true,
    license_key: { key: 'TL-test-key' },
    instance: { id: '1' },
    meta: { variant_name: 'Pro', customer_email: 'dev@test.local', ends_at: null },
  };

  afterEach(() => { delete process.env.TICKETLENS_API_URL; });

  it('calls local backend URL when TICKETLENS_API_URL is set', async () => {
    process.env.TICKETLENS_API_URL = 'http://api.ticketlens.test';
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, json: async () => successBody }; };
    await activateLicense('TL-test-key', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(capturedUrl, 'http://api.ticketlens.test/v1/licenses/activate');
  });

  it('strips trailing slash from TICKETLENS_API_URL', async () => {
    process.env.TICKETLENS_API_URL = 'http://api.ticketlens.test/';
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, json: async () => successBody }; };
    await activateLicense('TL-test-key', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(capturedUrl, 'http://api.ticketlens.test/v1/licenses/activate');
  });

  it('calls LemonSqueezy URL when TICKETLENS_API_URL is not set', async () => {
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { ok: true, json: async () => successBody }; };
    await activateLicense('AAAA-BBBB', { configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(capturedUrl, 'https://api.lemonsqueezy.com/v1/licenses/activate');
  });
});

describe('revalidateLicense — TICKETLENS_API_URL routing', () => {
  afterEach(() => { delete process.env.TICKETLENS_API_URL; });

  it('calls local backend validate URL when TICKETLENS_API_URL is set', async () => {
    process.env.TICKETLENS_API_URL = 'http://api.ticketlens.test';
    writeLicense({ ...validLicense, key: 'TL-test' }, tmpDir);
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { json: async () => ({ valid: true, meta: {} }) }; };
    await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(capturedUrl, 'http://api.ticketlens.test/v1/licenses/validate');
  });

  it('calls LemonSqueezy validate URL when TICKETLENS_API_URL is not set', async () => {
    writeLicense({ ...validLicense, key: 'LS-test' }, tmpDir);
    let capturedUrl;
    const fetcher = async (url) => { capturedUrl = url; return { json: async () => ({ valid: true, meta: {} }) }; };
    await revalidateLicense({ configDir: tmpDir, fetcher, instanceName: 'test-host' });
    assert.equal(capturedUrl, 'https://api.lemonsqueezy.com/v1/licenses/validate');
  });
});

describe('writeLicense — file permissions', () => {
  it('writes license.json with mode 0o600', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-lic-perm-'));
    try {
      writeLicense({ key: 'test-key', tier: 'pro', validatedAt: new Date().toISOString() }, dir);
      const mode = fs.statSync(path.join(dir, 'license.json')).mode & 0o777;
      assert.equal(mode, 0o600, `license.json must be chmod 600, got ${mode.toString(8)}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('writeLicense — HMAC machine secret (item 1)', () => {
  it('creates license-hmac-secret.json alongside license.json', () => {
    writeLicense(validLicense, tmpDir);
    assert.ok(
      fs.existsSync(path.join(tmpDir, 'license-hmac-secret.json')),
      'license-hmac-secret.json must be created on first writeLicense',
    );
  });

  it('license-hmac-secret.json is written with mode 0o600', () => {
    writeLicense(validLicense, tmpDir);
    const mode = fs.statSync(path.join(tmpDir, 'license-hmac-secret.json')).mode & 0o777;
    assert.equal(mode, 0o600, `license-hmac-secret.json must be chmod 600, got ${mode.toString(8)}`);
  });

  it('rejects a license re-signed with the license key when a secret file exists', () => {
    // Establish a legitimate signed license (creates the secret file)
    writeLicense(validLicense, tmpDir);

    // Simulate an attacker who knows their key and tries to forge a higher tier
    // by re-signing using the old key-derivable scheme
    const filePath = path.join(tmpDir, 'license.json');
    const tampered = { ...validLicense, tier: 'team' };
    const attackerSig = crypto
      .createHmac('sha256', `${LICENSE_HMAC_SALT}:${validLicense.key}`)
      .update(JSON.stringify(tampered))
      .digest('hex');
    fs.writeFileSync(filePath, JSON.stringify({ ...tampered, sig: attackerSig }));

    assert.equal(
      readLicense(tmpDir),
      null,
      'key-derived HMAC must be rejected when machine secret exists',
    );
  });

  it('rejects key-based HMAC on a fresh install (no secret file yet) — closes self-signed forgery', () => {
    // A signature derived from `key`, a field inside the same payload it signs,
    // proves nothing: anyone can compute it themselves without owning a real
    // license. This must be rejected even before any machine secret exists —
    // readLicense creates one and verifies against it, not the payload's own key.
    const payload = { ...validLicense };
    const mac = crypto
      .createHmac('sha256', `${LICENSE_HMAC_SALT}:${payload.key}`)
      .update(JSON.stringify(payload))
      .digest('hex');
    fs.writeFileSync(path.join(tmpDir, 'license.json'), JSON.stringify({ ...payload, sig: mac }));
    assert.equal(readLicense(tmpDir), null, 'key-derived HMAC must never be trusted, with or without a secret file');
  });

  it('rejects a fully self-forged license.json on a fresh install with no purchase or activation', () => {
    // Attacker who has never run any real ticketlens command (no machine
    // secret file exists) fabricates both the payload and its "signature"
    // using only the public LICENSE_HMAC_SALT constant and their own chosen key.
    const forged = { key: 'FORGED-BY-ATTACKER-NO-PURCHASE', tier: 'team', validatedAt: new Date().toISOString() };
    const forgedSig = crypto
      .createHmac('sha256', `${LICENSE_HMAC_SALT}:${forged.key}`)
      .update(JSON.stringify(forged))
      .digest('hex');
    fs.writeFileSync(path.join(tmpDir, 'license.json'), JSON.stringify({ ...forged, sig: forgedSig }));
    assert.equal(isLicensed('team', tmpDir), false, 'fresh-install self-forged license must not grant entitlement');
  });
});


// ── backlog 76: server-signed license tokens ────────────────────────────────
describe('signed license token', () => {
  const KEY = 'TL-FIXTURE-0001';
  const DAY = 86400000;
  const now = () => new Date().toISOString();
  const pastCutoff = (signer) => trustOf(signer, { legacyUntilMs: Date.now() - DAY });
  const beforeCutoff = (signer) => trustOf(signer, { legacyUntilMs: Date.now() + DAY });
  const legacyFile = (over = {}) => ({ key: KEY, tier: 'pro', provider: 'lemonsqueezy', validatedAt: now(), ...over });
  const okFetcher = (body, calls = []) => async (url, init) => { calls.push({ url, init }); return { json: async () => body }; };

  it('accepts a license carrying a valid token, tier taken from the token', () => {
    const s = makeSigner();
    writeLicense(legacyFile({ tier: 'free', token: s.sign(licenseClaims(KEY, { tier: 'team' })) }), tmpDir);
    assert.equal(isLicensed('team', tmpDir, pastCutoff(s)), true);
  });

  it('ignores a locally edited tier that the token does not back', () => {   // T2
    const s = makeSigner();
    writeLicense(legacyFile({ tier: 'team', token: s.sign(licenseClaims(KEY, { tier: 'pro' })) }), tmpDir);
    assert.equal(isLicensed('team', tmpDir, pastCutoff(s)), false);
    assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), true);
  });

  it('rejects a locally minted license after the cutoff', () => {   // T1
    const s = makeSigner();
    writeLicense(legacyFile({ tier: 'team' }), tmpDir);
    assert.equal(isLicensed('team', tmpDir, pastCutoff(s)), false);
  });

  it('still accepts a legacy license before the cutoff', () => {   // T9
    const s = makeSigner();
    writeLicense(legacyFile(), tmpDir);
    assert.equal(isLicensed('pro', tmpDir, beforeCutoff(s)), true);
  });

  it('keeps accepting legacy licenses when the build embeds no keys', () => {
    writeLicense(legacyFile(), tmpDir);
    assert.equal(isLicensed('pro', tmpDir, { keys: {}, legacyUntilMs: Date.now() - DAY }), true);
  });

  it('rejects a token issued for another key, after the cutoff', () => {   // T4
    const s = makeSigner();
    writeLicense(legacyFile({ token: s.sign(licenseClaims('TL-SOMEONE-ELSE', { tier: 'team' })) }), tmpDir);
    assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), false);
  });

  it('rejects an expired token even when validatedAt is fresh', () => {   // T5
    const s = makeSigner();
    const stale = licenseClaims(KEY, { nowMs: Date.now() - 40 * DAY });
    writeLicense(legacyFile({ token: s.sign(stale) }), tmpDir);
    assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), false);
  });

  it('honours a server revocation recorded locally even with a valid token', () => {
    const s = makeSigner();
    writeLicense(legacyFile({ token: s.sign(licenseClaims(KEY)), expiresAt: new Date(Date.now() - 1000).toISOString() }), tmpDir);
    assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), false);
  });

  it('a valid token outlives a stale validatedAt (grace comes from the token)', () => {
    const s = makeSigner();
    const tokenOk = s.sign(licenseClaims(KEY, { days: 30 }));
    writeLicense(legacyFile({ token: tokenOk, validatedAt: new Date(Date.now() - 40 * DAY).toISOString() }), tmpDir);
    assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), true);
  });

  it('checkLicense tells a missing token from an expired one', () => {
    const s = makeSigner();
    writeLicense(legacyFile(), tmpDir);
    assert.equal(checkLicense(tmpDir, pastCutoff(s)).hasToken, false);
    writeLicense(legacyFile({ token: s.sign(licenseClaims(KEY, { nowMs: Date.now() - 40 * DAY })) }), tmpDir);
    assert.equal(checkLicense(tmpDir, pastCutoff(s)).hasToken, true);
  });

  it('checkLicense reports where the entitlement came from', () => {
    const s = makeSigner();
    writeLicense(legacyFile({ token: s.sign(licenseClaims(KEY)) }), tmpDir);
    assert.equal(checkLicense(tmpDir, pastCutoff(s)).source, 'token');
    writeLicense(legacyFile(), tmpDir);
    assert.equal(checkLicense(tmpDir, beforeCutoff(s)).source, 'legacy');
    assert.equal(checkLicense(tmpDir, pastCutoff(s)).source, 'none');
  });

  describe('startup upgrade', () => {
    const calls = () => { const c = []; return { c, fetcher: async (url) => { c.push(url); return { json: async () => ({ valid: true }) }; } }; };

    it('revalidates a fresh legacy file at once when the build embeds keys', () => {   // T10
      const s = makeSigner();
      writeLicense(legacyFile(), tmpDir);
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(c.length, 1);
    });

    it('does not retry within the hour after an attempt', () => {
      const s = makeSigner();
      writeLicense(legacyFile(), tmpDir);
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(c.length, 1);
    });

    it('retries once the hour has passed', () => {
      const s = makeSigner();
      writeLicense(legacyFile(), tmpDir);
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      const marker = path.join(tmpDir, 'license-upgrade-attempt');
      const old = new Date(Date.now() - 7 * 3600000);
      fs.utimesSync(marker, old, old);
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(c.length, 2);
    });

    it('does not retry a revoked license (recorded expiry) on every start', () => {
      const s = makeSigner();
      writeLicense(legacyFile({ expiresAt: new Date(Date.now() - 1000).toISOString() }), tmpDir);
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(c.length, 0);
    });

    it('does not fire when the attempt marker cannot be written (no unthrottled loop)', () => {
      const s = makeSigner();
      writeLicense(legacyFile(), tmpDir);
      fs.mkdirSync(path.join(tmpDir, 'license-upgrade-attempt')); // a directory: the write fails
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(c.length, 0);
    });

    it('leaves a fresh file with a valid token alone', () => {
      const s = makeSigner();
      writeLicense(legacyFile({ token: s.sign(licenseClaims(KEY)) }), tmpDir);
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(c.length, 0);
    });

    it('leaves a fresh legacy file alone when the build embeds no keys (source checkout)', () => {
      writeLicense(legacyFile(), tmpDir);
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: { keys: {}, legacyUntilMs: null } });
      assert.equal(c.length, 0);
    });

    it('refreshes a file whose token has expired even though validatedAt is fresh', () => {
      const s = makeSigner();
      writeLicense(legacyFile({ token: s.sign(licenseClaims(KEY, { nowMs: Date.now() - 40 * DAY })) }), tmpDir);
      const { c, fetcher } = calls();
      revalidateIfStale({ configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(c.length, 1);
    });
  });

  describe('activate and revalidate', () => {
    it('stores a verified token from activate', async () => {
      const s = makeSigner();
      const body = { activated: true, valid: true, license_key: { key: KEY }, meta: { variant_name: 'Team' }, token: s.sign(licenseClaims(KEY, { tier: 'team' })) };
      const res = await activateLicense(KEY, { configDir: tmpDir, fetcher: okFetcher(body), trust: pastCutoff(s) });
      assert.equal(res.success, true);
      assert.equal(readLicense(tmpDir).token, body.token);
      assert.equal(isLicensed('team', tmpDir, pastCutoff(s)), true);
    });

    it('does not store a token signed by an unknown key (fake server)', async () => {   // T7
      const real = makeSigner();
      const attacker = makeSigner();
      const body = { activated: true, valid: true, meta: { variant_name: 'Team' }, token: attacker.sign(licenseClaims(KEY, { tier: 'team' })) };
      await activateLicense(KEY, { configDir: tmpDir, fetcher: okFetcher(body), trust: pastCutoff(real) });
      assert.equal(readLicense(tmpDir).token, undefined);
      assert.equal(isLicensed('team', tmpDir, pastCutoff(real)), false);
    });

    it('grants nothing after the cutoff when a server answers without a token', async () => {   // T6
      const s = makeSigner();
      const body = { activated: true, valid: true, meta: { variant_name: 'Team' } };
      const res = await activateLicense(KEY, { configDir: tmpDir, fetcher: okFetcher(body), trust: pastCutoff(s) });
      assert.equal(res.success, true);
      assert.equal(isLicensed('team', tmpDir, pastCutoff(s)), false);
      assert.match(res.warning, /signed/i, 'user must be told the key will not unlock anything');
    });

    it('gives no warning when a token was stored, or before the cutoff', async () => {
      const s = makeSigner();
      const body = { activated: true, valid: true, meta: { variant_name: 'Pro' }, token: s.sign(licenseClaims(KEY)) };
      const good = await activateLicense(KEY, { configDir: tmpDir, fetcher: okFetcher(body), trust: pastCutoff(s) });
      assert.equal(good.warning, undefined);
      const plain = { activated: true, valid: true, meta: { variant_name: 'Pro' } };
      const early = await activateLicense(KEY, { configDir: tmpDir, fetcher: okFetcher(plain), trust: beforeCutoff(s) });
      assert.equal(early.warning, undefined);
    });

    it('upgrades a legacy file to a token on revalidate', async () => {   // T10
      const s = makeSigner();
      writeLicense(legacyFile(), tmpDir);
      const body = { valid: true, token: s.sign(licenseClaims(KEY)) };
      await revalidateLicense({ configDir: tmpDir, fetcher: okFetcher(body), trust: pastCutoff(s) });
      assert.equal(readLicense(tmpDir).token, body.token);
      assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), true);
    });

    it('keeps the old token when revalidate answers without one', async () => {
      const s = makeSigner();
      const token = s.sign(licenseClaims(KEY));
      writeLicense(legacyFile({ token }), tmpDir);
      await revalidateLicense({ configDir: tmpDir, fetcher: okFetcher({ valid: true }), trust: pastCutoff(s) });
      assert.equal(readLicense(tmpDir).token, token);
    });

    it('explicit valid:false revokes locally despite a live token', async () => {
      const s = makeSigner();
      writeLicense(legacyFile({ token: s.sign(licenseClaims(KEY)) }), tmpDir);
      await revalidateLicense({ configDir: tmpDir, fetcher: okFetcher({ valid: false }), trust: pastCutoff(s) });
      assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), false);
    });

    it('asks the TicketLens API for a token after a non-TL key validates at LemonSqueezy', async () => {
      const s = makeSigner();
      const lsKey = 'AAAA-BBBB-CCCC-DDDD';
      const calls = [];
      const fetcher = async (url, init) => {
        calls.push(url);
        if (url.includes('lemonsqueezy')) return { json: async () => ({ activated: true, valid: true, meta: { variant_name: 'Pro' } }) };
        return { json: async () => ({ valid: true, token: s.sign(licenseClaims(lsKey)) }) };
      };
      await activateLicense(lsKey, { configDir: tmpDir, fetcher, trust: pastCutoff(s) });
      assert.equal(calls.length, 2);
      assert.match(calls[0], /lemonsqueezy/);
      assert.equal(calls[1], `${DEFAULT_API_BASE}/v1/licenses/validate`);
      assert.equal(isLicensed('pro', tmpDir, pastCutoff(s)), true);
    });

    it('a failed token fetch never fails the LemonSqueezy activation', async () => {
      const s = makeSigner();
      const fetcher = async (url) => {
        if (url.includes('lemonsqueezy')) return { json: async () => ({ activated: true, valid: true, meta: { variant_name: 'Pro' } }) };
        throw new Error('network down');
      };
      const res = await activateLicense('AAAA-BBBB-CCCC-DDDD', { configDir: tmpDir, fetcher, trust: beforeCutoff(s) });
      assert.equal(res.success, true);
      assert.equal(readLicense(tmpDir).token, undefined);
    });

    it('never asks the TicketLens API twice for a TL- key', async () => {
      const s = makeSigner();
      const calls = [];
      const body = { activated: true, valid: true, meta: { variant_name: 'Pro' }, token: s.sign(licenseClaims(KEY)) };
      await activateLicense(KEY, { configDir: tmpDir, fetcher: okFetcher(body, calls), trust: pastCutoff(s) });
      assert.equal(calls.length, 1);
    });
  });
});
