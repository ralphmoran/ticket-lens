/**
 * Jira time tracking (spent, original estimate, remaining) as a small clean
 * object, and the one phrase every surface prints for it (the `**Time:**` item
 * in briefs, the `worklogs` header).
 *
 * Jira words its own estimates ("3d", "1w 2d") using the instance's working day,
 * which is not 24h: the strings are kept as Jira wrote them, never recomputed
 * from seconds. Seconds are kept only as numbers, to tell "none logged" from
 * "something logged". Every Jira string is external text and is put on one
 * clean line here and again when printed, since a brief cached by an older
 * build never passed through this parser.
 */

import { singleLine } from './ticket-brief-fields.mjs';
import { formatDuration } from './worklog-duration.mjs';

const MAX_TIME_TEXT_LENGTH = 40;

// [result key, Jira timetracking string, its seconds, plain top-level seconds field]
const VALUES = [
  ['spent', 'timeSpent', 'timeSpentSeconds', 'timespent'],
  ['estimate', 'originalEstimate', 'originalEstimateSeconds', 'timeoriginalestimate'],
  ['remaining', 'remainingEstimate', 'remainingEstimateSeconds', 'timeestimate'],
];

/** The issue fields a caller must ask Jira for to get what `parseTimeTracking` reads. */
export const TIME_TRACKING_FIELDS = ['timetracking', ...VALUES.map(([, , , plain]) => plain)];

const cleanText = (value) => (typeof value === 'string' ? singleLine(value, MAX_TIME_TEXT_LENGTH) || undefined : undefined);
const cleanSeconds = (value) => (Number.isFinite(value) && value >= 0 ? value : undefined);

/**
 * @param {object | undefined} fields - a raw Jira issue's `fields`
 * @returns {{ spent?: string, estimate?: string, remaining?: string, spentSeconds?: number, estimateSeconds?: number, remainingSeconds?: number } | null}
 *   null when Jira sent no time data, or only zeros
 */
export function parseTimeTracking(fields) {
  const tracking = fields?.timetracking && typeof fields.timetracking === 'object' ? fields.timetracking : {};
  const result = {};
  let hasData = false;
  for (const [name, textKey, secondsKey, plainKey] of VALUES) {
    const seconds = cleanSeconds(tracking[secondsKey]) ?? cleanSeconds(fields?.[plainKey]);
    const text = cleanText(tracking[textKey]) ?? (seconds === undefined ? undefined : formatDuration(seconds));
    if (text !== undefined) result[name] = text;
    if (seconds !== undefined) result[`${name}Seconds`] = seconds;
    if (seconds > 0 || (seconds === undefined && text !== undefined)) hasData = true;
  }
  return hasData ? result : null;
}

const phrase = (text, seconds, word) => (text && seconds !== 0 ? `${singleLine(text, MAX_TIME_TEXT_LENGTH)} ${word}` : null);

/**
 * "2h logged, 1d estimate, 3d remaining": spent, estimate, remaining, each only
 * when there is something to say. Empty when there is nothing, so a caller can
 * skip the item.
 * @param {object | null | undefined} timeTracking - as returned by parseTimeTracking
 * @returns {string}
 */
export function timeTrackingText(timeTracking) {
  if (!timeTracking || typeof timeTracking !== 'object') return '';
  return [
    phrase(timeTracking.spent, timeTracking.spentSeconds, 'logged'),
    phrase(timeTracking.estimate, timeTracking.estimateSeconds, 'estimate'),
    phrase(timeTracking.remaining, timeTracking.remainingSeconds, 'remaining'),
  ].filter(Boolean).join(', ');
}
