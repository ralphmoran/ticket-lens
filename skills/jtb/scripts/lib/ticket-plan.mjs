/**
 * Implements `ticketlens plan` and the `ticket_plan` MCP tool: puts many tickets
 * into a sprint, a team, or both at once. Jira Cloud only; every other tracker is
 * refused. Pro-gated like every ticket write.
 *
 * Same shape as ticket-parent.mjs:
 *  - everything is validated and read BEFORE any write — a sub-task, a missing
 *    ticket or an unknown sprint never leaves the others half-done;
 *  - nothing is written without an explicit confirm (a preview is shown);
 *  - a write failure is reported per ticket and the batch carries on; a rate
 *    limit or 401 halts it;
 *  - every write is read back, since a 204 is not proof of what the tracker stored.
 * The first ticket's connection is used for every ticket.
 *
 * Sprint and team names come from the tracker, so each is cleaned through
 * singleLine/errorText before it reaches the terminal.
 */

import os from 'node:os';
import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { isLicensed } from './license.mjs';
import { resolveConnection } from './profile-resolver.mjs';
import { resolveAdapter } from './resolve-adapter.mjs';
import { logAction } from './ticket-action-log.mjs';
import { createStyler } from './ansi.mjs';
import { parseFlag, requireLicense, resolveTicketAdapter, formatWriteFailure, classifyWriteFailure } from './ticket-command.mjs';
import { parseTicket, flagErrors } from './ticket-worklog.mjs';
import { mapLimit, runSerial, plural } from './ticket-batch.mjs';
import { singleLine, errorText } from './ticket-brief-fields.mjs';
import { TEAM_ID_PATTERN } from './jira-plan-client.mjs';

export const MAX_PLAN_TICKETS = 50;
const READ_CONCURRENCY = 5;
const MAX_SPRINT_NAME = 255;
const NAME_WIDTH = 60;
const LISTED_SPRINTS = 10;
const USAGE = 'Usage: ticketlens plan KEY [KEY ...] [--sprint=ID|NAME|none] [--team=UUID|URL|none] [--profile=NAME] --confirm\n';
const VALUE_FLAGS = ['profile', 'sprint', 'team'];
const TEAM_URL_ID = /\/team\/([0-9a-f-]{36})(?=[/?#]|$)/i;

const refused = (reason) => ({ ok: false, reason, results: [] });
const isNone = (text) => text.toLowerCase() === 'none';
const line = (text, max = NAME_WIDTH) => singleLine(text, max);

/** @returns {{ value?: object, error?: string }} `value` is undefined (leave alone), `{kind:'none'}`, `{kind:'id'}` or `{kind:'name'}` */
export function parseSprintSpec(raw) {
  if (raw === undefined) return { value: undefined };
  const idError = { error: 'Sprint: id must be a positive whole number.' };
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? { value: { kind: 'id', id: raw } } : { error: 'Sprint: use a sprint id, a sprint name, or none.' };
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { error: 'Sprint: use a sprint id, a sprint name, or none.' };
  if (isNone(text)) return { value: { kind: 'none' } };
  if (/^\d+$/.test(text)) return Number.isSafeInteger(Number(text)) && Number(text) > 0 ? { value: { kind: 'id', id: Number(text) } } : idError;
  if (text.length > MAX_SPRINT_NAME) return { error: `Sprint: name is longer than ${MAX_SPRINT_NAME} characters.` };
  return { value: { kind: 'name', name: text } };
}

/** @returns {{ value?: object, error?: string }} a team id (UUID) or a team profile URL; names cannot be looked up */
export function parseTeamSpec(raw) {
  if (raw === undefined) return { value: undefined };
  const invalid = { error: 'Team: use a team id (UUID), a team profile URL, or none. Team names are not looked up.' };
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return invalid;
  if (isNone(text)) return { value: { kind: 'none' } };
  const id = TEAM_ID_PATTERN.test(text) ? text : text.match(TEAM_URL_ID)?.[1];
  return id && TEAM_ID_PATTERN.test(id) ? { value: { kind: 'id', id: id.toLowerCase() } } : invalid;
}

/** @returns {{ keys: string[], want: { sprint?: object, team?: object } } | null} validated input, or null after writing every problem */
function parseInput(keysRaw, { sprint, team }, stream) {
  if (!Array.isArray(keysRaw) || keysRaw.length === 0) {
    stream.write('  Provide at least one ticket.\n');
    return null;
  }
  if (keysRaw.length > MAX_PLAN_TICKETS) {
    stream.write(`  Too many tickets (${keysRaw.length}) — at most ${MAX_PLAN_TICKETS} per call.\n`);
    return null;
  }
  const errors = [];
  const seen = new Set();
  const keys = keysRaw.map((raw, index) => {
    const parsed = parseTicket(raw);
    if (parsed.error) { errors.push(`Ticket ${index + 1}: ${parsed.error}`); return null; }
    if (seen.has(parsed.value)) errors.push(`Ticket ${index + 1}: ${parsed.value} appears more than once.`);
    seen.add(parsed.value);
    return parsed.value;
  });
  const sprintSpec = parseSprintSpec(sprint);
  const teamSpec = parseTeamSpec(team);
  if (sprintSpec.error) errors.push(sprintSpec.error);
  if (teamSpec.error) errors.push(teamSpec.error);
  if (sprintSpec.value === undefined && teamSpec.value === undefined && !sprintSpec.error && !teamSpec.error) {
    errors.push('Nothing to set: give a sprint, a team, or both.');
  }
  if (errors.length) {
    stream.write(errors.map(e => `  ${e}\n`).join(''));
    return null;
  }
  return { keys, want: { sprint: sprintSpec.value, team: teamSpec.value } };
}

/** Every ticket is written through the first ticket's connection, so all of them must resolve to the same Jira site. */
function onOneSite(keys, { profile, configDir, resolveConnectionFn, stream }) {
  const sites = new Map();
  for (const key of keys) {
    const prefix = key.split('-')[0];
    if (sites.has(prefix)) continue;
    sites.set(prefix, resolveConnectionFn(key, { configDir, profileName: profile, cwd: process.cwd(), onWarning: () => {} }).baseUrl ?? null);
  }
  if (new Set(sites.values()).size <= 1) return true;
  stream.write(`  These tickets resolve to different Jira sites: ${[...sites.keys()].join(', ')}. Plan each site in its own call.\n`);
  return false;
}

/** Resolves the first ticket's adapter and refuses a tracker, or a site, that cannot do what was asked. */
async function prepareAdapter(firstKey, want, { profile, configDir, resolveConnectionFn, resolveAdapterFn, stream }) {
  const resolved = resolveTicketAdapter(firstKey, profile ? [`--profile=${profile}`] : [], { configDir, resolveConnectionFn, resolveAdapterFn, stream });
  if (!resolved) return null;
  const { adapter } = resolved;
  if (typeof adapter.setPlan !== 'function') {
    stream.write(`  Setting a sprint or team is not supported on ${adapter.type}.\n`);
    return null;
  }
  let support;
  try {
    support = await adapter.checkPlanSupport();
  } catch (err) {
    stream.write(`  Cannot check sprint and team support: ${errorText(err)}.\n`);
    return null;
  }
  if (!support.supported) {
    stream.write(`  Cannot set a sprint or team: ${line(support.reason, 200)}.\n`);
    return null;
  }
  const missing = [
    want.sprint && support.hasSprint === false ? 'Sprint' : null,
    want.team && support.hasTeam === false ? 'Team' : null,
  ].filter(Boolean);
  if (missing.length) {
    stream.write(missing.map(field => `  Cannot set a ${field.toLowerCase()}: this Jira has no ${field} field.\n`).join(''));
    return null;
  }
  return adapter;
}

async function readInfo(adapter, key) {
  try {
    return { key, info: await adapter.getPlanInfo(key) };
  } catch (err) {
    return { key, error: errorText(err) };
  }
}

/** @returns {Map<string, object> | null} per-ticket info, or null after writing every problem */
async function readAll(adapter, keys, stream) {
  const reads = await mapLimit(keys, READ_CONCURRENCY, (key) => readInfo(adapter, key));
  const problems = reads.flatMap((read) => {
    if (read.error) return [`${read.key} could not be read: ${read.error}.`];
    if (read.info.isSubtask) return [`${read.key} is a sub-task — a sub-task follows its parent's sprint and team.`];
    return [];
  });
  if (problems.length) {
    stream.write(problems.map(p => `  ${p}\n`).join(''));
    return null;
  }
  return new Map(reads.map(read => [read.key, read.info]));
}

const openSprints = (info) => info.sprints.filter(s => s.state !== 'closed');

/** What the sprint spec means after lookup: `{kind:'none'}` or `{kind:'id', id, name, state}`. */
async function lookupSprint(adapter, spec, infos, { cliHints, stream }) {
  const fail = (message) => { stream.write(`  ${message}\n`); return null; };
  let sprint;
  if (spec.kind === 'id') {
    try {
      sprint = await adapter.getSprint(spec.id);
    } catch (err) {
      return fail(err?.status === 404 ? `Sprint ${spec.id} was not found.` : `Cannot look up sprint ${spec.id}: ${errorText(err)}.`);
    }
  } else {
    const projects = [...new Set([...infos.values()].map(info => info.projectKey).filter(Boolean))];
    if (projects.length === 0) return fail('Cannot find a sprint by name: no ticket reported its project. Pass the sprint id.');
    let open;
    try {
      open = await adapter.listOpenSprints(projects);
    } catch (err) {
      return fail(`Cannot look up sprints: ${errorText(err)}.`);
    }
    const wanted = spec.name.toLowerCase();
    const matches = open.filter(s => String(s.name).trim().toLowerCase() === wanted);
    const where = projects.map(p => line(p, 40)).join(', ');
    if (matches.length === 0) {
      const names = open.slice(0, LISTED_SPRINTS).map(s => line(s.name)).join(', ');
      const more = open.length > LISTED_SPRINTS ? ` and ${open.length - LISTED_SPRINTS} more` : '';
      return fail(`No active or future sprint named "${line(spec.name)}" on the boards of ${where}. Open sprints: ${names ? names + more : 'none'}.`);
    }
    if (matches.length > 1) {
      const listed = matches.map(s => `${s.id} (board ${s.boardId})`).join(', ');
      return fail(`Sprint name "${line(spec.name)}" matches ${matches.length} sprints: ${listed}. ${cliHints ? 'Pass --sprint=ID.' : 'Pass the sprint id instead of the name.'}`);
    }
    [sprint] = matches;
  }
  if (sprint.state === 'closed') return fail(`Sprint ${sprint.id} (${line(sprint.name)}) is closed — a closed sprint cannot take tickets.`);
  if (sprint.state !== 'active' && sprint.state !== 'future') {
    return fail(`Sprint ${sprint.id} (${line(sprint.name)}) is in state "${line(sprint.state, 20)}" — only an active or future sprint can take tickets.`);
  }
  return { kind: 'id', id: sprint.id, name: sprint.name, state: sprint.state };
}

async function resolveWant(adapter, want, infos, ctx) {
  if (want.sprint?.kind === 'none' || want.sprint === undefined) return want;
  const sprint = await lookupSprint(adapter, want.sprint, infos, ctx);
  return sprint ? { ...want, sprint } : null;
}

const sprintMatches = (info, target) => {
  const open = openSprints(info);
  return target.kind === 'none' ? open.length === 0 : open.length === 1 && open[0].id === target.id;
};
const teamMatches = (info, target) => (target.kind === 'none' ? !info.team : info.team?.id?.toLowerCase() === target.id);

/** The aspects of `want` that differ from what the ticket holds now — the only ones worth writing. */
function changeFor(info, want) {
  return {
    ...(want.sprint && !sprintMatches(info, want.sprint) ? { sprintId: want.sprint.kind === 'none' ? null : want.sprint.id } : {}),
    ...(want.team && !teamMatches(info, want.team) ? { teamId: want.team.kind === 'none' ? null : want.team.id } : {}),
  };
}

const currentSprint = (info) => openSprints(info).map(sprintLabel).join(', ') || 'none';
/** Preview only: the sprints a single-id write replaces. Open ones always show; closed history is capped and counted. */
const sprintLabel = (s) => line(s.name) || `#${s.id}`;
function replacedSprints(info) {
  const closed = info.sprints.filter(s => s.state === 'closed');
  const shown = [
    ...openSprints(info).map(sprintLabel),
    ...closed.slice(0, LISTED_SPRINTS).map(s => `${sprintLabel(s)} (closed)`),
  ];
  if (closed.length > LISTED_SPRINTS) shown.push(`+${closed.length - LISTED_SPRINTS} more closed`);
  return shown.join(', ') || 'none';
}
const currentTeam = (info) => (info.team ? line(info.team.name ?? info.team.id) : 'none');
const targetSprint = (sprint) => (sprint.kind === 'none' ? 'none' : line(sprint.name));
const targetTeam = (team) => (team.kind === 'none' ? 'none' : team.id);

const only = (change, want) => ({
  ...('sprintId' in change ? { sprint: want.sprint } : {}),
  ...('teamId' in change ? { team: want.team } : {}),
});

/** What the ticket holds now, for the aspects in `part`. */
const stateText = (info, part) => [
  part.sprint && (openSprints(info).length ? `sprint "${currentSprint(info)}"` : 'sprint none'),
  part.team && (info.team ? `team "${currentTeam(info)}"` : 'team none'),
].filter(Boolean).join(', ');

/** What the write was meant to leave, for the aspects in `part`. */
const targetText = (part) => [
  part.sprint && (part.sprint.kind === 'none' ? 'sprint none' : `sprint "${targetSprint(part.sprint)}"`),
  part.team && `team ${targetTeam(part.team)}`,
].filter(Boolean).join(', ');

function headline(want, count) {
  const parts = [
    want.sprint && (want.sprint.kind === 'none' ? 'clear the sprint' : `set the sprint to "${line(want.sprint.name)}" (id ${want.sprint.id}, ${line(want.sprint.state, 20)})`),
    want.team && (want.team.kind === 'none' ? 'clear the team' : `set the team to ${want.team.id}`),
  ].filter(Boolean);
  return `Would ${parts.join(' and ')} on ${plural(count, 'ticket')}:`;
}

/** Planning into an active sprint changes its committed scope; shown on a preview and again before a write. */
function warnIfActive(want, stream) {
  if (want.sprint?.kind === 'id' && want.sprint.state === 'active') {
    stream.write(`  Warning: sprint "${line(want.sprint.name)}" is active — adding tickets changes its committed scope.\n`);
  }
}

function writePreview(keys, infos, changes, want, { stream, cliHints }) {
  const s = createStyler({ isTTY: stream.isTTY });
  stream.write(`  ${headline(want, keys.length)}\n`);
  warnIfActive(want, stream);
  stream.write('\n');
  for (const key of keys) {
    const info = infos.get(key);
    const change = changes.get(key);
    const part = only(change, want);
    const detail = Object.keys(change).length === 0
      ? 'already in place — skipped'
      : [
        part.sprint && `sprint: ${replacedSprints(info)} → ${targetSprint(part.sprint)}`,
        part.team && `team: ${currentTeam(info)} → ${targetTeam(part.team)}`,
      ].filter(Boolean).join('; ');
    const type = info.type ? `${line(info.type, 40)}  ` : '';
    stream.write(`    ${s.brand(s.bold(key))}  ${type}${detail}\n`);
  }
  stream.write(cliHints
    ? `\n  Refusing to write without --confirm. Re-run with --confirm once you've reviewed the list.\n`
    : `\n  Refusing to write without confirm: true. Call again with confirm: true once you've reviewed the list.\n`);
}

/** Runs after the write landed — a failure here must never be reported as a failed write. */
function audit(key, change, ctx) {
  const { adapter, configDir, logActionFn, actor, stream, infos, source } = ctx;
  const before = infos.get(key);
  const detail = {
    ...('sprintId' in change ? { sprintId: change.sprintId, previousSprintIds: before.sprints.map(s => s.id) } : {}),
    ...('teamId' in change ? { teamId: change.teamId, previousTeamId: before.team?.id ?? null } : {}),
    source,
  };
  try {
    logActionFn({ ticketKey: key, action: 'plan', actor, tracker: adapter.type, detail }, { configDir });
  } catch (err) {
    stream.write(`  ${key} updated, but the local audit record failed: ${errorText(err)}.\n`);
  }
}

/** What the tracker actually stored — a 204 alone does not prove it. @returns {Promise<object|null>} the read-back info, or null when it does not match */
async function verify(key, part, ctx) {
  const { adapter, stream } = ctx;
  let info;
  try {
    info = await adapter.getPlanInfo(key);
  } catch (err) {
    stream.write(`  ${key} was written, but reading it back failed: ${errorText(err)}. Check it in the tracker.\n`);
    return null;
  }
  const ok = (!part.sprint || sprintMatches(info, part.sprint)) && (!part.team || teamMatches(info, part.team));
  if (ok) return info;
  stream.write(`  ${key} was written, but the tracker shows ${stateText(info, part)} (expected ${targetText(part)}). Check it in the tracker.\n`);
  return null;
}

async function setOne(key, ctx) {
  const { adapter, stream, changes, want } = ctx;
  const change = changes.get(key);
  let result;
  try {
    result = await adapter.setPlan(key, change);
  } catch (err) {
    stream.write(`  ${line(formatWriteFailure(key, err), 400)}\n`);
    const { kind } = classifyWriteFailure(err);
    return { ticket: key, status: 'failed', error: errorText(err), kind, httpStatus: err?.status };
  }
  if (!result.executed) {
    stream.write(`  Not updated on ${key} — ${line(result.reason, 200)}.\n`);
    return { ticket: key, status: 'failed', error: line(result.reason, 200) };
  }
  audit(key, change, ctx);
  const part = only(change, want);
  const info = await verify(key, part, ctx);
  if (!info) return { ticket: key, status: 'unverified' };
  const s = createStyler({ isTTY: stream.isTTY });
  stream.write(`  ${s.green('✔')} ${s.brand(s.bold(key))} ${stateText(info, part)}\n`);
  return { ticket: key, status: 'set' };
}

function writeSummary(results, already, stream) {
  const names = (pick) => results.filter(pick).map(r => r.ticket).join(', ');
  const unverified = names(r => r.status === 'unverified');
  const retry = names(r => r.status === 'failed' || r.status === 'skipped');
  stream.write(`\n  Updated ${results.filter(r => r.status === 'set').length} of ${results.length} tickets.\n`);
  if (already.length) stream.write(`  Already in place: ${already.join(', ')}.\n`);
  if (unverified) stream.write(`  Written but not confirmed — check in the tracker: ${unverified}.\n`);
  if (retry) stream.write(`  Retry only: ${retry}.\n`);
}

/**
 * Core entry point, shared by the CLI parser below and the MCP tool.
 *
 * @param {string[]} keys
 * @param {{ sprint?: string|number, team?: string }} spec - a sprint id, name or `none`; a team UUID, profile URL or `none`
 * @param {{ confirm?: boolean, profile?: string, cliHints?: boolean }} [deps]
 * @returns {Promise<{ ok: boolean, reason?: string, results: object[] }>}
 */
export async function runTicketPlanKeys(keys, spec = {}, {
  configDir = DEFAULT_CONFIG_DIR,
  stream = process.stderr,
  confirm = false,
  profile,
  cliHints = true,
  isLicensedFn = isLicensed,
  resolveConnectionFn = resolveConnection,
  resolveAdapterFn = resolveAdapter,
  logActionFn = logAction,
  actor = os.userInfo().username,
} = {}) {
  if (!requireLicense(isLicensedFn, configDir, 'ticketlens plan', stream)) return refused();

  const input = parseInput(keys, spec, stream);
  if (!input) return refused();

  if (!onOneSite(input.keys, { profile, configDir, resolveConnectionFn, stream })) return refused();

  const adapter = await prepareAdapter(input.keys[0], input.want, { profile, configDir, resolveConnectionFn, resolveAdapterFn, stream });
  if (!adapter) return refused();

  const infos = await readAll(adapter, input.keys, stream);
  if (!infos) return refused();
  const want = await resolveWant(adapter, input.want, infos, { cliHints, stream });
  if (!want) return refused();

  const changes = new Map(input.keys.map(key => [key, changeFor(infos.get(key), want)]));
  const already = input.keys.filter(key => Object.keys(changes.get(key)).length === 0);
  const pending = input.keys.filter(key => !already.includes(key));
  const alreadyResults = already.map(ticket => ({ ticket, status: 'already' }));
  if (pending.length === 0) {
    stream.write(`  Nothing to change: ${plural(input.keys.length, 'ticket')} already ${input.keys.length === 1 ? 'matches' : 'match'}.\n`);
    return { ok: true, results: alreadyResults };
  }
  if (confirm !== true) {
    writePreview(input.keys, infos, changes, want, { stream, cliHints });
    return refused('confirm-required');
  }

  warnIfActive(want, stream);
  const ctx = { adapter, configDir, logActionFn, actor, stream, infos, changes, want, source: cliHints ? 'cli' : 'mcp' };
  const results = await runSerial(pending, (key) => setOne(key, ctx), stream);
  writeSummary(results, already, stream);
  const all = [...alreadyResults, ...results];
  return { ok: all.every(r => r.status === 'set' || r.status === 'already'), results: all };
}

/**
 * @param {string[]} cmdArgs - ['PROJ-1', 'PROJ-2', '--sprint=Sprint 5', '--team=UUID', '--profile=NAME', '--confirm']
 */
export async function runTicketPlan(cmdArgs, { stream = process.stderr, ...deps } = {}) {
  const keys = cmdArgs.filter(a => !a.startsWith('--'));
  if (keys.length < 1) {
    stream.write(USAGE);
    return refused();
  }
  const errors = flagErrors(cmdArgs.filter(a => a.startsWith('--')), VALUE_FLAGS);
  if (errors.length) {
    stream.write(errors.map(e => `  ${e}\n`).join('') + USAGE);
    return refused();
  }
  return runTicketPlanKeys(keys, { sprint: parseFlag(cmdArgs, 'sprint'), team: parseFlag(cmdArgs, 'team') }, {
    ...deps,
    stream,
    confirm: cmdArgs.includes('--confirm'),
    profile: parseFlag(cmdArgs, 'profile'),
  });
}
