import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { scanForLeaks } from './leak-scanner.mjs';
import { parseKeyList } from '../skills/jtb/scripts/lib/license-token.mjs';

const LOCAL_RE = /localhost|127\.0\.0\.1|\.test(:\d+)?(\/|$)/i;

/**
 * @param {string} defaultApiBase
 * @param {string|undefined} tag
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkApiBase(defaultApiBase, tag = 'latest') {
  const resolvedTag = tag || 'latest'; // treat undefined/empty as 'latest'
  if (resolvedTag !== 'latest') {
    return { ok: true, reason: `tag '${resolvedTag}' — skipping production URL check` };
  }
  if (LOCAL_RE.test(defaultApiBase)) {
    return {
      ok: false,
      reason: `DEFAULT_API_BASE is still a local URL (${defaultApiBase}). ` +
        `Update it to the production URL in api-utils.mjs before publishing to 'latest'.`,
    };
  }
  return { ok: true, reason: `production URL looks good (${defaultApiBase})` };
}

const declarationRe = (name) => new RegExp(
  `^(export const ${name}\\s*=\\s*)('[^']*'|true|false)(\\s*;[ \\t]*(?://[^\\n]*)?)$`, 'gm');

/**
 * Read a top-level `export const NAME = <string|boolean>;` value.
 * Returns null unless the name is declared exactly once, in that exact shape. Any
 * comment trick, second declaration or trailing expression therefore fails closed.
 * @param {string} source
 * @param {string} name
 * @returns {string|boolean|null}
 */
export function readConst(source, name) {
  const heads = source.match(new RegExp(`^export const ${name}\\b`, 'gm')) ?? [];
  const full = [...source.matchAll(declarationRe(name))];
  if (heads.length !== 1 || full.length !== 1) return null;
  const raw = full[0][2];
  return raw.startsWith("'") ? raw.slice(1, -1) : raw === 'true';
}

/**
 * Replace the value of one top-level exported constant.
 * Throws when readConst cannot read it, so a rename can never ship an unswapped build.
 * @param {string} source
 * @param {string} name
 * @param {string} literal  replacement source text, e.g. `false` or `'https://…'`
 * @returns {string}
 */
export function swapConst(source, name, literal) {
  if (readConst(source, name) === null) {
    throw new Error(`${name} not found exactly once; refusing to pack an unswapped build`);
  }
  return source.replace(declarationRe(name), (_, head, __, tail) => `${head}${literal}${tail}`);
}

/**
 * Published builds must not honour the offline-dev license switch.
 * @param {string} licenseSource  source text of license.mjs as it will ship
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkSkipLicenseOff(licenseSource) {
  const value = readConst(licenseSource, 'SKIP_LICENSE_ALLOWED');
  if (value === false) {
    return { ok: true, reason: 'SKIP_LICENSE_ALLOWED is false in the shipped license module' };
  }
  return {
    ok: false,
    reason: value === true
      ? 'SKIP_LICENSE_ALLOWED is still true in the shipped license module. Pack with npm run publish:beta, which flips it.'
      : 'SKIP_LICENSE_ALLOWED was not found exactly once in the license module; refusing to ship an unchecked build.',
  };
}

const MAX_CUTOFF_HORIZON_DAYS = 180;

/**
 * Published builds must carry the public key(s) that verify server-signed licenses and an
 * explicit legacy cutoff. A past cutoff is allowed: it means legacy trust is retired. A
 * cutoff far in the future is a typo that would keep legacy forgery alive.
 * @param {string} tokenSource  source text of license-token.mjs as it will ship
 * @param {number} [nowMs]
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkTrustAnchors(tokenSource, nowMs = Date.now()) {
  const keyCount = Object.keys(parseKeyList(readConst(tokenSource, 'LICENSE_TOKEN_KEY_LIST') ?? '')).length;
  if (keyCount === 0) {
    return { ok: false, reason: 'LICENSE_TOKEN_KEY_LIST holds no valid public key (kid:base64, 32 bytes); refusing to ship a build that cannot verify licenses.' };
  }
  const cutoff = Date.parse(readConst(tokenSource, 'LEGACY_TRUST_UNTIL') ?? '');
  if (Number.isNaN(cutoff)) {
    return { ok: false, reason: 'LEGACY_TRUST_UNTIL is missing or unparseable; set an ISO date (a past date retires legacy trust).' };
  }
  if (cutoff > nowMs + MAX_CUTOFF_HORIZON_DAYS * 86400000) {
    return { ok: false, reason: `LEGACY_TRUST_UNTIL is more than ${MAX_CUTOFF_HORIZON_DAYS} days away; check the date.` };
  }
  const mode = cutoff <= nowMs ? 'legacy trust retired' : `legacy cutoff ${new Date(cutoff).toISOString()}`;
  return { ok: true, reason: `license trust anchors set: ${keyCount} key(s), ${mode}` };
}

const KNOWN_FLAG_RE = /^(--dry-run|--tag=.*|--prod-url=.*)$/;

/**
 * An unknown or repeated flag must stop the run: a mistyped --dry-run would otherwise
 * publish for real, and a repeated --tag would silently pick one value.
 * @param {string[]} args  process.argv.slice(2)
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkPublishFlags(args) {
  const unknown = args.filter(a => !KNOWN_FLAG_RE.test(a));
  if (unknown.length > 0) {
    return { ok: false, reason: `unknown argument(s): ${unknown.map(a => JSON.stringify(a)).join(', ')}. Use --dry-run, --tag=NAME, --prod-url=URL.` };
  }
  for (const prefix of ['--tag=', '--prod-url=', '--dry-run']) {
    if (args.filter(a => a.startsWith(prefix)).length > 1) {
      return { ok: false, reason: `repeated argument: ${prefix.replace(/=$/, '')}` };
    }
  }
  return { ok: true, reason: 'publish flags look good' };
}

/**
 * @param {string[]} args  already checked by checkPublishFlags
 * @returns {{ tag: string|undefined, prodUrl: string|undefined, dryRun: boolean }}
 */
export function parsePublishArgs(args) {
  const valueOf = (prefix) => args.find(a => a.startsWith(prefix))?.slice(prefix.length);
  return { tag: valueOf('--tag='), prodUrl: valueOf('--prod-url='), dryRun: args.includes('--dry-run') };
}

/**
 * A crashed earlier run can leave swapped values on disk. Packing those would capture
 * them as "originals" and restore them for good, so refuse to start.
 * @param {string} licenseSource
 * @param {string} apiSource
 * @param {string} prodUrl
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkSourcesAreDev(licenseSource, apiSource, prodUrl) {
  if (readConst(licenseSource, 'SKIP_LICENSE_ALLOWED') !== true) {
    return { ok: false, reason: 'SKIP_LICENSE_ALLOWED is not true on disk: a crashed run may have left the sources swapped. Run git checkout on the two lib files.' };
  }
  const base = readConst(apiSource, 'DEFAULT_API_BASE');
  if (typeof base !== 'string' || base === prodUrl || !LOCAL_RE.test(base)) {
    return { ok: false, reason: 'DEFAULT_API_BASE on disk is not a local dev URL: a crashed run may have left the sources swapped.' };
  }
  return { ok: true, reason: 'sources hold the local dev values' };
}

const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROD_URL_RE = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~/-]*)?$/;

/**
 * The dist-tag and production URL are passed to npm and baked into the tarball.
 * @param {string} tag
 * @param {string} prodUrl
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkPublishArgs(tag, prodUrl) {
  if (!TAG_RE.test(tag)) return { ok: false, reason: `invalid --tag value: ${JSON.stringify(tag)}` };
  if (!PROD_URL_RE.test(prodUrl)) {
    return { ok: false, reason: `--prod-url must be a plain https URL, got ${JSON.stringify(prodUrl)}` };
  }
  return { ok: true, reason: `publish arguments look good (tag ${tag})` };
}

/**
 * @param {string} root  absolute path to the package root
 * @param {string[]} filesList  package.json's `files` array
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkForLeaks(root, filesList) {
  const violations = scanForLeaks(root, filesList);
  if (violations.length > 0) {
    return {
      ok: false,
      reason: `Found ${violations.length} employer/pilot-client leak(s) in shipped files:\n` +
        violations.map(v => `  - ${v}`).join('\n'),
    };
  }
  return { ok: true, reason: 'no employer/pilot-client leaks found in shipped files' };
}

/**
 * Prints each check's reason. On any failure, prints failures to stderr as
 * ERRORs and returns false (no successes are printed in that case). When every
 * check passes it prints each success reason to stdout and returns true.
 * @param {{ ok: boolean, reason: string }[]} checks
 * @param {string} logPrefix  e.g. '[preflight]' or '[publish] Preflight:'
 * @returns {boolean}
 */
export function reportChecks(checks, logPrefix) {
  const failed = checks.filter(c => !c.ok);
  if (failed.length > 0) {
    for (const { reason } of failed) process.stderr.write(`\n${logPrefix} ERROR: ${reason}\n`);
    process.stderr.write('\n');
    return false;
  }
  for (const { reason } of checks) process.stdout.write(`${logPrefix} ${reason}\n`);
  return true;
}

/**
 * Same as reportChecks, then exits 1 on failure.
 * @param {{ ok: boolean, reason: string }[]} checks
 * @param {string} logPrefix  e.g. '[preflight]' or '[publish] Preflight:'
 */
export function runChecks(checks, logPrefix) {
  if (!reportChecks(checks, logPrefix)) process.exit(1);
}

// Only run when invoked directly (not when imported by tests)
const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const __dir = dirname(fileURLToPath(import.meta.url));
  const root = resolve(__dir, '..');
  const apiUtilsPath = join(__dir, '../skills/jtb/scripts/lib/api-utils.mjs');
  const source = readFileSync(apiUtilsPath, 'utf8');
  const defaultApiBase = readConst(source, 'DEFAULT_API_BASE') ?? '';
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

  const tag = process.env.npm_config_tag;
  const licenseSource = readFileSync(join(__dir, '../skills/jtb/scripts/lib/license.mjs'), 'utf8');
  const tokenSource = readFileSync(join(__dir, '../skills/jtb/scripts/lib/license-token.mjs'), 'utf8');
  const checks = [checkApiBase(defaultApiBase, tag), checkSkipLicenseOff(licenseSource), checkTrustAnchors(tokenSource), checkForLeaks(root, pkg.files)];

  runChecks(checks, '[preflight]');
  process.exit(0);
}
