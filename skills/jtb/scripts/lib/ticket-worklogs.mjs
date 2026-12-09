/**
 * `ticketlens worklogs` / `ticket_worklogs` — read the time logged on Jira
 * tickets (backlog #75): every entry (who, when, how long, comment), the
 * totals, and Jira's own spent / estimate / remaining words.
 *
 * Read-only, Free tier, Jira only (GitHub and Linear have no worklog API, so a
 * ticket on them is refused, never guessed). Totals come from the entries Jira
 * shows this user; when Jira reports more time than those add up to, the output
 * says so rather than presenting a smaller number as the truth.
 */

import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { resolveConnection } from './profile-resolver.mjs';
import { resolveAdapter } from './resolve-adapter.mjs';
import { TICKET_KEY_PATTERN, normalizeTicketKey } from './cli.mjs';
import { createStyler } from './ansi.mjs';
import { singleLine } from './ticket-brief-fields.mjs';
import { resolveTicketAdapter } from './ticket-command.mjs';
import { splitArgs, readFailure, failureText, readLimited, skippedLine } from './worklog-read.mjs';
import { MAX_WORKLOGS_READ } from './jira-worklog-client.mjs';
import { formatDuration } from './worklog-duration.mjs';
import { parseRange, localDay } from './worklog-range.mjs';
import { timeTrackingText, TIME_TRACKING_FIELDS } from './time-tracking.mjs';

export const MAX_WORKLOGS_TICKETS = 20;
export const MAX_ENTRIES_SHOWN = 100;
const SUMMARY_SHOWN_CHARS = 100;
const AUTHOR_SHOWN_CHARS = 40;
const COMMENT_SHOWN_CHARS = 120;
/** What the header needs from the issue itself; asking for only these keeps the read small. */
const TIME_FIELDS = ['summary', ...TIME_TRACKING_FIELDS].join(',');

const USAGE = 'Usage: ticketlens worklogs KEY [KEY ...] [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--profile=NAME]';
const KNOWN_FLAGS = ['from', 'to', 'profile'];

function parseArgv(cmdArgs) {
  const { positionals, flags, error } = splitArgs(cmdArgs, KNOWN_FLAGS, USAGE);
  return error ? { error } : { query: { tickets: positionals, ...flags } };
}

function parseTickets(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { error: USAGE };
  const keys = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') return { error: '"tickets" must be strings like PROJ-123.' };
    const key = normalizeTicketKey(item.trim());
    if (!TICKET_KEY_PATTERN.test(key)) return { error: `"${singleLine(item, 40)}" is not a valid ticket key.` };
    keys.add(key);
    if (keys.size > MAX_WORKLOGS_TICKETS) return { error: `Give at most ${MAX_WORKLOGS_TICKETS} tickets per call.` };
  }
  return { keys: [...keys] };
}

async function readOneTicket(key, { adapterDeps, profileArgs, rangeQuery }) {
  const resolved = resolveTicketAdapter(key, profileArgs, adapterDeps);
  if (!resolved) return { ticket: key, status: 'failed', reported: true };
  const { adapter } = resolved;
  if (typeof adapter.listWorklogs !== 'function') return { ticket: key, status: 'refused', tracker: adapter.type };
  try {
    const [ticket, worklogs] = await Promise.all([
      adapter.fetchTicket(key, { fields: TIME_FIELDS, depth: 0 }),
      adapter.listWorklogs(key, rangeQuery),
    ]);
    return {
      ticket: key,
      status: 'ok',
      summary: ticket.summary,
      timeTracking: ticket.timeTracking ?? null,
      entries: worklogs.entries,
      total: worklogs.total,
      truncated: worklogs.truncated,
    };
  } catch (err) {
    return { ticket: key, ...readFailure(err) };
  }
}

const entriesWord = (n) => (n === 1 ? 'entry' : 'entries');

/** Seconds per author, biggest first. */
function secondsByAuthor(entries) {
  const totals = new Map();
  for (const e of entries) {
    const name = singleLine(e.authorName, AUTHOR_SHOWN_CHARS);
    totals.set(name, (totals.get(name) ?? 0) + e.timeSpentSeconds);
  }
  return [...totals].sort((a, b) => b[1] - a[1]);
}

const byStart = (a, b) => (a.started === null) - (b.started === null) || Date.parse(a.started) - Date.parse(b.started);

function entryLine(e) {
  const comment = singleLine(e.comment, COMMENT_SHOWN_CHARS);
  return `    ${localDay(e.started)}  ${singleLine(e.authorName, AUTHOR_SHOWN_CHARS)}  ${formatDuration(e.timeSpentSeconds)}${comment ? `  ${comment}` : ''}${e.restricted ? '  [restricted]' : ''}\n`;
}

/** The notes about what is shown that Jira's own figures say is incomplete. Also runs when no entry is visible. */
function writeNotes(outcome, hasRange, sum, stream) {
  if (outcome.truncated) {
    stream.write(`    Jira has ${outcome.total} entries; only the first ${MAX_WORKLOGS_READ} were read, so what is shown is partial.\n`);
    return;
  }
  const reported = outcome.timeTracking?.spentSeconds;
  if (!hasRange && reported > sum) {
    stream.write(`    Jira reports ${singleLine(outcome.timeTracking.spent, 40)} logged; the entries you can see add up to ${formatDuration(sum)} (some may be restricted).\n`);
  }
}

/** The totals line. */
function writeTotals(outcome, hasRange, sum, stream) {
  const authors = secondsByAuthor(outcome.entries);
  const split = authors.length > 1 ? ` — ${authors.map(([name, seconds]) => `${name} ${formatDuration(seconds)}`).join(', ')}` : '';
  const n = outcome.entries.length;
  stream.write(`    ${n} ${entriesWord(n)}${hasRange ? ' in range' : ''}, ${formatDuration(sum)}${split}\n`);
}

function writeTicket(outcome, { s, stream, hasRange }) {
  const summary = singleLine(outcome.summary, SUMMARY_SHOWN_CHARS);
  stream.write(`  ${s.brand(s.bold(outcome.ticket))}${summary ? `  ${summary}` : ''}\n`);
  stream.write(`    Time: ${timeTrackingText(outcome.timeTracking) || 'no estimate or time logged'}\n`);
  const sum = outcome.entries.reduce((acc, e) => acc + e.timeSpentSeconds, 0);
  if (outcome.entries.length === 0) {
    stream.write(`    No worklogs${hasRange ? ' in that range' : ''}.\n`);
  } else {
    const sorted = [...outcome.entries].sort(byStart);
    if (sorted.length > MAX_ENTRIES_SHOWN) stream.write(`    Showing the latest ${MAX_ENTRIES_SHOWN} of ${sorted.length} entries.\n`);
    for (const e of sorted.slice(-MAX_ENTRIES_SHOWN)) stream.write(entryLine(e));
    writeTotals(outcome, hasRange, sum, stream);
  }
  writeNotes(outcome, hasRange, sum, stream);
}

function writeOutcome(outcome, ctx) {
  switch (outcome.status) {
    case 'ok': return writeTicket(outcome, ctx);
    case 'skipped': return ctx.stream.write(skippedLine(outcome));
    case 'refused': return ctx.stream.write(`  ${outcome.ticket}  skipped — ${singleLine(outcome.tracker, 20)} has no worklog API; worklogs reads Jira only.\n`);
    default: return outcome.reported ? undefined : ctx.stream.write(`  ${outcome.ticket}  ${failureText(outcome)}\n`);
  }
}

/**
 * Structured entry: tickets and dates arrive as data, never re-parsed from an argv.
 * @param {{ tickets?: string[], from?: string, to?: string, profile?: string }} query
 * @returns {Promise<{ ok: boolean, results: object[] }>}
 */
export async function runTicketWorklogsQuery(query, {
  configDir = DEFAULT_CONFIG_DIR,
  stream = process.stderr,
  resolveConnectionFn = resolveConnection,
  resolveAdapterFn = resolveAdapter,
} = {}) {
  const refuse = (message) => { stream.write(`  ${message}\n`); return { ok: false, results: [] }; };
  const { keys, error } = parseTickets(query.tickets);
  if (error) return refuse(error);
  const { range, error: rangeError } = parseRange({ from: query.from, to: query.to });
  if (rangeError) return refuse(rangeError);

  const rangeQuery = {
    ...(range.startedAfter !== undefined && { startedAfter: range.startedAfter }),
    ...(range.startedBefore !== undefined && { startedBefore: range.startedBefore }),
  };
  const context = {
    adapterDeps: { configDir, resolveConnectionFn, resolveAdapterFn, stream },
    profileArgs: query.profile ? [`--profile=${query.profile}`] : [],
    rangeQuery,
  };
  const results = await readLimited(keys, (key) => readOneTicket(key, context));

  const ctx = { s: createStyler({ isTTY: stream.isTTY }), stream, hasRange: Object.keys(rangeQuery).length > 0 };
  for (const outcome of results) writeOutcome(outcome, ctx);
  return { ok: results.every((r) => r.status === 'ok'), results };
}

/** @param {string[]} cmdArgs - e.g. ['PROJ-1', 'PROJ-2', '--from=2026-12-01'] */
export async function runTicketWorklogs(cmdArgs, deps = {}) {
  const { query, error } = parseArgv(cmdArgs);
  if (error) {
    (deps.stream ?? process.stderr).write(`  ${error}\n`);
    return { ok: false, results: [] };
  }
  return runTicketWorklogsQuery(query, deps);
}
