/**
 * `ticketlens timesheet` / `ticket_timesheet` — one person's logged time over a
 * range of days, by day and ticket (backlog #75). Read-only, Jira only.
 *
 * Your own timesheet is Free. `--user` reads someone else's, which touches
 * another person, so it needs the Team tier, the same gate triage puts on
 * `--assignee`. Jira has no "all worklogs by person" call: one JQL search finds
 * the tickets that person logged on, then each ticket's worklogs are read and
 * only that person's entries inside the range are counted.
 */

import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { isLicensed, showUpgradePrompt } from './license.mjs';
import { resolveConnection } from './profile-resolver.mjs';
import { resolveAdapter } from './resolve-adapter.mjs';
import { escapeJql } from './jira-client.mjs';
import { singleLine } from './ticket-brief-fields.mjs';
import { resolveTicketAdapter } from './ticket-command.mjs';
import { plural } from './ticket-batch.mjs';
import { splitArgs, readLimited, readFailure, failureText, skippedLine } from './worklog-read.mjs';
import { MAX_AUTHOR_NAME_CHARS } from './jira-worklog-client.mjs';
import { formatDuration } from './worklog-duration.mjs';
import { parseRange, localDay, todayDay, weekStartDay, shiftDay, inclusiveDays } from './worklog-range.mjs';

export const MAX_TIMESHEET_DAYS = 31;
export const MAX_TIMESHEET_TICKETS = 50;
const NAME_SHOWN_CHARS = 60;
const TICKET_SHOWN_CHARS = 40;
const SUMMARY_SHOWN_CHARS = 80;
const SEARCH_ERROR_CHARS = 300;

const USAGE = 'Usage: ticketlens timesheet [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--user=NAME] [--profile=NAME]';
const KNOWN_FLAGS = ['from', 'to', 'user', 'profile'];

/** The days to cover: this week so far unless told otherwise. Returns a range or a one-line problem. */
function resolveDays({ from, to }, now) {
  const today = todayDay(now);
  const toDay = to ?? today;
  const fromDay = from ?? weekStartDay(now);
  if (from === undefined && fromDay > toDay) return { error: `--to is before the start of this week (${fromDay}); give --from too.` };
  const { range, error } = parseRange({ from: fromDay, to: toDay });
  if (error) return { error };
  const days = inclusiveDays(range.fromDay, range.toDay);
  if (days > MAX_TIMESHEET_DAYS) return { error: `A timesheet covers at most ${MAX_TIMESHEET_DAYS} days (got ${days}); narrow --from and --to.` };
  return { range };
}

/** JQL finds the tickets; the day bounds are widened because Jira reads `worklogDate` in its own time zone. */
function buildJql(authorClause, { fromDay, toDay }) {
  return `${authorClause} AND worklogDate >= "${shiftDay(fromDay, -1)}" AND worklogDate <= "${shiftDay(toDay, 1)}" ORDER BY updated DESC`;
}

/** Who "you" are: by account id on Cloud, by login name on Server/DC. Null when Jira gives neither. */
function ownMatcher(me) {
  if (!me?.accountId && !me?.name) return null;
  return (e) => (me.accountId ? e.authorAccountId === me.accountId : false) || (me.name ? e.authorLogin === me.name : false);
}

/** Another person: the whole name or the account id, ignoring case. A partial name never matches. */
function namedMatcher(user) {
  const wanted = singleLine(user, MAX_AUTHOR_NAME_CHARS).toLowerCase();
  return (e) => [e.authorName, e.authorAccountId, e.authorLogin].some((v) => typeof v === 'string' && v.toLowerCase() === wanted);
}

async function readTicket(issue, { adapter, rangeQuery, range, matches }) {
  try {
    const worklogs = await adapter.listWorklogs(issue.key, rangeQuery);
    const entries = worklogs.entries.filter((e) => {
      if (!matches(e)) return false;
      const day = localDay(e.started);
      return day >= range.fromDay && day <= range.toDay;
    });
    return { ticket: issue.key, status: 'ok', summary: issue.summary, entries, truncated: worklogs.truncated };
  } catch (err) {
    return { ticket: issue.key, ...readFailure(err) };
  }
}

/** Days oldest first; within a day each ticket once, with all of that person's time on it that day. */
function groupByDay(outcomes) {
  const days = new Map();
  for (const outcome of outcomes.filter((o) => o.status === 'ok')) {
    for (const e of outcome.entries) {
      const key = localDay(e.started);
      const day = days.get(key) ?? new Map();
      const ticket = day.get(outcome.ticket) ?? { ticket: outcome.ticket, summary: outcome.summary, seconds: 0 };
      ticket.seconds += e.timeSpentSeconds;
      day.set(outcome.ticket, ticket);
      days.set(key, day);
    }
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, tickets]) => {
    const list = [...tickets.values()].sort((a, b) => a.ticket.localeCompare(b.ticket, undefined, { numeric: true }));
    return { day, seconds: list.reduce((sum, t) => sum + t.seconds, 0), tickets: list };
  });
}

function writeSheet({ days, totalSeconds, outcomes, who, range, wasNamed, truncatedSearch, mergedAccounts }, stream) {
  stream.write(`  Timesheet — ${who} — ${range.fromDay} to ${range.toDay}\n`);
  if (days.length === 0) {
    stream.write(`  No worklogs found for ${who} in that range.${wasNamed ? ' Jira does not report an unknown name as an error; check the spelling.' : ''}\n`);
  }
  for (const { day, seconds, tickets } of days) {
    stream.write(`  ${day}  ${formatDuration(seconds)}\n`);
    for (const t of tickets) {
      const summary = singleLine(t.summary, SUMMARY_SHOWN_CHARS);
      stream.write(`      ${t.ticket}  ${formatDuration(t.seconds)}${summary ? `  ${summary}` : ''}\n`);
    }
  }
  if (days.length > 0) {
    const tickets = new Set(days.flatMap((d) => d.tickets.map((t) => t.ticket)));
    stream.write(`  Total ${formatDuration(totalSeconds)} across ${plural(days.length, 'day')}, ${plural(tickets.size, 'ticket')}\n`);
  }
  for (const o of outcomes) {
    const ticket = singleLine(o.ticket, TICKET_SHOWN_CHARS);
    if (o.status === 'skipped') stream.write(skippedLine(o));
    else if (o.status === 'failed') stream.write(`  ${ticket}  ${failureText(o)} (not counted)\n`);
    else if (o.truncated) stream.write(`  ${ticket}  has more entries than were read; its time may be undercounted.\n`);
  }
  if (truncatedSearch) stream.write(`  More than ${MAX_TIMESHEET_TICKETS} tickets match; only ${MAX_TIMESHEET_TICKETS} were read. Narrow --from and --to.\n`);
  if (mergedAccounts) stream.write(`  More than one account is named ${who}; their time is merged. Use the account id with --user.\n`);
  if (days.length > 0) stream.write('  Totals count the entries Jira shows you.\n');
}

/** A display name is not unique: true when entries matched by name come from more than one account. */
function hasMergedAccounts(outcomes) {
  const ids = new Set(outcomes.flatMap((o) => (o.entries ?? []).map((e) => e.authorAccountId).filter(Boolean)));
  return ids.size > 1;
}

/** Only a 400 means the query itself was bad; a timeout or 401 must not send the user rewriting a name. */
function searchFailureText(err) {
  const text = singleLine(err.detail || err.message, SEARCH_ERROR_CHARS);
  return err.status === 400 ? `Jira rejected the search (400): ${text}` : `Search failed${err.status ? ` (${err.status})` : ''}: ${text}`;
}

/** Who the sheet is for: the named person, or you. Returns the JQL clause and the entry matcher, or a one-line problem. */
async function resolveIdentity(user, adapter) {
  if (user !== undefined) {
    return { who: singleLine(user, NAME_SHOWN_CHARS), authorClause: `worklogAuthor = "${escapeJql(user.trim())}"`, matches: namedMatcher(user) };
  }
  let me;
  try { me = await adapter.fetchCurrentUser(); } catch (err) { return { error: `Could not look you up: ${failureText(readFailure(err))}` }; }
  const matches = ownMatcher(me);
  if (!matches) return { error: 'Jira could not tell who you are (no account id or name), so a timesheet cannot be built.' };
  return { who: singleLine(me.displayName ?? me.name, NAME_SHOWN_CHARS), authorClause: 'worklogAuthor = currentUser()', matches };
}

/**
 * Structured entry: the name and dates arrive as data, never re-parsed from an argv.
 * @param {{ from?: string, to?: string, user?: string, profile?: string }} query
 * @returns {Promise<{ ok: boolean, days?: object[], totalSeconds?: number, results?: object[] }>}
 */
export async function runTicketTimesheetQuery(query, {
  configDir = DEFAULT_CONFIG_DIR,
  stream = process.stderr,
  now = () => new Date(),
  isLicensedFn = isLicensed,
  upgradeFn = showUpgradePrompt,
  resolveConnectionFn = resolveConnection,
  resolveAdapterFn = resolveAdapter,
} = {}) {
  const refuse = (message) => { stream.write(`  ${message}\n`); return { ok: false }; };
  const wasNamed = query.user !== undefined;
  if (wasNamed && (typeof query.user !== 'string' || !query.user.trim())) return refuse(`--user needs a name. ${USAGE}`);
  if (wasNamed && !isLicensedFn('team', configDir)) {
    upgradeFn('team', '--user', { stream });
    return { ok: false };
  }
  const { range, error } = resolveDays(query, now());
  if (error) return refuse(error);

  const resolved = resolveTicketAdapter(null, query.profile ? [`--profile=${query.profile}`] : [], { configDir, resolveConnectionFn, resolveAdapterFn, stream });
  if (!resolved) return { ok: false };
  const { adapter } = resolved;
  if (adapter.type !== 'jira') return refuse('ticketlens timesheet supports Jira only.');

  const identity = await resolveIdentity(query.user, adapter);
  if (identity.error) return refuse(identity.error);
  const { who, authorClause, matches } = identity;

  let found;
  try {
    found = await adapter.searchTickets(buildJql(authorClause, range), { maxResults: MAX_TIMESHEET_TICKETS + 1, fields: 'summary' });
  } catch (err) {
    return refuse(searchFailureText(err));
  }
  const issues = found.slice(0, MAX_TIMESHEET_TICKETS);
  const rangeQuery = { startedAfter: range.startedAfter, startedBefore: range.startedBefore };
  const byKey = new Map(issues.map((i) => [i.key, i]));
  const outcomes = await readLimited([...byKey.keys()], (key) => readTicket(byKey.get(key), { adapter, rangeQuery, range, matches }));

  const days = groupByDay(outcomes);
  const totalSeconds = days.reduce((sum, d) => sum + d.seconds, 0);
  writeSheet({ days, totalSeconds, outcomes, who, range, wasNamed, truncatedSearch: found.length > MAX_TIMESHEET_TICKETS, mergedAccounts: wasNamed && hasMergedAccounts(outcomes) }, stream);
  return {
    ok: outcomes.every((o) => o.status === 'ok'),
    days,
    totalSeconds,
    results: outcomes,
  };
}

/** @param {string[]} cmdArgs - e.g. ['--from=2026-12-01', '--to=2026-12-07'] or ['--user=Bo Lee'] */
export async function runTicketTimesheet(cmdArgs, deps = {}) {
  const { positionals, flags, error } = splitArgs(cmdArgs, KNOWN_FLAGS, USAGE);
  const problem = error ?? (positionals.length ? `A timesheet is for a person, not a ticket. ${USAGE}` : null);
  if (problem) {
    (deps.stream ?? process.stderr).write(`  ${problem}\n`);
    return { ok: false };
  }
  return runTicketTimesheetQuery(flags, deps);
}
