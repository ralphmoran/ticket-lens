/**
 * What `ticketlens worklogs` and `ticketlens timesheet` share: argument
 * splitting, reading many tickets four at a time with a halt on a rate limit
 * or 401, and the words for a failed or skipped read (backlog #75).
 */

import { singleLine, errorText } from './ticket-brief-fields.mjs';
import { classifyWriteFailure } from './ticket-command.mjs';
import { mapLimit, haltReason } from './ticket-batch.mjs';

const READ_CONCURRENCY = 4;
const TICKET_SHOWN_CHARS = 40;

/**
 * Splits argv into plain arguments and `--name=value` flags. Any other dash
 * argument is an error, never a ticket key or a flag value, and a flag outside
 * `known` is refused.
 * @returns {{ positionals: string[], flags: Record<string, string> } | { error: string }}
 */
export function splitArgs(cmdArgs, known, usage) {
  const positionals = [];
  const flags = {};
  for (const arg of cmdArgs) {
    if (!arg.startsWith('-')) { positionals.push(arg); continue; }
    const match = /^--([a-z]+)=([\s\S]*)$/.exec(arg);
    if (!match) return { error: `Unknown option: ${singleLine(arg, 40)}. ${usage}` };
    if (!known.includes(match[1])) return { error: `Unknown option: --${match[1]}. ${usage}` };
    flags[match[1]] = match[2];
  }
  return { positionals, flags };
}

/** What a failed read leaves in its outcome: enough to word it, and to decide whether the batch must stop. */
export function readFailure(err) {
  const { kind } = classifyWriteFailure(err);
  return {
    status: 'failed',
    kind: err?.status === 429 ? 'rate-limited' : kind,
    httpStatus: err?.status,
    retryAfterSeconds: err?.rateLimit?.retryAfterSeconds ?? null,
    error: errorText(err),
  };
}

/** One clean sentence for a failed read. */
export function failureText(outcome) {
  if (outcome.kind === 'rate-limited') {
    return `Rate limited by the tracker${outcome.retryAfterSeconds ? ` — retry after ~${outcome.retryAfterSeconds}s` : ' — try again later'}.`;
  }
  if (outcome.httpStatus === 401) return 'Jira rejected the credentials (401).';
  if (outcome.httpStatus === 403) return 'No permission to view this ticket or its worklogs (403).';
  if (outcome.httpStatus === 404) return 'Not found, or not visible to you (404).';
  return `Could not read it: ${outcome.error}`;
}

/**
 * Reads `items` four at a time. A rate limit or a 401 fails every later read the
 * same way, so once one happens no further read starts; those items come back
 * `skipped`, in input order like every other outcome.
 * @param {string[]} items
 * @param {(item: string) => Promise<{ status: string, kind?: string, httpStatus?: number }>} readOne
 */
export async function readLimited(items, readOne) {
  let haltedBy = null;
  return mapLimit(items, READ_CONCURRENCY, async (item) => {
    if (haltedBy) return { ticket: item, status: 'skipped', reason: haltedBy };
    const outcome = await readOne(item);
    haltedBy ??= haltReason(outcome);
    return outcome;
  });
}

/** The ticket text comes from Jira in the timesheet, so it is cleaned here, once. */
export const skippedLine = (outcome) => `  ${singleLine(outcome.ticket, TICKET_SHOWN_CHARS)} not attempted — the batch stopped after ${outcome.reason}.\n`;
