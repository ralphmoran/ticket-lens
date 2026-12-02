/**
 * Cleans the one-line text of a normalized ticket once, where it enters the
 * program, so a renderer or exporter added later cannot forget to. Titles, names,
 * statuses, labels and link phrases are author-controlled: left raw, a line
 * break in one of them can open a forged section in a brief, an AI prompt or a
 * terminal. Each is put on one line with `singleLine`, with no length cap: the
 * display caps stay with the renderers.
 *
 * Left as sent, on purpose: multi-line bodies (`blockText` keeps their line
 * breaks and escapes headings at render time), identifiers (keys, account ids,
 * author names compared with the current user) and format fields (mime type,
 * dates). Renderers still clean what they print: a ticket cached by an older
 * build, a remote link or an error message never passes through here.
 */

import { singleLine } from './ticket-brief-fields.mjs';

const TICKET_TEXT_FIELDS = ['summary', 'type', 'status', 'priority', 'assignee', 'reporter', 'sprint'];
const TICKET_TEXT_LISTS = ['labels', 'components'];
const LINK_TEXT_FIELDS = ['linkType', 'linkPhrase', 'summary', 'status', 'type'];

const cleanText = value => (typeof value === 'string' ? singleLine(value) : value);
const cleanEach = (list, clean) => (Array.isArray(list) ? list.map(clean) : list);
const has = (object, field) => Object.hasOwn(object, field);

// A copy of `object` with `fields` cleaned; a field the object lacks stays absent.
function withCleanText(object, fields) {
  if (!object || typeof object !== 'object') return object;
  const out = { ...object };
  for (const field of fields) if (has(out, field)) out[field] = cleanText(out[field]);
  return out;
}

/**
 * @param {object | null | undefined} ticket - normalized ticket (any tracker)
 * @returns {object | null | undefined} a new ticket; the input is not changed
 */
export function cleanTicketFields(ticket) {
  if (!ticket || typeof ticket !== 'object' || Array.isArray(ticket)) return ticket;
  const out = withCleanText(ticket, TICKET_TEXT_FIELDS);
  for (const field of TICKET_TEXT_LISTS) if (has(out, field)) out[field] = cleanEach(out[field], cleanText);
  if (has(out, 'comments')) out.comments = cleanEach(out.comments, comment => withCleanText(comment, ['author']));
  if (has(out, 'linkedIssues')) out.linkedIssues = cleanEach(out.linkedIssues, link => withCleanText(link, LINK_TEXT_FIELDS));
  if (has(out, 'attachments')) out.attachments = cleanEach(out.attachments, file => withCleanText(file, ['filename']));
  if (has(out, 'linkedTicketDetails')) out.linkedTicketDetails = cleanEach(out.linkedTicketDetails, cleanTicketFields);
  return out;
}
