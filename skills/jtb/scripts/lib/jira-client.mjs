/**
 * Jira REST API client supporting Cloud and Server/Data Center.
 * Normalizes responses into a consistent shape.
 * Supports v2 (Server/DC) and v3 (Cloud) API versions.
 */

import { adfToText, textToAdf, appendNodesToAdf } from './adf-converter.mjs';
import { lookup as dnsLookup } from 'node:dns/promises';
import { cleanTicketFields } from './ticket-clean.mjs';
import { parseTimeTracking } from './time-tracking.mjs';
import { parseSprint } from './jira-sprint.mjs';

function toText(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  return adfToText(value);
}

/**
 * Escapes a value for safe interpolation into a double-quoted JQL string
 * literal. Single source of truth — do not duplicate in callers.
 */
export function escapeJql(s) {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Returns the ISO date string when the ticket entered its current status,
 * derived from Jira's changelog history. Walks backwards (most recent first)
 * to find the last transition whose `toString` matches `currentStatus`.
 * Returns null when changelog is absent or has no matching transition.
 */
export function parseStatusChangedAt(changelog, currentStatus) {
  if (!changelog?.histories?.length || !currentStatus) return null;
  for (let i = changelog.histories.length - 1; i >= 0; i--) {
    const history = changelog.histories[i];
    const item = history.items?.find(it => it.field === 'status' && it.toString === currentStatus);
    if (item) return history.created ?? null;
  }
  return null;
}

/** `{ timeTracking }` when Jira sent time data, else nothing: tickets without it keep their exact keys. */
function timeTrackingEntry(fields) {
  const timeTracking = parseTimeTracking(fields);
  return timeTracking ? { timeTracking } : {};
}

export function normalizeTicket(raw) {
  const f = raw.fields;
  const currentStatus = f.status?.name ?? null;
  // statusChangedAt: when the ticket entered its current status.
  // Only populated when raw.changelog is present (i.e. ?expand=changelog was requested).
  // Falls back to ticket.created when changelog is present but no matching transition exists
  // (ticket was created in its current status and never transitioned away then back).
  const statusChangedAt = raw.changelog !== undefined
    ? (parseStatusChangedAt(raw.changelog, currentStatus) ?? (f.created ?? null))
    : null;
  return cleanTicketFields({
    key: raw.key,
    summary: f.summary,
    type: f.issuetype?.name ?? null,
    status: currentStatus,
    priority: f.priority?.name ?? null,
    assignee: f.assignee?.displayName ?? null,
    reporter: f.reporter?.displayName ?? null,
    description: toText(f.description),
    created: f.created ?? null,
    updated: f.updated ?? null,
    statusChangedAt,
    sprint: parseSprint(f, raw.schema),
    ...timeTrackingEntry(f),
    labels: f.labels ?? [],
    components: (f.components ?? []).map(c => c.name),
    comments: (f.comment?.comments ?? []).map(c => ({
      author: c.author?.displayName ?? c.author?.name ?? null,
      authorAccountId: c.author?.accountId ?? null,
      authorName: c.author?.name ?? null,
      body: toText(c.body),
      created: c.created,
    })),
    linkedIssues: (f.issuelinks ?? []).map(link => {
      const direction = link.outwardIssue ? 'outward' : 'inward';
      const issue = link.outwardIssue ?? link.inwardIssue;
      return {
        // The link's own id, not either ticket's: unlinking deletes by it.
        ...(link.id && { linkId: link.id }),
        direction,
        linkType: link.type.name,
        // The actual directional wording ("is duplicated by" / "duplicates") as
        // named in Jira itself, not just the link type's generic name — lets
        // callers show the user's own words instead of inventing new phrasing.
        linkPhrase: direction === 'outward' ? link.type.outward : link.type.inward,
        key: issue.key,
        summary: issue.fields.summary,
        status: issue.fields.status?.name ?? null,
        type: issue.fields.issuetype?.name ?? null,
      };
    }),
    attachments: (f.attachment ?? []).map(a => ({
      id: a.id ?? null,
      filename: a.filename,
      mimeType: a.mimeType ?? null,
      size: a.size,
      content: a.content ?? null,
    })),
  });
}

// RFC-1918 + link-local + loopback + localhost + IPv6 ULA/link-local + CGN NAT
// blocked to prevent SSRF. Each pattern matches the FULL CIDR range, not a
// single literal value — a narrower match (e.g. exact "fc00:") lets addresses
// elsewhere in the same reserved block sail through (audit 2026-07-07 §4.1
// code-review remediation).
const BLOCKED_PATTERNS = [
  /^127\./,                                  // 127.0.0.0/8 loopback
  /^10\./,                                   // 10.0.0.0/8 RFC1918
  /^172\.(1[6-9]|2\d|3[01])\./,               // 172.16.0.0/12 RFC1918
  /^192\.168\./,                             // 192.168.0.0/16 RFC1918
  /^169\.254\./,                             // 169.254.0.0/16 link-local + cloud metadata
  /^0\./,                                    // 0.0.0.0/8 "this network"
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // 100.64.0.0/10 Carrier-Grade NAT
  /^::1$/,                                   // IPv6 loopback
  /^::ffff:/i,                               // IPv4-mapped IPv6
  /^f[cd][0-9a-f]{2}:/i,                     // fc00::/7 Unique Local Address (covers real-world fd00::/8)
  /^fe[89ab][0-9a-f]:/i,                     // fe80::/10 link-local
  /^localhost$/i,
];

function normalizeHostname(hostname) {
  return hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/**
 * @param {string} url
 * @param {boolean} [allowPrivateIp] - skip the private/internal blocklist check
 *   for THIS hostname. Set only via explicit interactive user confirmation
 *   during setup, persisted per-profile — never from synced/network data
 *   (see team-jira-sync.mjs). HTTPS enforcement is never skippable.
 */
export function validateBaseUrl(url, allowPrivateIp = false) {
  let parsed;
  try { parsed = new URL(url); } catch {
    throw new Error(`JIRA_BASE_URL is not a valid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`JIRA_BASE_URL must use HTTPS (got ${parsed.protocol})`);
  }
  if (allowPrivateIp) return;
  const hostname = normalizeHostname(parsed.hostname);
  if (BLOCKED_PATTERNS.some(re => re.test(hostname))) {
    const err = new Error(`JIRA_BASE_URL hostname is blocked (${hostname})`);
    err.code = 'PRIVATE_IP_BLOCKED';
    err.blockedHostname = hostname;
    err.blockedAddress = null;
    throw err;
  }
}

/**
 * Validates a redirect target URL: HTTPS + hostname not in the private/internal
 * blocklist. Shared by attachment-downloader (CDN redirect follow) — the API
 * client itself never follows redirects (see guardedFetch).
 */
export function isSafeRedirectUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'https:') return false;
  const hostname = normalizeHostname(parsed.hostname);
  return !BLOCKED_PATTERNS.some(re => re.test(hostname));
}

/**
 * Shared default for the `lookup` opt across every call site: the real DNS
 * resolver only when the caller is using the real fetch (production), null
 * for mocked fetchers (tests — no socket opens, nothing to protect).
 */
export function defaultLookupFor(fetcher) {
  return fetcher === globalThis.fetch ? dnsLookup : null;
}

// Per-lookup-fn DNS validation cache: WeakMap<lookupFn, Map<hostname, Promise<void>>>.
// Keying by the lookup function isolates test stubs from each other and from the
// real resolver, with zero reset hooks needed. Entries are deleted once their
// promise settles (see below) — this dedupes only genuinely concurrent lookups,
// never sequential ones.
const dnsValidationCaches = new WeakMap();

/**
 * DNS-rebinding guard: resolves `hostname` and rejects if ANY returned address
 * matches BLOCKED_PATTERNS. The upfront validateBaseUrl check only sees the
 * hostname *string*; a passing hostname can still resolve to 127.0.0.1 or
 * 169.254.169.254 at connect time. Fail-closed: resolver errors propagate.
 *
 * Cache entries are deleted as soon as their promise settles, so the cache
 * only dedupes calls that are truly in flight at the same instant (e.g. a
 * Promise.all fan-out over linked tickets) — it never lets a sequential call
 * reuse a stale verdict. A cache with no expiry would hand a DNS-rebinding
 * attacker the whole CLI run's wall-clock duration to flip the record after
 * the first (validated) resolution; this way each sequential call re-resolves.
 *
 * Known residual: TOCTOU between this lookup and fetch's own resolution within
 * a SINGLE call — a TTL-0 rebinder can still race that one connection. Full
 * IP-pinning needs a custom undici Agent, which would break the zero-dependency
 * constraint. This check raises the bar; it does not eliminate a single-call race.
 *
 * `lookup` is null when the fetcher is mocked (tests) — no socket opens, so
 * there is nothing to protect. Production always uses globalThis.fetch, which
 * always gets the real resolver (see defaultLookupFor).
 *
 * `allowPrivateIp` skips the lookup entirely (not just the block) when a
 * profile has an explicit, user-confirmed trust exception for this exact
 * hostname — set only during interactive setup, never from synced/network
 * data. Skipping the resolution outright (rather than resolving-then-
 * ignoring) avoids the DNS round-trip and sidesteps any question of how the
 * per-lookup-fn cache should key on a flag that no real caller varies
 * concurrently for the same hostname.
 */
export async function validateResolvedHost(hostname, lookup, allowPrivateIp = false) {
  if (!lookup || allowPrivateIp) return;
  let cache = dnsValidationCaches.get(lookup);
  if (!cache) {
    cache = new Map();
    dnsValidationCaches.set(lookup, cache);
  }
  if (!cache.has(hostname)) {
    const validation = (async () => {
      const addresses = await lookup(hostname, { all: true });
      for (const { address } of addresses) {
        if (BLOCKED_PATTERNS.some(re => re.test(address))) {
          const err = new Error(`Hostname ${hostname} resolves to a blocked address (${address}) — refusing to connect`);
          err.code = 'PRIVATE_IP_BLOCKED';
          err.blockedHostname = hostname;
          err.blockedAddress = address;
          throw err;
        }
      }
    })();
    validation.catch(() => {}).finally(() => cache.delete(hostname));
    cache.set(hostname, validation);
  }
  return cache.get(hostname);
}

/**
 * Single enforcement point for all Jira API calls:
 *  1. DNS-validate the target host (when a resolver is available).
 *  2. Force redirect:'manual' — call sites cannot forget or override it.
 *  3. Refuse ANY 3xx. A redirect on a REST endpoint means JIRA_BASE_URL is
 *     misconfigured, not normal Jira behavior. Refusing (instead of following)
 *     means credentials can never cross a redirect — this deliberately keeps
 *     fetch's own auth-strip protection irrelevant rather than overriding it.
 * Error message carries the redirect target's HOSTNAME only — Location values
 * can contain presigned tokens in path/query.
 */
export async function guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp = false }) {
  await validateResolvedHost(new URL(url).hostname, lookup, allowPrivateIp);
  const response = await fetcher(url, { ...fetchOpts, redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) {
    let target = 'unknown host';
    const location = response.headers?.get?.('location');
    if (location) {
      try { target = new URL(location, url).hostname; } catch {}
    }
    const err = new Error(`Jira API redirected to ${target} — refusing to follow; check JIRA_BASE_URL`);
    err.status = response.status;
    throw err;
  }
  return response;
}

export function buildAuthHeader(env) {
  if (env.JIRA_PAT) {
    return { Authorization: `Bearer ${env.JIRA_PAT}` };
  }
  const encoded = Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString('base64');
  return { Authorization: `Basic ${encoded}` };
}

export async function fetchCurrentUser(opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const headers = { ...buildAuthHeader(env), 'Content-Type': 'application/json' };

  const url = `${baseUrl}/rest/api/${apiVersion}/myself`;
  const fetchOpts = { headers };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });

  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} fetching current user`);
    err.status = response.status;
    throw err;
  }

  const raw = await response.json();
  return {
    accountId: raw.accountId ?? null,
    name: raw.name ?? null,
    displayName: raw.displayName ?? null,
    emailAddress: raw.emailAddress ?? null,
  };
}

export async function fetchStatuses(opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const headers = { ...buildAuthHeader(env), 'Content-Type': 'application/json' };

  const url = `${baseUrl}/rest/api/${apiVersion}/status`;
  const fetchOpts = { headers };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });

  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} fetching statuses`);
    err.status = response.status;
    throw err;
  }

  const raw = await response.json();
  return [...new Set(raw.map(s => s.name))].sort();
}

/**
 * Lists projects visible to the authenticated user as [{key, name}], key-sorted.
 * v2 (Server/DC): GET /project returns the full array in one response.
 * v3 (Cloud): GET /project/search is paginated — walked until isLast, capped
 * at MAX_PROJECT_PAGES to bound the walk against a misbehaving server.
 */
export async function fetchProjects(opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const headers = { ...buildAuthHeader(env), 'Content-Type': 'application/json' };

  async function getJson(url) {
    const fetchOpts = { headers };
    if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);
    const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
    if (!response.ok) {
      const err = new Error(`Jira API error ${response.status} fetching projects`);
      err.status = response.status;
      throw err;
    }
    return response.json();
  }

  const projects = [];
  if (apiVersion >= 3) {
    const MAX_PROJECT_PAGES = 10;
    const PAGE_SIZE = 50;
    let startAt = 0;
    for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
      const params = new URLSearchParams({ startAt: String(startAt), maxResults: String(PAGE_SIZE) });
      const raw = await getJson(`${baseUrl}/rest/api/3/project/search?${params}`);
      const values = raw.values ?? [];
      for (const p of values) projects.push({ key: p.key, name: p.name ?? '' });
      if (raw.isLast || values.length === 0) break;
      startAt += values.length;
    }
  } else {
    const raw = await getJson(`${baseUrl}/rest/api/2/project`);
    for (const p of raw) projects.push({ key: p.key, name: p.name ?? '' });
  }
  return projects.sort((a, b) => a.key.localeCompare(b.key));
}

// Exported so callers with a narrower or wider need (e.g. duplicate-detection
// candidate search, which also wants `description`) can extend it instead of
// duplicating the list — the default stays identical for every caller that
// doesn't pass an override.
export const DEFAULT_SEARCH_FIELDS = 'summary,status,assignee,priority,issuetype,comment,updated,statuscategorychangedate,created,labels';

export async function searchTickets(jql, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), maxResults = 50, apiVersion = 2, timeoutMs = 10_000, expandChangelog = false, allowPrivateIp = false, fields = DEFAULT_SEARCH_FIELDS } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const headers = { ...buildAuthHeader(env), 'Content-Type': 'application/json' };

  const params = new URLSearchParams({ jql, fields, maxResults: String(maxResults) });
  if (expandChangelog) params.set('expand', 'changelog');
  const endpoint = apiVersion >= 3 ? `/rest/api/3/search/jql` : `/rest/api/2/search`;
  const url = `${baseUrl}${endpoint}?${params}`;
  const fetchOpts = { headers };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });

  if (!response.ok) {
    let detail = '';
    try { const body = await response.json(); detail = (body.errorMessages || []).join('; '); } catch {}
    const err = new Error(`Jira API error ${response.status} searching tickets`);
    err.status = response.status;
    err.detail = detail;
    throw err;
  }

  const raw = await response.json();
  return (raw.issues ?? []).map(normalizeTicket);
}

export async function fetchRemoteLinks(ticketKey, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}/remotelink`;

  const fetchOpts = { headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' } };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) return [];

  const raw = await response.json();
  return (raw ?? [])
    .filter(link => link.application?.type === 'com.atlassian.confluence')
    .map(link => ({ url: link.object.url, title: link.object.title ?? null }));
}

/**
 * Adds a comment to an issue. Cloud (v3) rejects a plain string body
 * outright and requires ADF; Server/DC (v2) accepts plain text directly —
 * same apiVersion branch point every other write/read here already uses.
 *
 * `extraAdfNodes` (Cloud only — a v2 string body has no ADF structure to
 * append to) lets a caller embed real inline media (e.g. an uploaded
 * attachment's mediaSingle node from adf-converter.mjs's buildMediaNode)
 * after the text content, in the same atomic comment write.
 */
export async function postComment(ticketKey, body, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false, extraAdfNodes = [] } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}/comment`;

  let payloadBody = apiVersion === 3 ? textToAdf(body) : body;
  if (apiVersion === 3 && extraAdfNodes.length) payloadBody = appendNodesToAdf(payloadBody, extraAdfNodes);
  const payload = { body: payloadBody };
  const fetchOpts = {
    method: 'POST',
    headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} commenting on ${ticketKey}`);
    err.status = response.status;
    throw err;
  }
  const raw = await response.json();
  return { id: raw.id, url: `${baseUrl}/browse/${ticketKey}?focusedCommentId=${raw.id}` };
}

/**
 * Discovers the transitions actually available for this specific issue
 * right now (workflow-dependent, varies per project/status) — never
 * hardcode transition names or ids, they aren't stable across projects.
 */
export async function getTransitions(ticketKey, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}/transitions`;

  const fetchOpts = { headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' } };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} fetching transitions for ${ticketKey}`);
    err.status = response.status;
    throw err;
  }
  const raw = await response.json();
  return (raw.transitions ?? []).map(t => ({ id: t.id, name: t.name, to: t.to?.name ?? null }));
}

/**
 * Executes a transition by id. Callers must resolve the id via
 * getTransitions() immediately before calling this — never pass a
 * remembered/stale id, since transitions are workflow- and
 * time-of-status-dependent (see ticket-command.mjs's re-validation).
 * A transition requiring a mandatory screen field the caller didn't
 * supply returns Jira's own 400 with the field list — surfaced as-is,
 * never silently swallowed or auto-filled.
 */
export async function postTransition(ticketKey, transitionId, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}/transitions`;

  const fetchOpts = {
    method: 'POST',
    headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' },
    body: JSON.stringify({ transition: { id: transitionId } }),
  };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    let details;
    try { details = await response.json(); } catch { /* body not JSON — fall through with no details */ }
    const err = new Error(`Jira API error ${response.status} transitioning ${ticketKey}`);
    err.status = response.status;
    err.details = details;
    throw err;
  }
}

/**
 * Lists this Jira instance's issue link types (id/name/inward/outward).
 * Link type names are per-instance customizable — never hardcode or cache
 * this list; callers must re-fetch fresh before every link, same principle
 * as getTransitions().
 */
export async function getIssueLinkTypes(opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issueLinkType`;

  const fetchOpts = { headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' } };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} fetching issue link types`);
    err.status = response.status;
    throw err;
  }
  const raw = await response.json();
  return (raw.issueLinkTypes ?? []).map(t => ({ id: t.id, name: t.name, inward: t.inward, outward: t.outward }));
}

/**
 * Creates a link between two issues so `sourceKey` performs the type's
 * outward verb onto `targetKey` (e.g. "sourceKey duplicates targetKey").
 *
 * The POST body's `outwardIssue`/`inwardIssue` keys are the REVERSE of what
 * you'd expect from the GET /issue response's self-referential convention
 * (where an issue's OWN `issuelinks` entry uses `outwardIssue` to mean "I am
 * the outward/performing side") — sending `outwardIssue: sourceKey` there
 * produces the OPPOSITE real relationship. Live-verified against two real
 * Jira Cloud instances, cross-checked from both linked issues' own GET
 * responses, reproduced twice independently (Blocks and Duplicate types,
 * both argument orders) — not a guess, not doc-derived. This is backlog
 * #31's actual root cause: every prior "direction inverted" report was
 * real, and no unit test caught it because mocked HTTP calls can only
 * assert the request shape, never Jira's real interpretation of it.
 */
export async function postIssueLink(sourceKey, targetKey, typeName, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issueLink`;

  const fetchOpts = {
    method: 'POST',
    headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: { name: typeName }, outwardIssue: { key: targetKey }, inwardIssue: { key: sourceKey } }),
  };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    let details;
    try { details = await response.json(); } catch { /* body not JSON — fall through with no details */ }
    const err = new Error(`Jira API error ${response.status} linking ${sourceKey} to ${targetKey}`);
    err.status = response.status;
    err.details = details;
    throw err;
  }
}

/**
 * Deletes one issue link by its own id (from an issue's `issuelinks` entry).
 * The id is all the request carries, so a caller must take it from a fresh
 * read of the pair it means to unlink; anything but digits is refused.
 */
export async function deleteIssueLink(linkId, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  if (!/^\d+$/.test(String(linkId))) throw new Error('Refusing to delete: the link id is not a number.');
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issueLink/${linkId}`;

  const fetchOpts = { method: 'DELETE', headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' } };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    let details;
    try { details = await response.json(); } catch { /* body not JSON — fall through with no details */ }
    const err = new Error(`Jira API error ${response.status} deleting issue link ${linkId}`);
    err.status = response.status;
    err.details = details;
    throw err;
  }
}

/**
 * Sets the issue's assignee. `assignee` is sent verbatim — the caller
 * (jira-adapter.mjs) resolves the right shape for the API version:
 * `{ accountId }` for Cloud (v3), `{ name }` for Server/DC (v2), since
 * Cloud has no username concept and Server/DC has no accountId.
 */
export async function assignIssue(ticketKey, assignee, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}/assignee`;

  const fetchOpts = {
    method: 'PUT',
    headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(assignee),
  };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    let details;
    try { details = await response.json(); } catch { /* body not JSON — fall through with no details */ }
    const err = new Error(`Jira API error ${response.status} assigning ${ticketKey}`);
    err.status = response.status;
    err.details = details;
    throw err;
  }
}

/**
 * Searches for users assignable to a ticket — resolves a caller-typed
 * name/email into a real accountId before assignIssue can use it.
 *
 * `query` is required by Jira's own API: `GET .../user/assignable/search`
 * 400s unless `query` or `accountId` is given (verified against Atlassian's
 * published spec — there is no "list everyone assignable" mode), so this
 * throws early on an empty query rather than sending a request guaranteed
 * to fail.
 *
 * Server/DC (v2) also gets the legacy `username` param alongside `query` —
 * live-verified against a real Server/DC instance (ROADMAP 65): that
 * instance silently ignores `query` and only filters on `username`, so
 * `query`-only returned every assignable user regardless of input.
 * Sending both is safe on Cloud too (Cloud simply never receives the extra
 * param, this branch is v2-only) and on any Server/DC version that does
 * honor `query` (an extra recognized param narrows further, never loosens).
 */
export async function fetchAssignableUsers(ticketKey, query, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false, maxResults = 20 } = opts;
  if (!query) {
    throw new Error('fetchAssignableUsers requires a non-empty query — Jira has no "list all assignable users" mode.');
  }
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const paramFields = { issueKey: ticketKey, query, maxResults: String(maxResults) };
  if (apiVersion === 2) paramFields.username = query;
  const params = new URLSearchParams(paramFields);
  const url = `${baseUrl}/rest/api/${apiVersion}/user/assignable/search?${params}`;

  const fetchOpts = { headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' } };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} searching assignable users for ${ticketKey}`);
    err.status = response.status;
    throw err;
  }
  const raw = await response.json();
  return raw.map(u => ({ accountId: u.accountId ?? null, name: u.name ?? null, displayName: u.displayName ?? null }));
}

/**
 * Updates a narrow, named field set on an issue. `fields` (summary,
 * description, priority) uses plain SET semantics — the same shape Jira's
 * own GET returns, same convention as assignIssue/postIssueLink. Labels use
 * a separate verb-based `update.labels` array (`{add}`/`{remove}`) — Jira's
 * REST API has no plain-replace shape for multi-value fields, only ADD/SET/
 * REMOVE operations, a genuinely different mechanic from fields. Both keys
 * can coexist in one request as long as a given field only appears in one
 * of them — never both — which callers naturally satisfy since labels only
 * ever go through `update`.
 */
export async function updateIssue(ticketKey, { summary, description, priority, addLabels, removeLabels, extraFields } = {}, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}`;

  // extraFields (custom fields such as Epic Name) go first so the named fields win a clash.
  const fields = { ...customFieldsOnly(extraFields) };
  if (summary !== undefined) fields.summary = summary;
  if (description !== undefined) fields.description = apiVersion === 3 ? textToAdf(description) : description;
  if (priority !== undefined) fields.priority = { name: priority };

  const labelOps = [
    ...(addLabels ?? []).map(label => ({ add: label })),
    ...(removeLabels ?? []).map(label => ({ remove: label })),
  ];

  const body = {};
  if (Object.keys(fields).length > 0) body.fields = fields;
  if (labelOps.length > 0) body.update = { labels: labelOps };

  const fetchOpts = {
    method: 'PUT',
    headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    let details;
    try { details = await response.json(); } catch { /* body not JSON — fall through with no details */ }
    const err = new Error(`Jira API error ${response.status} updating ${ticketKey}`);
    err.status = response.status;
    err.details = details;
    throw err;
  }
}

/**
 * Discovers the issue types actually configured for a project — used only
 * to enrich a ticket_create failure message with real, current options,
 * never as a client-side pre-validation step (issuetype validity is still
 * surfaced via the tracker's own 400, same design choice as createIssue
 * itself). A single, unpaginated call: real-world Jira projects rarely
 * exceed a handful to a few dozen issue types (well under the endpoint's
 * own default maxResults=50), and a truncated list here would only ever
 * under-inform an error message, never break the actual write path — full
 * pagination (as fetchProjects needs, since an org's total project count
 * has no such natural ceiling) would be disproportionate complexity for
 * an enrichment-only feature.
 *
 * v2 (Server/DC) and v3 (Cloud) return genuinely different response
 * envelopes for this same resource — confirmed directly against
 * Atlassian's own Cloud OpenAPI spec and a live-downloaded Server/DC WADL,
 * not assumed just because the URL pattern matches: v3 nests results under
 * `issueTypes`, v2 under `values` (same distinction fetchProjects already
 * makes for its own project-listing endpoint, for the same underlying
 * reason — the two API generations were never response-shape-compatible).
 */
export async function fetchIssueTypes(projectKey, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const headers = { ...buildAuthHeader(env), 'Content-Type': 'application/json' };

  const url = `${baseUrl}/rest/api/${apiVersion}/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`;
  const fetchOpts = { headers };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });

  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} fetching issue types for ${projectKey}`);
    err.status = response.status;
    throw err;
  }

  const raw = await response.json();
  const values = apiVersion >= 3 ? (raw.issueTypes ?? []) : (raw.values ?? []);
  return values.map(t => ({ id: t.id, name: t.name }));
}

/**
 * Discovers the priority scheme actually configured for a project — used
 * only to enrich an `update` failure message with real, current options,
 * never as a client-side pre-validation step (same design choice as
 * fetchIssueTypes' own doc comment). Confirmed live against a Cloud
 * instance (corenexus) and a Server/DC instance that a project's
 * priority list lives on this per-issuetype field-metadata sub-resource —
 * there is no separate global-priority-list call this codebase already
 * makes. Same v2/v3 envelope split as fetchIssueTypes' own top-level list
 * call: v3 nests the field array under `fields`, v2 under `values` (a
 * paginated-list envelope, maxResults/startAt/total/isLast). An earlier
 * version of this function assumed the two were identical here — an
 * artifact of an exploratory probe script that used a `??` fallback
 * across both keys, which happened to mask the real difference. Caught
 * live against a Server/DC instance (v2): a real Bug-type priority list came back
 * empty under `fields`, present under `values`.
 */
export async function fetchProjectPriorities(projectKey, issueTypeId, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const headers = { ...buildAuthHeader(env), 'Content-Type': 'application/json' };

  const url = `${baseUrl}/rest/api/${apiVersion}/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${encodeURIComponent(issueTypeId)}`;
  const fetchOpts = { headers };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });

  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} fetching priorities for ${projectKey}`);
    err.status = response.status;
    throw err;
  }

  const raw = await response.json();
  const fieldList = apiVersion >= 3 ? (raw.fields ?? []) : (raw.values ?? []);
  const priorityField = fieldList.find(f => f.fieldId === 'priority');
  return (priorityField?.allowedValues ?? []).map(p => ({ id: p.id, name: p.name }));
}

/**
 * Creates a new issue. `project`/`type` are passed straight through as
 * Jira's own {key}/{name} references — issue types are project-configurable,
 * so validity is never pre-checked here; an invalid one surfaces Jira's own
 * 400 with details, same design choice already made for updateIssue's
 * priority field. No separate discovery call, no client-side field list.
 */
// Custom fields only: a key that is not `customfield_N` can never reach the body, so no tracker-supplied
// field id can overwrite a core field such as summary or assignee.
const CUSTOM_FIELD_KEY = /^customfield_\d+$/;
const customFieldsOnly = (extra) => Object.fromEntries(Object.entries(extra ?? {}).filter(([key]) => CUSTOM_FIELD_KEY.test(key)));

export async function createIssue({ project, type, summary, description, extraFields } = {}, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue`;

  // extraFields (custom fields such as Epic Name) go first so they can never override the core fields.
  const fields = { ...customFieldsOnly(extraFields), project: { key: project }, issuetype: { name: type }, summary };
  if (description !== undefined) fields.description = apiVersion === 3 ? textToAdf(description) : description;

  const fetchOpts = {
    method: 'POST',
    headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) {
    let details;
    try { details = await response.json(); } catch { /* body not JSON — fall through with no details */ }
    const err = new Error(`Jira API error ${response.status} creating an issue in ${project}`);
    err.status = response.status;
    err.details = details;
    throw err;
  }
  const raw = await response.json();
  return { key: raw.key, id: raw.id, url: `${baseUrl}/browse/${raw.key}` };
}

export async function fetchTicket(ticketKey, opts = {}) {
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), depth = 1, apiVersion = 2, timeoutMs = 10_000, expandChangelog = false, fields = '', allowPrivateIp = false, _visited = new Set(), _currentDepth = 0 } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const headers = { ...buildAuthHeader(env), 'Content-Type': 'application/json' };

  // `fields` (e.g. 'issuelinks') asks Jira for only those fields; a ticket read that way
  // lacks the rest, and so do any linked tickets fetched at depth > 0.
  const query = new URLSearchParams();
  // `schema` says which custom field is the Sprint one; only the main ticket shows it.
  const expand = [expandChangelog && 'changelog', !fields && _currentDepth === 0 && 'schema'].filter(Boolean).join(',');
  if (expand) query.set('expand', expand);
  if (fields) query.set('fields', fields);
  const queryString = query.toString();
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}${queryString ? `?${queryString}` : ''}`;
  const fetchOpts = { headers };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });

  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} fetching ${ticketKey}`);
    err.status = response.status;
    throw err;
  }

  const raw = await response.json();
  const ticket = normalizeTicket(raw);
  _visited.add(ticketKey);

  if (_currentDepth < depth) {
    const MAX_TICKETS = 15;
    // Jira allows several link types between the same pair, so one key can
    // appear more than once; de-duplicate or it is fetched (and shown) twice.
    const linkedKeys = [...new Set(ticket.linkedIssues.map(l => l.key))]
      .filter(k => !_visited.has(k))
      .slice(0, Math.max(0, MAX_TICKETS - _visited.size));

    // Pre-mark all siblings before launching parallel fetches to prevent duplicate fetches
    // when the same key appears in multiple link lists at the same depth.
    linkedKeys.forEach(k => _visited.add(k));

    ticket.linkedTicketDetails = await Promise.all(
      // Linked tickets are context only — never scored, so skip changelog expansion for them.
      linkedKeys.map(k => fetchTicket(k, { ...opts, expandChangelog: false, _visited, _currentDepth: _currentDepth + 1 }))
    );
  }

  return ticket;
}
