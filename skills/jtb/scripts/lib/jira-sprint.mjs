/**
 * The Jira Sprint field. Its id (`customfield_N`) differs per site, so it is
 * always found by schema, never by a fixed id.
 */

export const SPRINT_SCHEMA = 'com.pyxis.greenhopper.jira:gh-sprint';

// Server/DC sends each sprint as Java toString text, in one of two key orders.
// The free-text `goal` sits before `name` (alphabetical order) or right after it,
// so take the `name=` that runs up to a following key, not the first one in the text.
const SERVER_NAME = /,name=((?:(?!,name=).)*?)(?:,(?:goal|rapidViewId|startDate)=|\]$)/;
const SERVER_ACTIVE = /,state=ACTIVE(?:,(?:name|synced)=|\]$)/;

function sprintEntry(raw) {
  if (typeof raw === 'string') return { name: raw.match(SERVER_NAME)?.[1], active: SERVER_ACTIVE.test(raw) };
  return { name: raw?.name, active: raw?.state === 'active' };
}

/**
 * The name of the ticket's active sprint, else of its last one.
 * @param {object} fields - the issue's `fields`
 * @param {object} [schema] - the issue's `schema`, present with `expand=schema`
 * @returns {string|null} null when the site has no Sprint field or the ticket no sprint
 */
export function parseSprint(fields, schema) {
  const entries = Object.entries(schema ?? {})
    .filter(([id, field]) => field?.custom === SPRINT_SCHEMA && Object.hasOwn(fields, id))
    .flatMap(([id]) => fields[id] ?? [])
    .map(sprintEntry)
    .filter(entry => typeof entry.name === 'string' && entry.name);
  return (entries.find(entry => entry.active) ?? entries.at(-1))?.name ?? null;
}
