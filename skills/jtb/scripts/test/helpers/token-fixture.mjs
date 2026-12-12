// Test-only Ed25519 signer that mirrors the backend token format. Never holds a real key.
import crypto from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');

export function makeSigner(kid = 'k1') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const rawPublic = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return {
    kid,
    publicKeyB64: rawPublic.toString('base64'),
    keys: { [kid]: rawPublic.toString('base64') },
    sign(claims, { signWith = privateKey } = {}) {
      const payload = b64u(JSON.stringify(claims));
      return `${payload}.${b64u(crypto.sign(null, Buffer.from(payload, 'ascii'), signWith))}`;
    },
  };
}

export const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

const DAY = 86400000;

export function licenseClaims(key, { tier = 'pro', kid = 'k1', nowMs = Date.now(), days = 30, expiresAt, typ = 'license', sub } = {}) {
  return {
    v: 1, typ, kid, sub: sub ?? sha256Hex(key), tier,
    iat: new Date(nowMs).toISOString(),
    notAfter: new Date(nowMs + days * DAY).toISOString(),
    ...(expiresAt ? { expiresAt } : {}),
  };
}

export function trustOf(signer, extra = {}) {
  return { keys: signer.keys, legacyUntilMs: null, nowMs: undefined, ...extra };
}
