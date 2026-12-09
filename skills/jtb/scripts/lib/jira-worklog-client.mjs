/**
 * Jira worklogs, write (postWorklog) and read (getWorklogs) — split from
 * jira-client.mjs (which sits at the file-size cap) the same way
 * jira-attachment-client.mjs is: it reuses the client's own URL validation,
 * auth header, and guardedFetch (SSRF/redirect guard), never its own copies.
 */

import { textToAdf, adfToText } from './adf-converter.mjs';
import { sanitizeUntrustedText } from './ansi.mjs';
import { singleLine } from './ticket-brief-fields.mjs';
import { TICKET_KEY_PATTERN } from './cli.mjs';
import { buildAuthHeader, guardedFetch, validateBaseUrl, defaultLookupFor } from './jira-client.mjs';

/**
 * Jira's own 400 text (errorMessages + per-field errors), so "Time tracking is
 * disabled" or "You do not have permission to add worklog" reaches the caller
 * instead of a bare status. Defensive about shape — the body is external data,
 * so terminal control characters (an OSC 52 clipboard write, cursor movement)
 * are stripped before the text can reach a caller's terminal.
 */
export function summarizeJiraErrors(details) {
  const messages = Array.isArray(details?.errorMessages) ? details.errorMessages : [];
  const fields = details?.errors && typeof details.errors === 'object' ? Object.entries(details.errors).map(([field, msg]) => `${field}: ${msg}`) : [];
  return sanitizeUntrustedText([...messages, ...fields].map(String).join('; ')).slice(0, 300);
}

/** Retry-After is delta-seconds or an HTTP date; only the former is usable as a wait, anything else is null. */
export function parseRetryAfterSeconds(value) {
  const seconds = Number(value);
  return Number.isInteger(seconds) && seconds > 0 ? seconds : null;
}

/**
 * The error every call here raises for a non-2xx answer: Jira's own text (cleaned),
 * the status, the parsed body, and `rateLimit` on a 429 so a caller can tell a
 * rate limit from a terminal 4xx.
 */
async function jiraFailure(response, what) {
  let details;
  try { details = await response.json(); } catch { /* body not JSON — fall through with no details */ }
  const summary = summarizeJiraErrors(details);
  const err = new Error(`Jira API error ${response.status} ${what}${summary ? `: ${summary}` : ''}`);
  err.status = response.status;
  err.details = details;
  if (response.status === 429) err.rateLimit = { retryAfterSeconds: parseRetryAfterSeconds(response.headers?.get?.('retry-after')) };
  return err;
}

/**
 * Adds a worklog to an issue, always as the authenticated user — Jira offers
 * no way to log on someone else's behalf. `timeSpentSeconds` (not Jira's
 * `timeSpent` string, whose `d`/`w` units are instance-configured) and
 * `started` (required by Jira on create, `+0000` offset form only) are
 * mandatory; both are checked before any network call. `comment` follows the
 * same v3-ADF / v2-plain-string split as postComment. Jira's own estimate and
 * watcher-notification defaults apply — deliberately not overridden here.
 */
export async function postWorklog(ticketKey, { timeSpentSeconds, started, comment } = {}, opts = {}) {
  if (typeof ticketKey !== 'string' || !TICKET_KEY_PATTERN.test(ticketKey)) {
    throw new TypeError('postWorklog: invalid ticket key — expected PROJ-123');
  }
  if (!Number.isInteger(timeSpentSeconds) || timeSpentSeconds <= 0) {
    throw new TypeError('postWorklog: timeSpentSeconds must be a positive integer');
  }
  if (typeof started !== 'string' || !started) {
    throw new TypeError('postWorklog: started is required — Jira rejects a worklog without it');
  }
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');
  const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}/worklog`;

  const payload = { timeSpentSeconds, started };
  if (comment !== undefined) payload.comment = apiVersion === 3 ? textToAdf(comment) : comment;
  const fetchOpts = {
    method: 'POST',
    headers: { ...buildAuthHeader(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
  if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

  const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
  if (!response.ok) throw await jiraFailure(response, `logging work on ${ticketKey}`);
  const raw = await response.json();
  const id = numericId(raw.id);
  return {
    id,
    timeSpent: typeof raw.timeSpent === 'string' ? sanitizeUntrustedText(raw.timeSpent) : undefined,
    url: `${baseUrl}/browse/${encodeURIComponent(ticketKey)}${id ? `?focusedWorklogId=${id}` : ''}`,
  };
}

/** Most entries read for one ticket; a ticket with more is reported as cut, never silently shortened. */
export const MAX_WORKLOGS_READ = 500;
const WORKLOG_PAGE_SIZE = 100;
const MAX_COMMENT_READ_CHARS = 2000;
export const MAX_AUTHOR_NAME_CHARS = 80;

/** Jira-supplied, then printed and audit-logged by callers: only a plain numeric id is trusted. */
const numericId = (value) => (/^\d+$/.test(String(value)) ? String(value) : undefined);

/** When an entry started, in epoch milliseconds; NaN when Jira sent no usable timestamp. */
const startedMs = (raw) => (typeof raw?.started === 'string' ? Date.parse(raw.started) : NaN);

/**
 * One Jira worklog as plain data. Everything Jira supplies is external: the
 * author name is put on one line here, a numeric id is the only id trusted,
 * and the comment (ADF on Cloud, a string on Server/DC) is returned as text for
 * the caller to clean for where it prints it.
 */
function normalizeWorklog(raw) {
  const author = raw?.author && typeof raw.author === 'object' ? raw.author : {};
  const id = numericId(raw?.id);
  const seconds = raw?.timeSpentSeconds;
  return {
    ...(id && { id }),
    authorName: singleLine(author.displayName ?? author.name ?? author.accountId, MAX_AUTHOR_NAME_CHARS) || 'unknown',
    ...(typeof author.accountId === 'string' && { authorAccountId: author.accountId }),
    ...(typeof author.name === 'string' && { authorLogin: author.name }),
    started: Number.isNaN(startedMs(raw)) ? null : raw.started,
    timeSpentSeconds: Number.isFinite(seconds) && seconds >= 0 ? seconds : 0,
    comment: adfToText(raw?.comment).slice(0, MAX_COMMENT_READ_CHARS),
    restricted: Boolean(raw?.visibility),
  };
}

/** With no range every entry stays; with one, an entry with no usable start time is out. */
const startedWithin = (raw, after, before) => {
  if (after === undefined && before === undefined) return true;
  const at = startedMs(raw);
  return !Number.isNaN(at) && (after === undefined || at >= after) && (before === undefined || at <= before);
};

/**
 * Reads the worklogs of one issue, newest data Jira has, as the authenticated
 * user sees them (an entry restricted to a group they are not in is not sent).
 * Cloud filters by `startedAfter`/`startedBefore` (epoch milliseconds) itself;
 * Server/DC takes no parameters and returns every entry, so the range is also
 * applied here, which makes both behave the same. Reads at most MAX_WORKLOGS_READ
 * entries and says so when Jira has more.
 * @returns {Promise<{ entries: object[], total: number, truncated: boolean }>}
 */
export async function getWorklogs(ticketKey, { startedAfter, startedBefore } = {}, opts = {}) {
  if (typeof ticketKey !== 'string' || !TICKET_KEY_PATTERN.test(ticketKey)) {
    throw new TypeError('getWorklogs: invalid ticket key — expected PROJ-123');
  }
  for (const bound of [startedAfter, startedBefore]) {
    if (bound !== undefined && !Number.isFinite(bound)) throw new TypeError('getWorklogs: startedAfter and startedBefore are epoch milliseconds');
  }
  const { env = process.env, fetcher = globalThis.fetch, lookup = defaultLookupFor(fetcher), apiVersion = 2, timeoutMs = 10_000, allowPrivateIp = false } = opts;
  validateBaseUrl(env.JIRA_BASE_URL, allowPrivateIp);
  const baseUrl = env.JIRA_BASE_URL.replace(/\/$/, '');

  const raw = [];
  let total = 0;
  for (let startAt = 0; ;) {
    const query = new URLSearchParams({ startAt: String(startAt), maxResults: String(WORKLOG_PAGE_SIZE) });
    if (apiVersion >= 3 && startedAfter !== undefined) query.set('startedAfter', String(startedAfter));
    if (apiVersion >= 3 && startedBefore !== undefined) query.set('startedBefore', String(startedBefore));
    const url = `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(ticketKey)}/worklog?${query}`;
    const fetchOpts = { method: 'GET', headers: { ...buildAuthHeader(env), Accept: 'application/json' } };
    if (timeoutMs) fetchOpts.signal = AbortSignal.timeout(timeoutMs);

    const response = await guardedFetch(url, fetchOpts, { fetcher, lookup, allowPrivateIp });
    if (!response.ok) throw await jiraFailure(response, `reading worklogs on ${ticketKey}`);
    const body = await response.json();
    const items = Array.isArray(body?.worklogs) ? body.worklogs : [];
    raw.push(...items);
    startAt += items.length;
    total = Number.isInteger(body?.total) ? body.total : startAt;
    if (items.length === 0 || startAt >= total || raw.length >= MAX_WORKLOGS_READ) break;
  }

  const kept = raw.slice(0, MAX_WORKLOGS_READ);
  return {
    entries: kept.filter((entry) => startedWithin(entry, startedAfter, startedBefore)).map(normalizeWorklog),
    total,
    truncated: kept.length >= MAX_WORKLOGS_READ && total > kept.length,
  };
}
