import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { createStyler } from './ansi.mjs';
import { siteBase, DEFAULT_API_BASE } from './api-utils.mjs';
import { readCliTokenTier } from './cli-auth.mjs';
import { verifyEntitlementToken, legacyTrustAllowed, defaultTrust, sha256Hex, hasKeys } from './license-token.mjs';
import {
  readOrCreateMachineSecret as readOrCreateHmacSecret,
  signHmac,
  verifyHmac as verifyLicenseHmac,
} from './machine-secret.mjs';

// Mixed into the HMAC key so that knowing the license key alone is not sufficient
// to forge a valid signature — an attacker also needs this constant from the source.
export const LICENSE_HMAC_SALT = 'tl-lic-v1';
export const LICENSE_TIERS = { free: 0, pro: 1, team: 2, enterprise: 3 };
const LICENSE_FILE = 'license.json';
const REVALIDATION_DAYS = 7;   // attempt background revalidation after this many days
export const GRACE_DAYS = 30;   // treat license as invalid if not revalidated within this window
const MS_PER_DAY = 86400000;
const upgradeUrl = () => `${siteBase()}/#pricing`;

const ANSI_RE_LIC = /\x1b\[[0-9;]*m|\x1b\]8;[^\x07]*\x07/g;
const visLen = (s) => s.replace(ANSI_RE_LIC, '').length;
function padInner(str, width) {
  return str + ' '.repeat(Math.max(0, width - visLen(str)));
}

export function readLicense(configDir = DEFAULT_CONFIG_DIR) {
  const filePath = path.join(configDir, LICENSE_FILE);
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const { sig, ...payload } = data;
    // No signature means no verifiable authenticity — trusting it would let
    // anyone fabricate a license.json from scratch with no sig field at all.
    if (!sig) return null;

    // Always verify against the machine secret (created here if this is the
    // first read ever, e.g. fresh install). There is deliberately no fallback
    // to a "legacy key-based HMAC" scheme — a signature derived from a key
    // that lives inside the same payload it signs proves nothing; anyone can
    // compute it themselves without ever owning a real license.
    const machineSecret = readOrCreateHmacSecret(configDir);
    return verifyLicenseHmac(sig, payload, `${LICENSE_HMAC_SALT}:${machineSecret}`)
      ? payload : null;
  } catch {
    return null;
  }
}

export function writeLicense(data, configDir = DEFAULT_CONFIG_DIR) {
  fs.mkdirSync(configDir, { recursive: true });
  const filePath = path.join(configDir, LICENSE_FILE);
  const { sig: _, ...payload } = data; // strip any existing sig before re-signing
  const secret = readOrCreateHmacSecret(configDir);
  const mac = signHmac(payload, `${LICENSE_HMAC_SALT}:${secret}`);
  fs.writeFileSync(filePath, JSON.stringify({ ...payload, sig: mac }), { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

// Offline-dev switch. scripts/publish.mjs flips this to false in the published tarball,
// so the environment variable has no effect outside a source checkout.
export const SKIP_LICENSE_ALLOWED = true;

export function skipLicenseActive(env = process.env, allowed = SKIP_LICENSE_ALLOWED) {
  return allowed && env.TICKETLENS_SKIP_LICENSE === 'true';
}

export function isLicensed(tier, configDir = DEFAULT_CONFIG_DIR, trust = defaultTrust()) {
  const required = LICENSE_TIERS[tier] ?? 0;
  if (required === 0) return true;
  if (skipLicenseActive()) return true;

  if (checkOwnLicense(required, configDir, trust)) return true;

  // Team-seat entitlement, server-asserted and synced via login/`tl sync` —
  // covers invited team members who never activated a personal TL- key.
  const syncedTier = LICENSE_TIERS[readCliTokenTier(configDir, trust)] ?? 0;
  return syncedTier >= required;
}

function verifiedToken(license, trust) {
  if (typeof license.token !== 'string' || typeof license.key !== 'string') return null;
  return verifyEntitlementToken(license.token, { type: 'license', subject: sha256Hex(license.key), trust });
}

function expiredLocally(license) {
  return Boolean(license.expiresAt && new Date(license.expiresAt) <= new Date());
}

function legacyGraceLapsed(license) {
  if (!license.validatedAt) return false;
  return (Date.now() - new Date(license.validatedAt)) / MS_PER_DAY > GRACE_DAYS;
}

/**
 * What a readable license.json is worth. A server-signed token is the only proof a
 * client cannot forge, so its tier and window win over every unsigned field. A
 * locally signed file with no token is a legacy install: honoured only until the
 * build's cutoff, so it has time to reach the server and upgrade.
 * `expiresAt` in the file can only take access away (a recorded server revocation).
 */
function entitlement(license, trust) {
  if (expiredLocally(license)) return null;
  const claims = verifiedToken(license, trust);
  if (claims) return { tier: claims.tier, source: 'token' };
  if (!legacyTrustAllowed(trust) || legacyGraceLapsed(license)) return null;
  return { tier: license.tier, source: 'legacy' };
}

function checkOwnLicense(required, configDir, trust) {
  const license = readLicense(configDir);
  if (!license) return false;
  const granted = entitlement(license, trust);
  return granted !== null && (LICENSE_TIERS[granted.tier] ?? 0) >= required;
}

/**
 * Fire-and-forget background revalidation. Call at CLI startup; never awaited.
 * Silently updates license.json when the validation window has elapsed.
 */
export function revalidateIfStale(opts = {}) {
  const { configDir = DEFAULT_CONFIG_DIR, fetcher = globalThis.fetch, trust = defaultTrust() } = opts;
  const license = readLicense(configDir);
  if (!license?.key || !license?.validatedAt) return;
  const daysSince = (Date.now() - new Date(license.validatedAt)) / MS_PER_DAY;
  if (daysSince < REVALIDATION_DAYS && !upgradeDue(license, configDir, trust)) return;
  revalidateLicense({ configDir, fetcher, trust }).catch(() => {});
}

const UPGRADE_RETRY_MS = 6 * 3600000;
const UPGRADE_MARKER = 'license-upgrade-attempt';

// A license with no verifiable token (a legacy file, or an expired token) is refreshed at the
// next startup instead of waiting out the 7-day window, so installs reach the server well
// before the legacy cutoff. A revoked license is left alone. The marker throttles retries
// and, when it cannot be written, blocks the attempt: no throttle means no loop.
function upgradeDue(license, configDir, trust) {
  if (!hasKeys(trust) || verifiedToken(license, trust) || expiredLocally(license)) return false;
  return claimUpgradeAttempt(path.join(configDir, UPGRADE_MARKER));
}

function claimUpgradeAttempt(marker) {
  try {
    if (Date.now() - fs.statSync(marker).mtimeMs < UPGRADE_RETRY_MS) return false;
  } catch { /* no marker yet */ }
  try {
    fs.writeFileSync(marker, new Date().toISOString(), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Styled upsell prompt — written to stderr, never pollutes stdout.
 */
export function showUpgradePrompt(requiredTier, featureFlag, { stream = process.stderr } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const tier = requiredTier.charAt(0).toUpperCase() + requiredTier.slice(1);
  const W = 44; // inner width
  const bc = (t) => s.dim(t);

  const featureLine = padInner(` ${s.yellow('◆')} ${s.bold(featureFlag)} requires ${s.bold(s.cyan(tier))}`, W);
  const url = upgradeUrl();
  const upgradeLine = padInner(`  ${s.dim('Upgrade:')}  ${s.link(url, s.cyan(url))}`, W);
  const activateLine = padInner(`  ${s.dim('Or run:')}   ${s.dim('ticketlens activate <KEY>')}`, W);
  const blank = ' '.repeat(W);

  stream.write('\n');
  stream.write(`  ${bc('┌' + '─'.repeat(W) + '┐')}\n`);
  stream.write(`  ${bc('│')}${featureLine}${bc('│')}\n`);
  stream.write(`  ${bc('│')}${blank}${bc('│')}\n`);
  stream.write(`  ${bc('│')}${upgradeLine}${bc('│')}\n`);
  stream.write(`  ${bc('│')}${activateLine}${bc('│')}\n`);
  stream.write(`  ${bc('└' + '─'.repeat(W) + '┘')}\n`);
  stream.write('\n');
}

const LEMONSQUEEZY_ACTIVATE_URL = 'https://api.lemonsqueezy.com/v1/licenses/activate';
const LEMONSQUEEZY_VALIDATE_URL = 'https://api.lemonsqueezy.com/v1/licenses/validate';

// TL- keys are issued by TicketLens itself (LicenseIssuanceService::KEY_PREFIX), never by
// LemonSqueezy — sending one to the LemonSqueezy fallback always fails, confusingly (backlog #30).
// They go to TICKETLENS_API_URL when set, else to the build's default API (the published
// package ships the production URL there), so a TL- key still refreshes with the variable unset.
const TL_ISSUED_KEY_RE = /^TL-/i;

function ticketLensLicenseUrl(action) {
  const base = process.env.TICKETLENS_API_URL || DEFAULT_API_BASE;
  return `${base.replace(/\/$/, '')}/v1/licenses/${action}`;
}

function resolveLicenseUrl(action, fallback, key) {
  return (process.env.TICKETLENS_API_URL || TL_ISSUED_KEY_RE.test(key)) ? ticketLensLicenseUrl(action) : fallback;
}

// Only a token that verifies against an embedded key is ever stored. A fake server's
// token is dropped here, so it can neither unlock anything nor clutter license.json.
function acceptedToken(data, key, trust) {
  const token = data?.token;
  return verifyEntitlementToken(token, { type: 'license', subject: sha256Hex(key), trust }) ? token : undefined;
}

// LemonSqueezy keys validate at LemonSqueezy, which signs nothing. Ask the TicketLens
// API for the token once the key is known good. Best effort: failure keeps the
// legacy path alive until the cutoff and never fails the activation itself.
const TOKEN_FETCH_TIMEOUT_MS = 10000;

async function fetchTokenFromTicketLens(key, fetcher, trust, instance) {
  try {
    const res = await fetcher(ticketLensLicenseUrl('validate'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ license_key: key, instance_name: instance }),
      signal: AbortSignal.timeout(TOKEN_FETCH_TIMEOUT_MS),
    });
    return acceptedToken(await res.json(), key, trust);
  } catch {
    return undefined;
  }
}

async function tokenAfterSuccess(data, key, { url, lemonSqueezyUrl, fetcher, trust, instance }) {
  const direct = acceptedToken(data, key, trust);
  if (direct || url !== lemonSqueezyUrl || !hasKeys(trust)) return direct;
  return fetchTokenFromTicketLens(key, fetcher, trust, instance);
}

function resolveActivateUrl(key) {
  return resolveLicenseUrl('activate', LEMONSQUEEZY_ACTIVATE_URL, key);
}

function resolveValidateUrl(key) {
  return resolveLicenseUrl('validate', LEMONSQUEEZY_VALIDATE_URL, key);
}

function extractTier(meta) {
  if (!meta) return 'pro';
  const name = (meta.variant_name || meta.product_name || '').toLowerCase();
  if (name.includes('team')) return 'team';
  return 'pro';
}

// Keys are embedded, legacy trust is over, and the server gave no verifiable token: the
// license file saved fine but grants nothing. Say so instead of announcing success.
function unlockWarning(token, trust) {
  if (token || !hasKeys(trust) || legacyTrustAllowed(trust)) return {};
  return { warning: 'Activated, but the server returned no signed token, so this key unlocks nothing yet. Run `ticketlens doctor --fix` to retry.' };
}

export async function activateLicense(rawKey, opts = {}) {
  const key = String(rawKey ?? '').trim();
  const { configDir = DEFAULT_CONFIG_DIR, fetcher = globalThis.fetch, instanceName, trust = defaultTrust() } = opts;
  const instance = instanceName || os.hostname();

  const url = resolveActivateUrl(key);

  try {
    const res = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ license_key: key, instance_name: instance }),
    });

    const data = await res.json();

    if (!data.activated && !data.valid) {
      return { success: false, error: data.error || data.message || 'Invalid license key.' };
    }

    const meta = data.meta || {};
    const tier = extractTier(meta);
    const licenseKey = data.license_key?.key || key;
    const token = await tokenAfterSuccess(data, licenseKey, { url, lemonSqueezyUrl: LEMONSQUEEZY_ACTIVATE_URL, fetcher, trust, instance });

    const license = {
      key: licenseKey,
      tier,
      email: meta.customer_email || null,
      provider: 'lemonsqueezy',
      instanceId: data.instance?.id || null,
      validatedAt: new Date().toISOString(),
      ...(meta.ends_at ? { expiresAt: meta.ends_at } : {}),
      ...(token ? { token } : {}),
    };

    writeLicense(license, configDir);
    return { success: true, tier, email: license.email, ...unlockWarning(token, trust) };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function revalidateLicense(opts = {}) {
  const { configDir = DEFAULT_CONFIG_DIR, fetcher = globalThis.fetch, instanceName, trust = defaultTrust() } = opts;
  const license = readLicense(configDir);
  if (!license) return { success: false, error: 'No license found.' };

  const instance = instanceName || os.hostname();

  const url = resolveValidateUrl(license.key);

  try {
    const res = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ license_key: license.key, instance_name: instance }),
    });

    const data = await res.json();

    // Only an explicit verdict changes state. An error body (rate limit, 5xx) has no
    // boolean `valid` and must neither revoke nor refresh the license.
    if (data.valid === false) {
      license.expiresAt = new Date().toISOString();
      writeLicense(license, configDir);
      return { success: false, error: 'License is no longer valid.' };
    }
    if (data.valid !== true) return { success: true, tier: license.tier, cached: true };

    const token = await tokenAfterSuccess(data, license.key, { url, lemonSqueezyUrl: LEMONSQUEEZY_VALIDATE_URL, fetcher, trust, instance });
    if (token) license.token = token;
    license.validatedAt = new Date().toISOString();
    if (data.meta?.ends_at) license.expiresAt = data.meta.ends_at;
    else delete license.expiresAt;
    writeLicense(license, configDir);
    return { success: true, tier: license.tier };
  } catch {
    return { success: true, tier: license.tier, cached: true };
  }
}

export function checkLicense(configDir = DEFAULT_CONFIG_DIR, trust = defaultTrust()) {
  const license = readLicense(configDir);
  if (!license) return { tier: 'free', active: false };

  const expired = expiredLocally(license);
  const granted = entitlement(license, trust);
  // A legacy file past the build's cutoff still reads fine but grants nothing.
  const legacyRetired = granted === null && !expired && !legacyTrustAllowed(trust);

  return {
    tier: granted?.tier ?? license.tier,
    source: granted?.source ?? 'none',
    hasToken: typeof license.token === 'string',
    active: !expired && !legacyRetired,
    expired,
    email: license.email,
    key: license.key,
    validatedAt: license.validatedAt,
  };
}
