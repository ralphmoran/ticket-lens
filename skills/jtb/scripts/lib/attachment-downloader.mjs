/**
 * Downloads ticket attachments from Jira to a local cache directory.
 * Supports all file types; respects a per-file size cap.
 * Auth headers are required — Jira attachment URLs are not public.
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildAuthHeader, isSafeRedirectUrl, validateResolvedHost, defaultLookupFor } from './jira-client.mjs';
import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { attachmentCapFor } from './attachment-caps.mjs';
import { singleLine } from './ticket-brief-fields.mjs';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_REDIRECT_HOPS = 2;
const MAX_ERROR_TEXT = 200; // a server reason phrase is remote text: one line, capped

/**
 * DNS-validates the initial URL, then follows any redirect chain manually,
 * re-validating (blocklist + DNS) EVERY hop — not just the first.
 * `redirect:'follow'` on the first hop's target would let that host issue a
 * second, unvalidated redirect straight through (audit 2026-07-07 §4.1
 * code-review remediation). Auth headers are only ever sent on the initial
 * request — every hop after that is auth-less, matching Jira Cloud's
 * presigned-URL CDN redirect model.
 *
 * `allowPrivateIp` only ever applies to the initial hop (the user's own
 * trusted Jira origin). A redirect target is server-controlled — a
 * categorically different trust domain — so it is never passed through,
 * regardless of the caller's trust level.
 */
async function followValidatedRedirects(initialUrl, fetcher, lookup, headers, allowPrivateIp = false) {
  let url = initialUrl;
  await validateResolvedHost(new URL(url).hostname, lookup, allowPrivateIp);
  let response = await fetcher(url, { headers, redirect: 'manual' });
  let hops = 0;
  while (response.status >= 300 && response.status < 400) {
    hops++;
    if (hops > MAX_REDIRECT_HOPS) {
      throw new Error(`Too many redirects (>${MAX_REDIRECT_HOPS}) following ${initialUrl}`);
    }
    const location = response.headers?.get?.('location');
    if (!location) throw new Error('Redirect without Location header');
    const redirectUrl = new URL(location, url).href;
    if (!isSafeRedirectUrl(redirectUrl)) {
      throw new Error(`Redirect to blocked host (${new URL(redirectUrl).hostname}) rejected`);
    }
    await validateResolvedHost(new URL(redirectUrl).hostname, lookup);
    url = redirectUrl;
    // Safe CDN/S3 redirect — follow without auth (presigned URLs are self-authorizing)
    response = await fetcher(url, { redirect: 'manual' });
  }
  return response;
}

// True when a ticket key is one plain folder name: no separator, no "." or "..", no NUL.
function isFolderName(key) {
  return key !== '' && key !== '.' && key !== '..' && !key.includes('\0') && key === path.basename(key);
}

/**
 * @param {object} ticket         Normalized ticket (from normalizeTicket)
 * @param {object} opts
 * @param {object} opts.env       Env-like object with JIRA_BASE_URL + auth vars
 * @param {Function} opts.fetcher fetch-compatible function (default: globalThis.fetch)
 * @param {string} opts.configDir Base config dir (default: ~/.ticketlens)
 * @param {boolean} opts.noCache  Force re-download even if cached (default: false)
 * @param {number} opts.maxAttachments  File-count cap (default: the tier cap for configDir)
 * @param {Function} opts.onProgress  Optional callback(msg: string) for progress lines
 * @param {boolean} opts.allowPrivateIp  Skip the private-IP DNS check on the initial hop only (default: false)
 *
 * @returns {Promise<Array<{filename, mimeType, size, localPath, skipped, skipReason, error}>>}
 */
export async function downloadAttachments(ticket, opts = {}) {
  const {
    env = process.env,
    fetcher = globalThis.fetch,
    lookup = defaultLookupFor(fetcher),
    configDir = DEFAULT_CONFIG_DIR,
    noCache = false,
    onProgress = null,
    allowPrivateIp = false,
    maxAttachments = attachmentCapFor(configDir),
  } = opts;

  const attachments = (ticket.attachments ?? []).filter(a => a.content);
  if (attachments.length === 0) return [];

  // The ticket key names a folder. It comes from the tracker's reply, so a key such as "../../x"
  // must never move the downloads out of the cache; nothing is created or written in that case.
  const key = String(ticket.key);
  if (!isFolderName(key)) {
    return attachments.map(a => makeResult(a, null, 'error', 'unsafe ticket key'));
  }
  const cacheDir = path.join(configDir, 'cache', key);
  fs.mkdirSync(cacheDir, { recursive: true });

  const jiraOrigin = env.JIRA_BASE_URL ? new URL(env.JIRA_BASE_URL).origin : null;

  // Attachments beyond the limit are bulk-skipped
  const capped = attachments.slice(0, maxAttachments);
  const limited = attachments.slice(maxAttachments).map(a => makeResult(a, null, 'limit', null));

  // Pre-classify: resolve immediate results, collect pending downloads
  const results = new Array(capped.length);
  const pending = [];

  for (let i = 0; i < capped.length; i++) {
    const a = capped[i];
    const shown = singleLine(a.filename); // log lines show the name on one clean line

    if (a.size && a.size > MAX_FILE_BYTES) {
      onProgress?.(`  skipped   ${shown} (${formatSize(a.size)} — exceeds 10 MB limit)`);
      results[i] = makeResult(a, null, 'too-large', null);
      continue;
    }

    const localPath = path.join(cacheDir, sanitizeFilename(a.filename));

    if (!noCache && fs.existsSync(localPath)) {
      onProgress?.(`  cached    ${shown}`);
      results[i] = makeResult(a, localPath, 'cached', null);
      continue;
    }

    // SSRF protection: only send auth headers to the configured Jira origin
    let contentOrigin;
    try { contentOrigin = new URL(a.content).origin; } catch { contentOrigin = null; }
    if (!contentOrigin || contentOrigin !== jiraOrigin) {
      onProgress?.(`  blocked   ${shown} (cross-origin URL rejected)`);
      results[i] = makeResult(a, null, 'ssrf-blocked', null);
      continue;
    }

    pending.push({ a, localPath, i, shown });
  }

  // Download pending attachments in parallel batches of 3
  const BATCH = 3;
  for (let b = 0; b < pending.length; b += BATCH) {
    await Promise.all(pending.slice(b, b + BATCH).map(async ({ a, localPath, i, shown }) => {
      onProgress?.(`  download  ${shown}`);
      try {
        const headers = buildAuthHeader(env);
        const response = await followValidatedRedirects(a.content, fetcher, lookup, headers, allowPrivateIp);
        if (!response.ok) throw new Error(`HTTP ${response.status} (${response.statusText})`);
        const buffer = await response.arrayBuffer();
        fs.writeFileSync(localPath, Buffer.from(buffer));
        results[i] = makeResult(a, localPath, null, null);
      } catch (err) {
        const reason = singleLine(err.message, MAX_ERROR_TEXT);
        process.stderr.write(`  warning: failed to download ${shown}: ${reason}\n`);
        results[i] = makeResult(a, null, 'error', reason);
      }
    }));
  }

  return [...results, ...limited];
}

export function formatSize(bytes) {
  if (!bytes) return '?';
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function makeResult(attachment, localPath, skipReason, error) {
  return {
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    size: attachment.size,
    localPath,
    skipped: localPath === null || skipReason === 'cached',
    skipReason,
    error,
  };
}

const DIRECTORY_NAME = /^\.{0,2}$/;

export function sanitizeFilename(filename) {
  // Strip directory components, replace unsafe chars, preserve extension
  const name = path.basename(filename).replace(/[^a-zA-Z0-9._\-]/g, '_');
  // "", "." and ".." name a directory, not a file: path.join would leave the attachments folder.
  return DIRECTORY_NAME.test(name) ? '_' : name;
}
