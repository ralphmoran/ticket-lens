/**
 * Field renderers shared by every surface that prints a ticket: the plain
 * brief (what MCP `fetch` returns), the styled brief, the `pr` description and
 * the `ticket_link` read-back. One place, so all of them word a link or a
 * label list the same way.
 *
 * Everything here is external text (Jira labels, admin-named link phrases) and
 * ends up inside markdown that budget-pruner splits on lines starting "## ",
 * and inside terminals. Each value is therefore forced onto one line, stripped
 * of control characters and length-capped before it is returned: with no line
 * break left, it can neither start a heading nor be completed into one by a
 * neighbouring fragment.
 */

import { escapeLeadingHeading } from './config.mjs';
import { sanitizeUntrustedText } from './ansi.mjs';

// Display caps: how much of a ticket's labels a brief shows. A presentation choice.
// They equal the push caps in ticket-payload.mjs today, but the two may differ.
export const MAX_LABELS = 50;
export const MAX_LABEL_LENGTH = 100;
export const MAX_PHRASE_LENGTH = 100;

const ELLIPSIS = '…';

// C0 and C1 controls and DEL, except tab and newline: a body keeps its layout
// but can no longer carry terminal escape sequences (ESC, OSC, BEL) or a bare CR.
const BLOCK_CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

// Characters that draw nothing: direction overrides and isolates, zero-width
// marks, the byte order mark, tag characters, fillers, variation selectors.
// One in front of a marker hides it from the line-start escapes below while a
// reader still sees the marker. Removed first, so every later rule sees the
// text as displayed. Exception: a joiner or non-joiner (U+200D, U+200C) between
// two letters or marks stays, since it shapes Persian and Indic words; it can
// never precede a marker at a line start. A neighbour that is itself removed
// (a variation selector is a mark) does not count, so cleaning twice equals
// cleaning once. Cost: joined emoji split (family, tag flags, VS16 heart).
const SHAPING_NEIGHBOUR = String.raw`[[\p{L}\p{M}]--\p{Default_Ignorable_Code_Point}]`;
const INVISIBLE_CHARS = new RegExp(
  String.raw`(?!(?<=${SHAPING_NEIGHBOUR})[\u200C\u200D]${SHAPING_NEIGHBOUR})\p{Default_Ignorable_Code_Point}`,
  'gv',
);

const WHITESPACE_RUN = /\s+/g;

// Line starts that other code reads as structure, so a body must never begin a line with one:
//   `---`, `**Type:**`, `**Relation:**`  budget-pruner splits blocks on the first and keeps the others
//   `---`, `===`, `[n]`                  handoff-assembler marks sections, attachments and comments
const STRUCTURE_LINE_START = /^(?:-{3,}|={3,}|\[\d+\]|\*\*(?:Type|Relation):\*\*)/gm;

/**
 * Untrusted text as one clean line: invisible characters (INVISIBLE_CHARS) are
 * removed, every whitespace run (newlines, \r, U+2028/2029, tabs, NBSP) becomes
 * one space, then control characters are removed, then the spaces they leave
 * behind are collapsed, then it is trimmed
 * and capped at `maxLength` characters. Cleaning a clean line changes nothing,
 * so a value cleaned at the boundary can be cleaned again by a renderer.
 * @param {unknown} value
 * @param {number} [maxLength]
 * @returns {string}
 */
export function singleLine(value, maxLength = Infinity) {
  const flat = String(value ?? '').replace(INVISIBLE_CHARS, '').replace(WHITESPACE_RUN, ' ');
  const text = sanitizeUntrustedText(flat).replace(WHITESPACE_RUN, ' ').trim();
  // UTF-16 length is never below the character count, so a short string needs no code-point split.
  if (text.length <= maxLength) return text;
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  // The cut can part a joiner from the letter after it; it goes, as it would on a second pass.
  return `${chars.slice(0, maxLength - 1).join('')}${ELLIPSIS}`.replace(INVISIBLE_CHARS, '');
}

const MAX_ERROR_TEXT_LENGTH = 200;

/**
 * An error as one clean line for the terminal. Trackers and servers choose the
 * words in their errors, so every message printed goes through this one rule:
 * one line, no control characters, at most `max` characters.
 * @param {unknown} err - an Error, a thrown string, or anything else thrown
 * @param {number} [max]
 * @returns {string}
 */
export function errorText(err, max = MAX_ERROR_TEXT_LENGTH) {
  return singleLine(err?.message ?? err, max) || 'unknown error';
}

/**
 * Untrusted multi-line text (a description, a comment, a Confluence page) for a
 * brief body. Its line breaks must survive, so it cannot be flattened like
 * singleLine: invisible characters and control characters (except tab and
 * newline) are dropped, and every line that would start a heading or a
 * structure token (see STRUCTURE_LINE_START)
 * is escaped with a backslash, so the text can neither drive a terminal, open a
 * section, nor forge a block boundary for budget-pruner or a marker for the handoff.
 * @param {unknown} value
 * @returns {string}
 */
export function blockText(value) {
  const clean = String(value ?? '').replace(INVISIBLE_CHARS, '').replace(BLOCK_CONTROL_CHARS, '');
  return escapeLeadingHeading(clean).replace(STRUCTURE_LINE_START, '\\$&');
}

/**
 * The date part of an ISO timestamp as one clean line, or `fallback` when the
 * ticket gave none.
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
export function dateOnly(value, fallback = 'unknown') {
  return value ? singleLine(String(value).split('T')[0]) : fallback;
}

/**
 * "backend, patch" for a ticket's labels, or '' when it has none.
 * @param {{ labels?: unknown } | null | undefined} ticket
 * @returns {string}
 */
export function labelsText(ticket) {
  const labels = Array.isArray(ticket?.labels) ? ticket.labels : [];
  const names = labels
    .filter(label => typeof label === 'string')
    .map(label => singleLine(label, MAX_LABEL_LENGTH))
    .filter(Boolean);
  const shown = names.slice(0, MAX_LABELS);
  if (names.length > MAX_LABELS) shown.push(`+${names.length - MAX_LABELS} more`);
  return escapeLeadingHeading(shown.join(', '));
}

/**
 * One link as Jira stores it: "PARENT <phrase> CHILD", e.g. "PROJ-1 is blocked
 * by PROJ-2". The phrase is the one Jira keeps for the side the parent is on
 * (`linkPhrase`, set by normalizeTicket), so the direction is never guessed.
 * '' when Jira gave no phrase, so callers can fall back to their old output.
 *
 * @param {string} parentKey - the ticket the link was read from
 * @param {{ key: string, linkPhrase?: string } | null | undefined} link
 * @param {(cleanKey: string) => string} [renderKey] - styles the linked key
 * @returns {string}
 */
export function linkSentence(parentKey, link, renderKey = key => key) {
  const phrase = singleLine(link?.linkPhrase, MAX_PHRASE_LENGTH);
  if (!phrase) return '';
  const sentence = `${singleLine(parentKey)} ${phrase} ${renderKey(singleLine(link.key))}`;
  return escapeLeadingHeading(sentence);
}

/**
 * Every stored relation between a parent ticket and one linked ticket, read
 * from the parent's `linkedIssues`. Jira allows several link types between the
 * same pair, so the sentences are joined with "; ". '' when there is none —
 * GitHub and Linear return no `linkedIssues`, so they render as before.
 *
 * @param {{ key: string, linkedIssues?: object[] } | null | undefined} parent
 * @param {{ key: string } | null | undefined} child
 * @returns {string}
 */
export function relationText(parent, child) {
  const links = Array.isArray(parent?.linkedIssues) ? parent.linkedIssues : [];
  const sentences = links
    .filter(link => link.key === child?.key)
    .map(link => linkSentence(parent.key, link))
    .filter(Boolean);
  return [...new Set(sentences)].join('; ');
}
