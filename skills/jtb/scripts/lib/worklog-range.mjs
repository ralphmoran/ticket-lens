/**
 * Calendar-day ranges for reading worklogs (`worklogs --from/--to`, `timesheet`).
 *
 * A day is `YYYY-MM-DD` in the machine's local time zone: the same clock the
 * user means by "today" and "this week". Jira stores each entry's start as an
 * instant, so a range is turned into local start-of-day and end-of-day epoch
 * milliseconds, and an entry is placed on a day by its local date.
 */

import { singleLine } from './ticket-brief-fields.mjs';

const DAY_FORMAT = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** [year, month, day] when `text` is a real calendar day in the strict form, else null. ASCII digits only. */
function splitDay(text) {
  const match = typeof text === 'string' ? DAY_FORMAT.exec(text) : null;
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  const real = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return real ? [year, month, day] : null;
}

const startOfDay = ([y, m, d]) => new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
const endOfDay = ([y, m, d]) => new Date(y, m - 1, d, 23, 59, 59, 999).getTime();

const badDay = (flag, value) => `--${flag} must be a day as YYYY-MM-DD (got "${singleLine(value, 30)}").`;

/**
 * @param {{ from?: string, to?: string }} flags
 * @returns {{ error: string } | { range: { fromDay?: string, toDay?: string, startedAfter?: number, startedBefore?: number } }}
 */
export function parseRange({ from, to } = {}) {
  const range = {};
  if (from !== undefined) {
    const parts = splitDay(from);
    if (!parts) return { error: badDay('from', from) };
    range.fromDay = from;
    range.startedAfter = startOfDay(parts);
  }
  if (to !== undefined) {
    const parts = splitDay(to);
    if (!parts) return { error: badDay('to', to) };
    range.toDay = to;
    range.startedBefore = endOfDay(parts);
  }
  if (range.fromDay && range.toDay && range.fromDay > range.toDay) {
    return { error: `--from (${range.fromDay}) is after --to (${range.toDay}); put the earlier day first.` };
  }
  return { range };
}

/** The local calendar day of an instant, or 'unknown' when it is not one. */
export function localDay(started) {
  const date = new Date(typeof started === 'string' ? started : NaN);
  return Number.isNaN(date.getTime()) ? 'unknown' : dayOf(date);
}

export const todayDay = (now = new Date()) => dayOf(now);

/** The Monday of the week containing `now`; a Sunday belongs to the week before it. */
export function weekStartDay(now = new Date()) {
  const sinceMonday = (now.getDay() + 6) % 7;
  return dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday));
}

/** A valid day moved by `days` (negative for earlier); calendar arithmetic, so DST never skips or repeats a day. */
export function shiftDay(day, days) {
  const [y, m, d] = splitDay(day);
  return dayOf(new Date(y, m - 1, d + days));
}

/** How many calendar days `fromDay` to `toDay` cover, both ends counted. */
export function inclusiveDays(fromDay, toDay) {
  const [fy, fm, fd] = splitDay(fromDay);
  const [ty, tm, td] = splitDay(toDay);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / MS_PER_DAY) + 1;
}
