/**
 * Jira sprint and Team reads and writes for `ticketlens plan` — split from
 * jira-client.mjs (at the file-size cap) the way jira-parent-client.mjs is, and
 * built on that file's request helpers: URL validation, auth header and the
 * SSRF/redirect guard.
 *
 * Jira Cloud only. Both fields are plain custom fields written with one
 * `PUT /issue/{key}`: the Sprint field takes a sprint id (number), the Team
 * field takes a team id (UUID string); null clears either. Their ids differ per
 * site, so they are looked up by schema, never fixed.
 *
 * Sprints are listed through the agile API: a project's boards, then each
 * board's active and future sprints. Closed sprints are never offered.
 */

import { resolveRequest, send, isCustomField } from './jira-parent-client.mjs';

const SPRINT_SCHEMA = 'com.pyxis.greenhopper.jira:gh-sprint';
// The Team field reports one custom key on Jira Cloud today and another in Atlassian's docs.
const TEAM_SCHEMAS = new Set([
  'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team',
  'com.atlassian.teams:rm-teams-custom-field-team',
]);
const TEAM_TYPE = 'team';

export const TEAM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AGILE = '/rest/agile/1.0';
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const MAX_BOARDS = 20;

const isSprintId = (id) => Number.isInteger(id) && id > 0;

/**
 * Ids of this instance's Sprint and Team fields, from one request. Either is
 * null when the site has none. Both are matched by schema only: a field merely
 * *named* "Sprint" or "Team" (Tempo, a text or select field) would swallow the
 * id. Two Team fields leave the team null, since no write may go to a guess.
 * @returns {Promise<{ sprintFieldId: string|null, teamFieldId: string|null }>}
 */
export async function fetchPlanFieldIds(opts = {}) {
  const req = resolveRequest(opts);
  const response = await send(`${req.baseUrl}/rest/api/${req.apiVersion}/field`, { method: 'GET' }, req, 'listing fields');
  const fields = await response.json();
  if (!Array.isArray(fields)) return { sprintFieldId: null, teamFieldId: null };
  const sprint = fields.find(f => isCustomField(f) && f.schema?.custom === SPRINT_SCHEMA);
  const teams = fields.filter(f => isCustomField(f) && (TEAM_SCHEMAS.has(f.schema?.custom) || f.schema?.type === TEAM_TYPE));
  return { sprintFieldId: sprint?.id ?? null, teamFieldId: teams.length === 1 ? teams[0].id : null };
}

function parseSprints(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(s => s && typeof s === 'object' && isSprintId(s.id))
    .map(s => ({ id: s.id, name: typeof s.name === 'string' ? s.name : '', state: typeof s.state === 'string' ? s.state : '' }));
}

function parseTeam(value) {
  if (typeof value === 'string' && value) return { id: value, name: null };
  if (value && typeof value === 'object' && typeof value.id === 'string' && value.id) {
    return { id: value.id, name: typeof value.name === 'string' ? value.name : null };
  }
  return null;
}

/**
 * What the planning flow needs to know about one issue: its type, whether it is
 * a sub-task, its project, the sprints it is in (closed ones included) and its team.
 * @returns {Promise<{ key: string, type: string|null, isSubtask: boolean, projectKey: string|null, sprints: Array<{ id: number, name: string, state: string }>, team: { id: string, name: string|null }|null }>}
 */
export async function fetchPlanInfo(ticketKey, opts = {}) {
  const req = resolveRequest(opts);
  const { sprintFieldId, teamFieldId } = opts;
  const fieldList = ['issuetype', 'project', ...(sprintFieldId ? [sprintFieldId] : []), ...(teamFieldId ? [teamFieldId] : [])];
  const url = `${req.baseUrl}/rest/api/${req.apiVersion}/issue/${encodeURIComponent(ticketKey)}?fields=${encodeURIComponent(fieldList.join(','))}`;
  const raw = await (await send(url, { method: 'GET' }, req, `fetching ${ticketKey}`)).json();
  const f = raw.fields ?? {};
  return {
    key: raw.key ?? ticketKey,
    type: f.issuetype?.name ?? null,
    isSubtask: f.issuetype?.subtask === true,
    projectKey: f.project?.key ?? null,
    sprints: sprintFieldId ? parseSprints(f[sprintFieldId]) : [],
    team: teamFieldId ? parseTeam(f[teamFieldId]) : null,
  };
}

/** One sprint by id. @returns {Promise<{ id: number, name: string, state: string }>} */
export async function fetchSprint(sprintId, opts = {}) {
  if (!isSprintId(sprintId)) throw new Error(`Invalid sprint id ${JSON.stringify(sprintId)}: expected a positive whole number.`);
  const req = resolveRequest(opts);
  const sprint = await (await send(`${req.baseUrl}${AGILE}/sprint/${sprintId}`, { method: 'GET' }, req, `fetching sprint ${sprintId}`)).json();
  // An answer about another sprint, or with no state, must never pass the closed-sprint check.
  if (sprint?.id !== sprintId || typeof sprint.state !== 'string' || !sprint.state) throw new Error(`Jira returned an unusable answer for sprint ${sprintId}.`);
  return { id: sprint.id, name: typeof sprint.name === 'string' ? sprint.name : '', state: sprint.state };
}

/** Every value of a paged agile listing, up to a hard page cap. */
async function allPages(urlFor, req, label) {
  const values = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await (await send(urlFor(page * PAGE_SIZE), { method: 'GET' }, req, label)).json();
    const batch = Array.isArray(body?.values) ? body.values : [];
    values.push(...batch);
    if (body?.isLast !== false || batch.length === 0) break;
  }
  return values;
}

/**
 * Active and future sprints on every board of the given projects, each once.
 * A kanban board has no sprints and is skipped.
 * @param {string[]} projectKeys
 * @returns {Promise<Array<{ id: number, name: string, state: string, boardId: number }>>}
 */
export async function listOpenSprints(projectKeys, opts = {}) {
  if (projectKeys.length === 0) return [];
  const req = resolveRequest(opts);
  const found = new Map();
  for (const projectKey of projectKeys) {
    const boardUrl = (startAt) => `${req.baseUrl}${AGILE}/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=${PAGE_SIZE}&startAt=${startAt}`;
    const boards = (await allPages(boardUrl, req, `listing boards of ${projectKey}`)).filter(b => isSprintId(b?.id) && b.type !== 'kanban').slice(0, MAX_BOARDS);
    for (const board of boards) {
      const sprintUrl = (startAt) => `${req.baseUrl}${AGILE}/board/${board.id}/sprint?state=${encodeURIComponent('active,future')}&maxResults=${PAGE_SIZE}&startAt=${startAt}`;
      for (const sprint of parseSprints(await allPages(sprintUrl, req, `listing sprints of board ${board.id}`))) {
        if (!found.has(sprint.id)) found.set(sprint.id, { ...sprint, boardId: board.id });
      }
    }
  }
  return [...found.values()];
}

function planFields({ sprintId, teamId }, { sprintFieldId, teamFieldId }) {
  if (sprintId === undefined && teamId === undefined) throw new Error('Nothing to set: give a sprint, a team, or both.');
  const fields = {};
  if (sprintId !== undefined) {
    if (sprintId !== null && !isSprintId(sprintId)) throw new Error(`Invalid sprint id ${JSON.stringify(sprintId)}: expected a positive whole number or null.`);
    if (!sprintFieldId) throw new Error('Cannot set the sprint: this Jira has no "Sprint" field.');
    fields[sprintFieldId] = sprintId;
  }
  if (teamId !== undefined) {
    if (teamId !== null && !TEAM_ID_PATTERN.test(teamId)) throw new Error(`Invalid team id ${JSON.stringify(teamId)}: expected a UUID or null.`);
    if (!teamFieldId) throw new Error('Cannot set the team: this Jira has no "Team" field.');
    fields[teamFieldId] = teamId;
  }
  return fields;
}

/**
 * Sets and/or clears the sprint and team of one issue in a single request. An
 * omitted key is left alone; `null` clears.
 * @param {string} ticketKey
 * @param {{ sprintId?: number|null, teamId?: string|null }} change
 */
export async function setIssuePlan(ticketKey, change, opts = {}) {
  const fields = planFields(change, opts);
  const req = resolveRequest(opts);
  const url = `${req.baseUrl}/rest/api/${req.apiVersion}/issue/${encodeURIComponent(ticketKey)}`;
  await send(url, { method: 'PUT', body: { fields } }, req, `setting the plan of ${ticketKey}`);
}
