import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyEntitlementToken, parseKeyList, legacyTrustAllowed, LICENSE_TOKEN_KEY_LIST, LEGACY_TRUST_UNTIL,
} from '../lib/license-token.mjs';
import { makeSigner, licenseClaims, sha256Hex, trustOf } from './helpers/token-fixture.mjs';

const KEY = 'TL-FIXTURE-0001';
const DAY = 86400000;

function check(token, signer, over = {}) {
  return verifyEntitlementToken(token, { type: 'license', subject: sha256Hex(KEY), trust: trustOf(signer), ...over });
}

describe('verifyEntitlementToken', () => {
  it('accepts a well-formed token and returns its claims', () => {
    const s = makeSigner();
    const claims = check(s.sign(licenseClaims(KEY, { tier: 'team' })), s);
    assert.equal(claims.tier, 'team');
    assert.equal(claims.typ, 'license');
  });

  it('rejects a payload edited after signing', () => {   // T2
    const s = makeSigner();
    const [payload, sig] = s.sign(licenseClaims(KEY, { tier: 'pro' })).split('.');
    const edited = Buffer.from(JSON.stringify({ ...licenseClaims(KEY, { tier: 'team' }) })).toString('base64url');
    assert.equal(check(`${edited}.${sig}`, s), null);
    assert.ok(payload);
  });

  it('rejects a token signed by a key the CLI does not embed', () => {   // T2, T7
    const real = makeSigner();
    const attacker = makeSigner();
    assert.equal(check(attacker.sign(licenseClaims(KEY)), real), null);
  });

  it('rejects an unknown kid', () => {   // T3
    const s = makeSigner('k1');
    assert.equal(check(s.sign(licenseClaims(KEY, { kid: 'zz' })), s), null);
  });

  it('rejects a kid that names another embedded key than the signer', () => {   // T3
    const a = makeSigner('ka');
    const b = makeSigner('kb');
    const trust = { keys: { ...a.keys, ...b.keys }, legacyUntilMs: null };
    assert.equal(verifyEntitlementToken(a.sign(licenseClaims(KEY, { kid: 'kb' })), { type: 'license', subject: sha256Hex(KEY), trust }), null);
  });

  it('rejects a token for another license key', () => {   // T4
    const s = makeSigner();
    assert.equal(check(s.sign(licenseClaims('TL-OTHER-KEY')), s), null);
  });

  it('rejects the wrong token type', () => {
    const s = makeSigner();
    assert.equal(check(s.sign(licenseClaims(KEY, { typ: 'tier' })), s), null);
  });

  it('rejects a token past notAfter', () => {   // T5
    const s = makeSigner();
    const old = licenseClaims(KEY, { nowMs: Date.now() - 40 * DAY, days: 30 });
    assert.equal(check(s.sign(old), s), null);
  });

  it('rejects a token past its hard expiry even inside notAfter', () => {
    const s = makeSigner();
    const claims = licenseClaims(KEY, { expiresAt: new Date(Date.now() - DAY).toISOString() });
    assert.equal(check(s.sign(claims), s), null);
  });

  it('uses the injected clock for expiry', () => {
    const s = makeSigner();
    const token = s.sign(licenseClaims(KEY, { days: 30 }));
    assert.ok(check(token, s, { trust: trustOf(s, { nowMs: Date.now() + 10 * DAY }) }));
    assert.equal(check(token, s, { trust: trustOf(s, { nowMs: Date.now() + 31 * DAY }) }), null);
  });

  it('rejects unknown tiers, free and wrong version', () => {
    const s = makeSigner();
    for (const patch of [{ tier: 'free' }, { tier: 'root' }, { tier: undefined }, { v: 2 }, { v: undefined }]) {
      assert.equal(check(s.sign({ ...licenseClaims(KEY), ...patch }), s), null, JSON.stringify(patch));
    }
  });

  it('rejects malformed input without throwing', () => {   // T12
    const s = makeSigner();
    const good = s.sign(licenseClaims(KEY));
    const [p, sig] = good.split('.');
    const cases = [
      undefined, null, 42, {}, '', '.', 'a.b', 'a.b.c', `${p}`, `${p}.`, `.${sig}`, `${p}.${sig.slice(0, -4)}`,
      `${p}.${'A'.repeat(200)}`, `${'!'.repeat(20)}.${sig}`, `${'x'.repeat(5000)}.${sig}`,
      `${Buffer.from('not json').toString('base64url')}.${sig}`,
      `${Buffer.from('[1]').toString('base64url')}.${sig}`,
      `${Buffer.from('null').toString('base64url')}.${sig}`,
    ];
    for (const c of cases) assert.equal(check(c, s), null, String(c).slice(0, 30));
  });

  it('ignores an alg field in claims: Ed25519 is the only scheme', () => {   // T12
    const s = makeSigner();
    assert.ok(check(s.sign({ ...licenseClaims(KEY), alg: 'none' }), s));
  });

  it('rejects everything when no keys are embedded', () => {
    const s = makeSigner();
    assert.equal(check(s.sign(licenseClaims(KEY)), s, { trust: { keys: {}, legacyUntilMs: null } }), null);
  });

  it('accepts a token from the second kid and rejects once that kid is removed', () => {   // T11
    const old = makeSigner('k1');
    const next = makeSigner('k2');
    const both = { keys: { ...old.keys, ...next.keys }, legacyUntilMs: null };
    const token = next.sign(licenseClaims(KEY, { kid: 'k2' }));
    assert.ok(verifyEntitlementToken(token, { type: 'license', subject: sha256Hex(KEY), trust: both }));
    assert.equal(verifyEntitlementToken(token, { type: 'license', subject: sha256Hex(KEY), trust: { keys: old.keys, legacyUntilMs: null } }), null);
  });
});

describe('strictness', () => {
  it('rejects a signature with non-canonical base64url text', () => {
    const s = makeSigner();
    const [payload, sig] = s.sign(licenseClaims(KEY)).split('.');
    // The last char carries 4 unused bits for a 64-byte signature: flip them, same bytes.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(sig.at(-1));
    const variant = alphabet[(last ^ 1) % 64];
    assert.equal(Buffer.from(sig.slice(0, -1) + variant, 'base64url').equals(Buffer.from(sig, 'base64url')), true, 'sanity: same bytes');
    assert.ok(check(`${payload}.${sig}`, s));
    assert.equal(check(`${payload}.${sig.slice(0, -1)}${variant}`, s), null);
  });

  it('verifies a token minted by the PHP backend signer (shared vector)', async () => {
    const { readFileSync } = await import('node:fs');
    const v = JSON.parse(readFileSync(new URL('./fixtures/php-token-vector.json', import.meta.url), 'utf8'));
    const trust = { keys: { [v.kid]: v.publicKey }, legacyUntilMs: null, nowMs: Date.parse(v.verifyAt) };
    const claims = verifyEntitlementToken(v.licenseToken, { type: 'license', subject: sha256Hex(v.licenseKey), trust });
    assert.equal(claims?.tier, v.tier);
    const tier = verifyEntitlementToken(v.tierToken, { type: 'tier', subject: sha256Hex(v.cliToken), trust });
    assert.equal(tier?.tier, v.tier);
  });
});

describe('parseKeyList', () => {
  it('drops keys with junk characters even when they decode to 32 bytes', () => {
    const raw = Buffer.alloc(32, 7).toString('base64');
    assert.deepEqual(parseKeyList(`k1:!!${raw}`), {});
    assert.deepEqual(parseKeyList(`k1:${raw.slice(0, 20)}@${raw.slice(21)}`), {});
  });

  it('parses kid:base64 pairs and skips junk', () => {
    const s = makeSigner();
    assert.deepEqual(parseKeyList(`k1:${s.publicKeyB64},bad,k2:`), { k1: s.publicKeyB64 });
    assert.deepEqual(parseKeyList(''), {});
  });

  it('drops keys that are not 32 raw bytes', () => {
    assert.deepEqual(parseKeyList(`k1:${Buffer.alloc(31).toString('base64')}`), {});
  });
});

describe('legacyTrustAllowed', () => {
  it('allows legacy files when no keys are embedded (source checkout)', () => {
    assert.equal(legacyTrustAllowed({ keys: {}, legacyUntilMs: Date.now() - DAY }), true);
  });

  it('denies legacy files when keys are embedded but no cutoff is set (retired)', () => {
    const s = makeSigner();
    assert.equal(legacyTrustAllowed({ keys: s.keys, legacyUntilMs: null }), false);
  });

  it('fails closed on an unparseable cutoff', () => {
    const s = makeSigner();
    assert.equal(legacyTrustAllowed({ keys: s.keys, legacyUntilMs: NaN }), false);
    assert.equal(legacyTrustAllowed({ keys: s.keys, legacyUntilMs: Date.parse('soon') }), false);
  });

  it('allows before the cutoff and denies after it', () => {   // T9
    const s = makeSigner();
    assert.equal(legacyTrustAllowed({ keys: s.keys, legacyUntilMs: Date.now() + DAY }), true);
    assert.equal(legacyTrustAllowed({ keys: s.keys, legacyUntilMs: Date.now() - DAY }), false);
  });

  it('honours the injected clock', () => {
    const s = makeSigner();
    assert.equal(legacyTrustAllowed({ keys: s.keys, legacyUntilMs: 1000, nowMs: 999 }), true);
    assert.equal(legacyTrustAllowed({ keys: s.keys, legacyUntilMs: 1000, nowMs: 1001 }), false);
  });
});

describe('shipped constants', () => {
  it('are strings in source (preflight reads them as literals)', () => {
    assert.equal(typeof LICENSE_TOKEN_KEY_LIST, 'string');
    assert.equal(typeof LEGACY_TRUST_UNTIL, 'string');
  });
});
