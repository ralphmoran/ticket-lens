/**
 * Verifies server-signed entitlement tokens (Ed25519, offline).
 *
 * Wire format: base64url(JSON claims) "." base64url(signature over the first part).
 * Only the server holds the private key, so a local script cannot mint a token.
 * The CLI embeds the matching public keys, one per `kid`, so a key can be rotated
 * by shipping both and retiring the old one later.
 */

import crypto from 'node:crypto';

// "kid:base64(32-byte Ed25519 public key)" pairs, comma separated. Set at release.
export const LICENSE_TOKEN_KEY_LIST = '';
// ISO date. Until then a legacy locally-signed license.json is still accepted so
// existing installs can reach the server and upgrade. Set at release.
export const LEGACY_TRUST_UNTIL = '';

const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const RAW_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const MAX_TOKEN_CHARS = 4096;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const RAW_KEY_B64_RE = /^[A-Za-z0-9+/]{43}=$/;
const PAID_TIERS = new Set(['pro', 'team', 'enterprise']);
const SUPPORTED_VERSION = 1;

export const sha256Hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

export const hasKeys = (trust) => Object.keys(trust.keys).length > 0;

export function parseKeyList(list) {
  const keys = {};
  for (const entry of String(list ?? '').split(',')) {
    const sep = entry.indexOf(':');
    if (sep < 1) continue;
    const kid = entry.slice(0, sep).trim();
    const b64 = entry.slice(sep + 1).trim();
    if (kid && RAW_KEY_B64_RE.test(b64) && Buffer.from(b64, 'base64').length === RAW_KEY_BYTES) keys[kid] = b64;
  }
  return keys;
}

/** Trust anchors for this build. Injectable in tests; never read from env or disk. */
export function defaultTrust() {
  return {
    keys: parseKeyList(LICENSE_TOKEN_KEY_LIST),
    legacyUntilMs: LEGACY_TRUST_UNTIL ? Date.parse(LEGACY_TRUST_UNTIL) : null,
  };
}

/**
 * Legacy (locally signed) state is trusted only while this build has no keys (a source
 * checkout) or the cutoff is still ahead. Keys with no cutoff, or one that does not
 * parse, mean legacy trust is retired: fail closed.
 */
export function legacyTrustAllowed(trust = defaultTrust()) {
  if (!hasKeys(trust)) return true;
  return Number.isFinite(trust.legacyUntilMs) && (trust.nowMs ?? Date.now()) < trust.legacyUntilMs;
}

function decodeJson(segment) {
  try {
    const value = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function signatureValid(payloadSegment, signatureSegment, rawKeyB64) {
  const signature = Buffer.from(signatureSegment, 'base64url');
  // Reject alternate text forms of the same bytes: a token has exactly one spelling.
  if (signature.length !== SIGNATURE_BYTES || signature.toString('base64url') !== signatureSegment) return false;
  try {
    const key = crypto.createPublicKey({
      key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(rawKeyB64, 'base64')]),
      format: 'der',
      type: 'spki',
    });
    return crypto.verify(null, Buffer.from(payloadSegment, 'ascii'), key, signature);
  } catch {
    return false;
  }
}

function inWindow(claims, nowMs) {
  const notAfterMs = Date.parse(claims.notAfter);
  if (Number.isNaN(notAfterMs) || nowMs > notAfterMs) return false;
  if (claims.expiresAt === undefined) return true;
  const expiresMs = Date.parse(claims.expiresAt);
  return !Number.isNaN(expiresMs) && nowMs <= expiresMs;
}

/**
 * @returns {object|null} the verified claims, or null for anything short of fully valid.
 * `subject` is the sha256 hex the token must be bound to (license key or CLI token).
 */
export function verifyEntitlementToken(token, { type, subject, trust = defaultTrust() }) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_CHARS) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !BASE64URL_RE.test(parts[0]) || !BASE64URL_RE.test(parts[1])) return null;

  const claims = decodeJson(parts[0]);
  if (!claims) return null;

  const keyB64 = Object.hasOwn(trust.keys, claims.kid) ? trust.keys[claims.kid] : null;
  if (!keyB64 || !signatureValid(parts[0], parts[1], keyB64)) return null;

  if (claims.v !== SUPPORTED_VERSION || claims.typ !== type || claims.sub !== subject) return null;
  if (!PAID_TIERS.has(claims.tier)) return null;
  return inWindow(claims, trust.nowMs ?? Date.now()) ? claims : null;
}
