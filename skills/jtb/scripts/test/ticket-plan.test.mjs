import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runTicketPlan, runTicketPlanKeys, parseSprintSpec, parseTeamSpec, MAX_PLAN_TICKETS } from '../lib/ticket-plan.mjs';

const TEAM = '36885b3c-1bf0-4f85-a357-c5b858c31de4';
const OTHER_TEAM = '11111111-2222-3333-4444-555555555555';
const KEYS = ['PROJ-1', 'PROJ-2'];
const CATALOG = [
  { id: 5, name: 'Sprint 5', state: 'future', boardId: 1 },
  { id: 6, name: 'Sprint 6', state: 'active', boardId: 1 },
  { id: 7, name: 'Old Sprint', state: 'closed', boardId: 1 },
];

const failure = (status, message = `Jira API error ${status}`) => Object.assign(new Error(message), { status });
const makeStream = () => {
  const lines = [];
  return { write: (s) => lines.push(s), lines, text: () => lines.join('') };
};

/**
 * A fake Jira adapter. `setPlan` applies the change to its own state, so the
 * read-back sees what was written unless a test overrides setPlan to lie.
 */
function fakeAdapter({ tickets = {}, catalog = CATALOG, support = { supported: true, hasSprint: true, hasTeam: true }, setPlan, type = 'jira', omitSetPlan = false } = {}) {
  const calls = [];
  const listCalls = [];
  const state = {};
  const stateFor = (key) => (state[key] ??= { type: 'Task', isSubtask: false, projectKey: 'PROJ', sprints: [], team: null, ...tickets[key] });
  const adapter = {
    type,
    calls,
    listCalls,
    state,
    checkPlanSupport: async () => support,
    getPlanInfo: async (key) => {
      if (tickets[key] instanceof Error) throw tickets[key];
      return { key, ...structuredClone(stateFor(key)) };
    },
    getSprint: async (id) => {
      const found = catalog.find(s => s.id === id);
      if (!found) throw failure(404, 'We could not find the sprint');
      return { id: found.id, name: found.name, state: found.state };
    },
    listOpenSprints: async (projectKeys) => { listCalls.push(projectKeys); return catalog.filter(s => s.state !== 'closed'); },
    setPlan: async (key, change) => {
      calls.push({ key, change });
      if (setPlan) return setPlan(key, change, stateFor(key));
      const t = stateFor(key);
      if ('sprintId' in change) {
        const target = catalog.find(s => s.id === change.sprintId);
        t.sprints = [...t.sprints.filter(s => s.state === 'closed'), ...(target ? [{ id: target.id, name: target.name, state: target.state }] : [])];
      }
      if ('teamId' in change) t.team = change.teamId === null ? null : { id: change.teamId, name: `Team ${change.teamId.slice(0, 4)}` };
      return { executed: true };
    },
  };
  if (omitSetPlan) delete adapter.setPlan;
  return adapter;
}

function baseDeps(overrides = {}) {
  const adapter = overrides.adapter ?? fakeAdapter();
  const { adapter: _ignored, ...rest } = overrides;
  const audits = [];
  return {
    configDir: '/fake/config',
    stream: makeStream(),
    confirm: true,
    isLicensedFn: () => true,
    resolveConnectionFn: () => ({ baseUrl: 'https://example.atlassian.net' }),
    resolveAdapterFn: () => adapter,
    logActionFn: (entry) => { audits.push(entry); },
    actor: 'ralph',
    ...rest,
    _adapter: adapter,
    _audits: audits,
  };
}

const plan = (keys, spec, overrides) => {
  const deps = baseDeps(overrides);
  return runTicketPlanKeys(keys, spec, deps).then((result) => ({ result, deps, text: deps.stream.text() }));
};

describe('parseSprintSpec', () => {
  it('leaves an omitted sprint alone', () => assert.deepEqual(parseSprintSpec(undefined), { value: undefined }));
  it('reads "none" in any case as a clear', () => {
    assert.deepEqual(parseSprintSpec('none'), { value: { kind: 'none' } });
    assert.deepEqual(parseSprintSpec(' NONE '), { value: { kind: 'none' } });
  });
  it('reads digits as an id', () => assert.deepEqual(parseSprintSpec('42'), { value: { kind: 'id', id: 42 } }));
  it('reads a whole number as an id too (an MCP caller may send one)', () => assert.deepEqual(parseSprintSpec(42), { value: { kind: 'id', id: 42 } }));
  it('reads anything else as a name, trimmed', () => assert.deepEqual(parseSprintSpec('  Sprint 12 '), { value: { kind: 'name', name: 'Sprint 12' } }));
  it('keeps a name that merely starts with digits as a name', () => assert.equal(parseSprintSpec('12 Sprint').value.kind, 'name'));
  for (const [label, raw, pattern] of [
    ['an empty string', '', /Sprint:/],
    ['whitespace only', '   ', /Sprint:/],
    ['id zero', '0', /positive whole number/],
    ['an id beyond a safe integer', '9'.repeat(20), /positive whole number/],
    ['a fractional number', 1.5, /Sprint:/],
    ['an object', {}, /Sprint:/],
    ['a name over 255 characters', 'x'.repeat(256), /255/],
  ]) {
    it(`refuses ${label}`, () => assert.match(parseSprintSpec(raw).error, pattern));
  }
});

describe('parseTeamSpec', () => {
  it('leaves an omitted team alone', () => assert.deepEqual(parseTeamSpec(undefined), { value: undefined }));
  it('reads "none" as a clear', () => assert.deepEqual(parseTeamSpec('None'), { value: { kind: 'none' } }));
  it('reads a UUID, lower-cased', () => assert.deepEqual(parseTeamSpec(TEAM.toUpperCase()), { value: { kind: 'id', id: TEAM } }));
  it('reads the id out of a team profile URL', () => {
    for (const url of [
      `https://example.atlassian.net/jira/people/team/${TEAM}`,
      `https://home.atlassian.com/o/abc/people/team/${TEAM}?cloudId=x`,
      `https://example.atlassian.net/people/team/${TEAM}/`,
      `https://example.atlassian.net/people/team/${TEAM}#members`,
    ]) {
      assert.deepEqual(parseTeamSpec(url), { value: { kind: 'id', id: TEAM } }, url);
    }
  });
  for (const [label, raw] of [
    ['a team name', 'Platform'],
    ['an empty string', ''],
    ['a UUID with extra text', `${TEAM}-x`],
    ['a URL without a team segment', 'https://example.atlassian.net/jira/people'],
    ['a team segment that is not a UUID', 'https://example.atlassian.net/people/team/platform'],
    ['a number', 12],
  ]) {
    it(`refuses ${label}`, () => assert.match(parseTeamSpec(raw).error, /Team:.*UUID.*URL.*none/s));
  }
});

describe('runTicketPlanKeys — license gate', () => {
  it('unlicensed: never resolves a connection, never writes', async () => {
    let resolves = 0;
    const { result, deps } = await plan(KEYS, { sprint: '5' }, { isLicensedFn: () => false, resolveConnectionFn: () => { resolves++; return { baseUrl: 'x' }; } });
    assert.equal(result.ok, false);
    assert.equal(resolves, 0);
    assert.equal(deps._adapter.calls.length, 0);
  });
});

describe('runTicketPlanKeys — input validation (nothing is written when anything is invalid)', () => {
  for (const [label, keys, spec, pattern] of [
    ['undefined keys', undefined, { sprint: '5' }, /at least one ticket/i],
    ['a string instead of an array', 'PROJ-1', { sprint: '5' }, /at least one ticket/i],
    ['an empty array', [], { sprint: '5' }, /at least one ticket/i],
    ['more tickets than the per-call maximum', Array.from({ length: MAX_PLAN_TICKETS + 1 }, (_, i) => `PROJ-${i + 1}`), { sprint: '5' }, /at most 50/i],
    ['a malformed key', ['nope'], { sprint: '5' }, /Ticket 1.*not a valid ticket key/i],
    ['a key with a path-traversal payload', ['PROJ-2/../../x'], { sprint: '5' }, /Ticket 1.*not a valid ticket key/i],
    ['a key with an embedded newline', ['PROJ-2\nPROJ-3'], { sprint: '5' }, /Ticket 1.*not a valid ticket key/i],
    ['a numeric key', [42], { sprint: '5' }, /Ticket 1.*string/i],
    ['a key with a leading zero', ['PROJ-02'], { sprint: '5' }, /Ticket 1.*leading zero/i],
    ['the same key twice', ['PROJ-1', 'PROJ-2', 'PROJ-1'], { sprint: '5' }, /Ticket 3.*more than once/i],
    ['the same key twice in different case', ['PROJ-1', 'proj-1'], { sprint: '5' }, /Ticket 2.*more than once/i],
    ['neither sprint nor team', KEYS, {}, /Nothing to set/i],
    ['an invalid sprint', KEYS, { sprint: '0' }, /Sprint:.*positive/i],
    ['an invalid team', KEYS, { team: 'Platform' }, /Team:.*UUID/i],
  ]) {
    it(`${label}: refuses, resolves no connection, writes nothing`, async () => {
      let resolves = 0;
      const { result, deps, text } = await plan(keys, spec, { resolveConnectionFn: () => { resolves++; return { baseUrl: 'x' }; } });
      assert.equal(result.ok, false);
      assert.match(text, pattern);
      assert.equal(resolves, 0);
      assert.equal(deps._adapter.calls.length, 0);
    });
  }

  it('reports every problem at once, not only the first', async () => {
    const { text } = await plan(['nope', 'PROJ-1', 'PROJ-1'], { sprint: '0', team: 'x' });
    assert.match(text, /Ticket 1/);
    assert.match(text, /Ticket 3.*more than once/);
    assert.match(text, /Sprint:/);
    assert.match(text, /Team:/);
  });
});

describe('runTicketPlanKeys — tracker support', () => {
  it('refuses a tracker with no setPlan (GitHub, Linear)', async () => {
    const { result, text, deps } = await plan(KEYS, { sprint: '5' }, { adapter: fakeAdapter({ omitSetPlan: true, type: 'github' }) });
    assert.equal(result.ok, false);
    assert.match(text, /not supported on github/);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('refuses when the tracker reports no support, with its reason', async () => {
    const { result, text } = await plan(KEYS, { sprint: '5' }, { adapter: fakeAdapter({ support: { supported: false, reason: 'sprint and team changes are supported on Jira Cloud only' } }) });
    assert.equal(result.ok, false);
    assert.match(text, /Cannot set a sprint or team: sprint and team changes are supported on Jira Cloud only\./);
  });

  it('refuses a sprint change on a site with no Sprint field', async () => {
    const { result, text } = await plan(KEYS, { sprint: '5' }, { adapter: fakeAdapter({ support: { supported: true, hasSprint: false, hasTeam: true } }) });
    assert.equal(result.ok, false);
    assert.match(text, /no Sprint field/);
  });

  it('refuses a team change on a site with no Team field', async () => {
    const { result, text } = await plan(KEYS, { team: TEAM }, { adapter: fakeAdapter({ support: { supported: true, hasSprint: true, hasTeam: false } }) });
    assert.equal(result.ok, false);
    assert.match(text, /no Team field/);
  });

  it('allows a team-only change on a site that has no Sprint field', async () => {
    const { result } = await plan(KEYS, { team: TEAM }, { adapter: fakeAdapter({ support: { supported: true, hasSprint: false, hasTeam: true } }) });
    assert.equal(result.ok, true);
  });

  it('uses the first ticket for the connection', async () => {
    let seen;
    await plan(['ABC-9', 'ABC-10'], { sprint: '5' }, { resolveConnectionFn: (key) => { seen = key; return { baseUrl: 'https://x' }; } });
    assert.equal(seen, 'ABC-9');
  });
});

describe('runTicketPlanKeys — reading before any write', () => {
  it('an unreadable ticket blocks the whole call', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-2': failure(404, 'Issue does not exist') } });
    const { result, text } = await plan(KEYS, { sprint: '5' }, { adapter });
    assert.equal(result.ok, false);
    assert.match(text, /PROJ-2 could not be read: Issue does not exist/);
    assert.equal(adapter.calls.length, 0);
  });

  it('a sub-task blocks the whole call', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-2': { isSubtask: true, type: 'Sub-task' } } });
    const { result, text } = await plan(KEYS, { team: TEAM }, { adapter });
    assert.equal(result.ok, false);
    assert.match(text, /PROJ-2 is a sub-task/);
    assert.equal(adapter.calls.length, 0);
  });

  it('lists every unreadable ticket and sub-task together', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': failure(404), 'PROJ-2': { isSubtask: true } } });
    const { text } = await plan(KEYS, { sprint: '5' }, { adapter });
    assert.match(text, /PROJ-1 could not be read/);
    assert.match(text, /PROJ-2 is a sub-task/);
  });

  it('reads at most a handful of tickets at once', async () => {
    let running = 0;
    let peak = 0;
    const adapter = fakeAdapter();
    const original = adapter.getPlanInfo;
    adapter.getPlanInfo = async (key) => { running++; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, 3)); running--; return original(key); };
    await plan(Array.from({ length: 20 }, (_, i) => `PROJ-${i + 1}`), { sprint: '5' }, { adapter, confirm: false });
    assert.ok(peak <= 5, `peak concurrency ${peak}`);
  });
});

describe('runTicketPlanKeys — resolving the sprint', () => {
  it('by id: reads that sprint and writes its id', async () => {
    const { result, deps } = await plan(KEYS, { sprint: '5' });
    assert.equal(result.ok, true);
    assert.deepEqual(deps._adapter.calls[0].change, { sprintId: 5 });
  });

  it('by id: an unknown sprint is refused before anything is written', async () => {
    const { result, text, deps } = await plan(KEYS, { sprint: '999' });
    assert.equal(result.ok, false);
    assert.match(text, /Sprint 999 was not found/);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('by id: a closed sprint is refused', async () => {
    const { result, text, deps } = await plan(KEYS, { sprint: '7' });
    assert.equal(result.ok, false);
    assert.match(text, /Sprint 7 \(Old Sprint\) is closed/);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('by id: a sprint whose state is neither active nor future is refused, never assumed open', async () => {
    const catalog = [{ id: 8, name: 'Odd', state: 'complete', boardId: 1 }];
    const { result, text, deps } = await plan(KEYS, { sprint: '8' }, { adapter: fakeAdapter({ catalog }) });
    assert.equal(result.ok, false);
    assert.match(text, /Sprint 8 \(Odd\) is in state "complete" — only an active or future sprint can take tickets/);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('by name: matches exactly, ignoring case, among the boards of the tickets\' projects', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-2': { projectKey: 'OTHER' } } });
    const { result } = await plan(KEYS, { sprint: 'sprint 5' }, { adapter });
    assert.equal(result.ok, true);
    assert.deepEqual(adapter.calls[0].change, { sprintId: 5 });
    assert.deepEqual([...adapter.listCalls[0]].sort(), ['OTHER', 'PROJ']);
  });

  it('by name: asks each project only once', async () => {
    const adapter = fakeAdapter();
    await plan(KEYS, { sprint: 'Sprint 5' }, { adapter });
    assert.deepEqual(adapter.listCalls[0], ['PROJ']);
  });

  it('by name: a name that matches nothing lists the open sprints', async () => {
    const { result, text, deps } = await plan(KEYS, { sprint: 'Sprint 9' });
    assert.equal(result.ok, false);
    assert.match(text, /No active or future sprint named "Sprint 9" on the boards of PROJ\. Open sprints: Sprint 5, Sprint 6\./);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('by name: a closed sprint is not found by name (only open ones are listed)', async () => {
    const { result, text } = await plan(KEYS, { sprint: 'Old Sprint' });
    assert.equal(result.ok, false);
    assert.match(text, /No active or future sprint named "Old Sprint"/);
  });

  it('by name: two sprints with the same name are never guessed between', async () => {
    const catalog = [{ id: 12, name: 'Sprint 5', state: 'future', boardId: 3 }, { id: 15, name: 'Sprint 5', state: 'active', boardId: 4 }];
    const { result, text, deps } = await plan(KEYS, { sprint: 'Sprint 5' }, { adapter: fakeAdapter({ catalog }) });
    assert.equal(result.ok, false);
    assert.match(text, /matches 2 sprints: 12 \(board 3\), 15 \(board 4\)\. Pass --sprint=ID\./);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('by name: an MCP caller is told to pass the sprint id, not a flag', async () => {
    const catalog = [{ id: 12, name: 'S', state: 'future', boardId: 3 }, { id: 15, name: 'S', state: 'active', boardId: 4 }];
    const { text } = await plan(KEYS, { sprint: 'S' }, { adapter: fakeAdapter({ catalog }), cliHints: false });
    assert.doesNotMatch(text, /--sprint/);
    assert.match(text, /sprint id/i);
  });

  it('by name: the list of open sprints is capped', async () => {
    const catalog = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `S${i + 1}`, state: 'future', boardId: 1 }));
    const { text } = await plan(KEYS, { sprint: 'nope' }, { adapter: fakeAdapter({ catalog }) });
    assert.match(text, /and 30 more/);
  });

  it('none: needs no lookup at all', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }] } } });
    let looked = false;
    adapter.getSprint = async () => { looked = true; };
    adapter.listOpenSprints = async () => { looked = true; return []; };
    await plan(['PROJ-1'], { sprint: 'none' }, { adapter });
    assert.equal(looked, false);
    assert.deepEqual(adapter.calls[0].change, { sprintId: null });
  });

  it('a lookup failure (e.g. no permission) is reported and writes nothing', async () => {
    const adapter = fakeAdapter();
    adapter.listOpenSprints = async () => { throw failure(403, 'no access'); };
    const { result, text } = await plan(KEYS, { sprint: 'Sprint 5' }, { adapter });
    assert.equal(result.ok, false);
    assert.match(text, /Cannot look up sprints: no access/);
    assert.equal(adapter.calls.length, 0);
  });
});

describe('runTicketPlanKeys — preview (no confirm)', () => {
  const previewDeps = (extra = {}) => ({ confirm: false, ...extra });

  it('writes nothing, says what it would do per ticket, and refuses with confirm-required', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 6, name: 'Sprint 6', state: 'active' }], team: { id: OTHER_TEAM, name: 'Other' } } } });
    const { result, text } = await plan(KEYS, { sprint: '5', team: TEAM }, previewDeps({ adapter }));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'confirm-required');
    assert.equal(adapter.calls.length, 0);
    assert.match(text, /Would set the sprint to "Sprint 5" \(id 5, future\) and set the team to 36885b3c-1bf0-4f85-a357-c5b858c31de4 on 2 tickets/);
    assert.match(text, /PROJ-1\s+Task\s+sprint: Sprint 6 → Sprint 5; team: Other → 36885b3c/);
    assert.match(text, /PROJ-2\s+Task\s+sprint: none → Sprint 5; team: none → 36885b3c/);
  });

  it('CLI wording asks for --confirm; MCP wording asks for confirm: true', async () => {
    assert.match((await plan(KEYS, { sprint: '5' }, previewDeps())).text, /--confirm/);
    const mcp = (await plan(KEYS, { sprint: '5' }, previewDeps({ cliHints: false }))).text;
    assert.match(mcp, /confirm: true/);
    assert.doesNotMatch(mcp, /--confirm/);
  });

  it('a ticket that needs only one aspect changed shows only that aspect', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: '5', team: TEAM }, previewDeps({ adapter }));
    assert.match(text, /PROJ-1\s+Task\s+team: none → 36885b3c/);
    assert.doesNotMatch(text, /PROJ-1[^\n]*sprint:/);
  });

  it('lists every sprint the write replaces, closed ones marked, so history loss is visible', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 7, name: 'Old Sprint', state: 'closed' }, { id: 6, name: 'Sprint 6', state: 'active' }] } } });
    const { text, deps } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
    assert.match(text, /PROJ-1\s+Task\s+sprint: Sprint 6, Old Sprint \(closed\) → Sprint 5/);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('marks a ticket that holds only closed sprints, instead of calling it "none"', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 7, name: 'Old Sprint', state: 'closed' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
    assert.match(text, /sprint: Old Sprint \(closed\) → Sprint 5/);
    assert.doesNotMatch(text, /sprint: none/);
  });

  it('cleans a closed sprint name like any other tracker text', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 7, name: 'Old\u001b[31m Sprint', state: 'closed' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
    assert.doesNotMatch(text, /\u001b/);
    assert.match(text, /Old.* Sprint \(closed\) → Sprint 5/);
  });

  it('caps the closed history shown, keeps every open sprint, and counts the rest', async () => {
    const closed = Array.from({ length: 14 }, (_, i) => ({ id: 100 + i, name: `Old ${i}`, state: 'closed' }));
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [...closed, { id: 6, name: 'Sprint 6', state: 'active' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
    assert.match(text, /sprint: Sprint 6, Old 0 \(closed\).*Old 9 \(closed\), \+4 more closed → Sprint 5/);
    assert.doesNotMatch(text, /Old 10/);
  });

  for (const [count, suffix] of [[10, null], [11, '+1 more closed']]) {
    it(`closed history of exactly ${count} ${suffix ? 'adds the count' : 'adds no count'}`, async () => {
      const closed = Array.from({ length: count }, (_, i) => ({ id: 100 + i, name: `Old ${i}`, state: 'closed' }));
      const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: closed } } });
      const { text } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
      assert.match(text, /Old 9 \(closed\)/);
      if (suffix) assert.match(text, /\+1 more closed → Sprint 5/);
      else assert.doesNotMatch(text, /more closed/);
    });
  }

  it('shortens a very long closed sprint name before the (closed) marker', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 7, name: 'L'.repeat(100), state: 'closed' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
    assert.match(text, /…? \(closed\) → Sprint 5/);
    assert.doesNotMatch(text, /L{70}/);
  });

  it('names a sprint with a blank name by its id', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 7, name: '', state: 'closed' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
    assert.match(text, /sprint: #7 \(closed\) → Sprint 5/);
  });

  it('clearing a ticket that holds only closed sprints stays "already in place" — nothing is replaced', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 7, name: 'Old Sprint', state: 'closed' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: 'none' }, previewDeps({ adapter }));
    assert.match(text, /Nothing to change: 1 ticket already matches\./);
  });

  it('describes clears as "clear", not as an id', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }], team: { id: TEAM, name: 'Platform' } } } });
    const { text } = await plan(['PROJ-1'], { sprint: 'none', team: 'none' }, previewDeps({ adapter }));
    assert.match(text, /Would clear the sprint and clear the team on 1 ticket/);
    assert.match(text, /sprint: Sprint 5 → none; team: Platform → none/);
  });

  it('warns that moving tickets into an active sprint changes its committed scope', async () => {
    const { text } = await plan(KEYS, { sprint: '6' }, previewDeps());
    assert.match(text, /Warning: sprint "Sprint 6" is active — adding tickets changes its committed scope\./);
  });

  it('does not warn for a future sprint', async () => {
    assert.doesNotMatch((await plan(KEYS, { sprint: '5' }, previewDeps())).text, /Warning/);
  });

  it('marks a ticket that already matches as skipped', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }] } } });
    const { text } = await plan(KEYS, { sprint: '5' }, previewDeps({ adapter }));
    assert.match(text, /PROJ-1\s+Task\s+already in place — skipped/);
  });

  it('shows only the aspects that were asked for', async () => {
    const { text } = await plan(KEYS, { team: TEAM }, previewDeps());
    assert.doesNotMatch(text, /sprint:/);
    assert.match(text, /team: none → 36885b3c/);
  });

  it('says nothing needs changing, without a preview, when every ticket already matches', async () => {
    const same = { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }], team: { id: TEAM, name: 'Platform' } };
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': same, 'PROJ-2': same } });
    const { result, text } = await plan(KEYS, { sprint: '5', team: TEAM }, previewDeps({ adapter }));
    assert.equal(result.ok, true);
    assert.match(text, /Nothing to change: 2 tickets already match\./);
    assert.deepEqual(result.results.map(r => r.status), ['already', 'already']);
  });

  it('uses the singular verb for a single ticket that already matches', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }] } } });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, previewDeps({ adapter }));
    assert.match(text, /Nothing to change: 1 ticket already matches\./);
  });

  it('confirm must be the boolean true — a truthy string writes nothing', async () => {
    const adapter = fakeAdapter();
    const { result } = await plan(KEYS, { sprint: '5' }, { adapter, confirm: 'true' });
    assert.equal(result.reason, 'confirm-required');
    assert.equal(adapter.calls.length, 0);
  });
});

describe('runTicketPlanKeys — one site per call', () => {
  const bySite = (map) => (key) => ({ baseUrl: map[key.split('-')[0]] });

  it('refuses tickets that resolve to different Jira sites, and writes nothing', async () => {
    const { result, text, deps } = await plan(['ACME-1', 'BETA-9'], { sprint: '5' }, { resolveConnectionFn: bySite({ ACME: 'https://acme.atlassian.net', BETA: 'https://beta.atlassian.net' }) });
    assert.equal(result.ok, false);
    assert.match(text, /different Jira sites: ACME, BETA/);
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('allows several projects on the same site', async () => {
    const { result } = await plan(['ACME-1', 'BETA-9'], { sprint: '5' }, { resolveConnectionFn: bySite({ ACME: 'https://x.atlassian.net', BETA: 'https://x.atlassian.net' }) });
    assert.equal(result.ok, true);
  });

  it('resolves each project prefix once', async () => {
    let calls = 0;
    await plan(['ACME-1', 'ACME-2', 'ACME-3'], { sprint: '5' }, { resolveConnectionFn: () => { calls++; return { baseUrl: 'https://x' }; } });
    assert.ok(calls <= 2, `resolved ${calls} times`);
  });
});

describe('runTicketPlanKeys — the active-sprint warning also shows on the write path', () => {
  it('prints it before writing, so a --confirm run or an agent still sees it', async () => {
    const { text, deps } = await plan(KEYS, { sprint: '6' });
    assert.match(text, /Warning: sprint "Sprint 6" is active — adding tickets changes its committed scope\./);
    assert.equal(deps._adapter.calls.length, 2);
  });
});

describe('runTicketPlanKeys — what counts as already in place', () => {
  const run = (ticket, spec) => plan(['PROJ-1'], spec, { adapter: fakeAdapter({ tickets: { 'PROJ-1': ticket } }) });

  it('a closed sprint in the history does not count as a sprint', async () => {
    const { result, deps } = await run({ sprints: [{ id: 7, name: 'Old Sprint', state: 'closed' }] }, { sprint: 'none' });
    assert.equal(result.results[0].status, 'already');
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('a ticket in the wanted sprint and another open one is not in place — the field must hold only the wanted sprint', async () => {
    const { deps } = await run({ sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }, { id: 6, name: 'Sprint 6', state: 'active' }] }, { sprint: '5' });
    assert.deepEqual(deps._adapter.calls[0].change, { sprintId: 5 });
  });

  it('sends only the aspect that differs', async () => {
    const { deps } = await run({ sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }] }, { sprint: '5', team: TEAM });
    assert.deepEqual(deps._adapter.calls[0].change, { teamId: TEAM });
  });

  it('compares team ids ignoring case', async () => {
    const { result } = await run({ team: { id: TEAM.toUpperCase(), name: 'P' } }, { team: TEAM });
    assert.equal(result.results[0].status, 'already');
  });

  it('team none on a ticket with no team is in place', async () => {
    assert.equal((await run({}, { team: 'none' })).result.results[0].status, 'already');
  });
});

describe('runTicketPlanKeys — writing', () => {
  it('writes sprint and team in one change per ticket, reads each back, and reports success', async () => {
    const { result, deps, text } = await plan(KEYS, { sprint: '5', team: TEAM });
    assert.equal(result.ok, true);
    assert.deepEqual(deps._adapter.calls, [
      { key: 'PROJ-1', change: { sprintId: 5, teamId: TEAM } },
      { key: 'PROJ-2', change: { sprintId: 5, teamId: TEAM } },
    ]);
    assert.deepEqual(result.results.map(r => r.status), ['set', 'set']);
    assert.match(text, /✔.*PROJ-1.*sprint "Sprint 5", team "Team 3688"/);
    assert.match(text, /Updated 2 of 2 tickets\./);
  });

  it('shows the cleared state read back from the tracker', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }], team: { id: TEAM, name: 'Platform' } } } });
    const { result, text } = await plan(['PROJ-1'], { sprint: 'none', team: 'none' }, { adapter });
    assert.equal(result.ok, true);
    assert.match(text, /PROJ-1.*sprint none, team none/);
  });

  it('skips the tickets already in place and says so in the summary', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 5, name: 'Sprint 5', state: 'future' }] } } });
    const { result, text } = await plan(KEYS, { sprint: '5' }, { adapter });
    assert.deepEqual(adapter.calls.map(c => c.key), ['PROJ-2']);
    assert.deepEqual(result.results.map(r => r.status), ['already', 'set']);
    assert.match(text, /Updated 1 of 1 tickets\./);
    assert.match(text, /Already in place: PROJ-1\./);
  });

  it('a failure on one ticket is reported and the batch carries on', async () => {
    const adapter = fakeAdapter({
      setPlan: async (key, change, t) => {
        if (key === 'PROJ-1') throw failure(400, 'Sprint cannot be set on this issue type');
        t.sprints = [{ id: change.sprintId, name: 'Sprint 5', state: 'future' }];
        return { executed: true };
      },
    });
    const { result, text } = await plan(KEYS, { sprint: '5' }, { adapter });
    assert.equal(result.ok, false);
    assert.deepEqual(result.results.map(r => r.status), ['failed', 'set']);
    assert.match(text, /Failed to write to PROJ-1: Sprint cannot be set on this issue type/);
    assert.match(text, /Retry only: PROJ-1\./);
  });

  it('a rate limit stops the batch and marks the rest skipped', async () => {
    const adapter = fakeAdapter({ setPlan: async () => { throw Object.assign(failure(429), { rateLimit: { retryAfterSeconds: 30 } }); } });
    const { result, text } = await plan(['PROJ-1', 'PROJ-2', 'PROJ-3'], { sprint: '5' }, { adapter });
    assert.equal(adapter.calls.length, 1);
    assert.deepEqual(result.results.map(r => r.status), ['failed', 'skipped', 'skipped']);
    assert.match(text, /PROJ-2 not attempted — the batch stopped after a tracker rate limit/);
    assert.match(text, /Retry only: PROJ-1, PROJ-2, PROJ-3\./);
  });

  it('a 401 stops the batch', async () => {
    const adapter = fakeAdapter({ setPlan: async () => { throw failure(401); } });
    const { result } = await plan(KEYS, { sprint: '5' }, { adapter });
    assert.equal(adapter.calls.length, 1);
    assert.equal(result.results[1].status, 'skipped');
  });

  it('a 403 on one ticket does not stop the others', async () => {
    const adapter = fakeAdapter({ setPlan: async (key, change, t) => { if (key === 'PROJ-1') throw failure(403); t.sprints = [{ id: 5, name: 'Sprint 5', state: 'future' }]; return { executed: true }; } });
    const { result } = await plan(KEYS, { sprint: '5' }, { adapter });
    assert.deepEqual(result.results.map(r => r.status), ['failed', 'set']);
  });

  it('a tracker that does not execute the write is a failure, not a success', async () => {
    const adapter = fakeAdapter({ setPlan: async () => ({ executed: false, reason: 'no-sprint-field' }) });
    const { result, text } = await plan(['PROJ-1'], { sprint: '5' }, { adapter });
    assert.equal(result.results[0].status, 'failed');
    assert.match(text, /Not updated on PROJ-1 — no-sprint-field/);
  });

  it('a blank-named open sprint is shown by id in the unverified message', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 9, name: '', state: 'future' }] } }, setPlan: async () => ({ executed: true }) });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, { adapter });
    assert.match(text, /the tracker shows sprint "#9" \(expected/);
  });

  it('a write the tracker did not store is reported unverified, not set', async () => {
    const adapter = fakeAdapter({ setPlan: async () => ({ executed: true }) });
    const { result, text } = await plan(['PROJ-1'], { sprint: '5' }, { adapter });
    assert.equal(result.ok, false);
    assert.equal(result.results[0].status, 'unverified');
    assert.match(text, /PROJ-1 was written, but the tracker shows sprint none \(expected sprint "Sprint 5"\)\. Check it in the tracker\./);
    assert.match(text, /Written but not confirmed — check in the tracker: PROJ-1\./);
  });

  it('a failed read-back is reported unverified', async () => {
    const adapter = fakeAdapter();
    const original = adapter.getPlanInfo;
    let reads = 0;
    adapter.getPlanInfo = async (key) => { if (++reads > 1) throw failure(503, 'down'); return original(key); };
    const { result, text } = await plan(['PROJ-1'], { sprint: '5' }, { adapter });
    assert.equal(result.results[0].status, 'unverified');
    assert.match(text, /PROJ-1 was written, but reading it back failed: down/);
  });

  it('records an audit entry per written ticket, with what it replaced', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 6, name: 'Sprint 6', state: 'active' }], team: { id: OTHER_TEAM, name: 'Other' } } } });
    const { deps } = await plan(['PROJ-1'], { sprint: '5', team: TEAM }, { adapter });
    assert.deepEqual(deps._audits, [{
      ticketKey: 'PROJ-1',
      action: 'plan',
      actor: 'ralph',
      tracker: 'jira',
      detail: { sprintId: 5, previousSprintIds: [6], teamId: TEAM, previousTeamId: OTHER_TEAM, source: 'cli' },
    }]);
  });

  it('logs every sprint the ticket was in, closed ones included, so a write can be traced back', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { sprints: [{ id: 7, name: 'Old Sprint', state: 'closed' }, { id: 6, name: 'Sprint 6', state: 'active' }] } } });
    const { deps } = await plan(['PROJ-1'], { sprint: '5' }, { adapter });
    assert.deepEqual(deps._audits[0].detail.previousSprintIds, [7, 6]);
  });

  it('records source mcp for an MCP call', async () => {
    const { deps } = await plan(['PROJ-1'], { sprint: '5' }, { cliHints: false });
    assert.equal(deps._audits[0].detail.source, 'mcp');
  });

  it('an audit failure after a landed write is reported but never turns the write into a failure', async () => {
    const { result, text } = await plan(['PROJ-1'], { sprint: '5' }, { logActionFn: () => { throw new Error('disk full'); } });
    assert.equal(result.results[0].status, 'set');
    assert.match(text, /PROJ-1 updated, but the local audit record failed: disk full/);
  });

  it('writes nothing for a ticket that is not in the pending set', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { team: { id: TEAM, name: 'P' } } } });
    await plan(['PROJ-1'], { team: TEAM }, { adapter });
    assert.equal(adapter.calls.length, 0);
  });
});

describe('runTicketPlanKeys — tracker text is untrusted', () => {
  const EVIL = 'Sprint\u001b[31m 5‮\u0007\nforged line';

  it('strips control and direction characters from sprint names in the preview', async () => {
    const catalog = [{ id: 5, name: EVIL, state: 'future', boardId: 1 }];
    const { text } = await plan(KEYS, { sprint: '5' }, { adapter: fakeAdapter({ catalog }), confirm: false });
    assert.doesNotMatch(text, /[\u001b‮\u0007]/);
    assert.doesNotMatch(text, /\nforged line/);
  });

  it('strips them from the names read back after a write', async () => {
    const catalog = [{ id: 5, name: EVIL, state: 'future', boardId: 1 }];
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, { adapter: fakeAdapter({ catalog }) });
    assert.doesNotMatch(text, /[\u001b‮\u0007]/);
  });

  it('strips them from team names and error messages', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': { team: { id: TEAM, name: 'T\u001b]0;pwn\u0007eam' } } }, setPlan: async () => { throw failure(400, 'bad\u001b[2J\nstuff'); } });
    const { text } = await plan(['PROJ-1'], { team: OTHER_TEAM }, { adapter });
    assert.doesNotMatch(text, /[\u001b\u0007]/);
  });

  it('a read error with control characters is cleaned', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': failure(500, 'oops\u001b[31m\nred') } });
    const { text } = await plan(['PROJ-1'], { sprint: '5' }, { adapter });
    assert.doesNotMatch(text, /\u001b/);
  });
});

describe('runTicketPlan — the CLI parser', () => {
  const run = async (args, overrides) => {
    const deps = baseDeps(overrides);
    const result = await runTicketPlan(args, deps);
    return { result, deps, text: deps.stream.text() };
  };

  it('prints usage when no ticket is given', async () => {
    const { result, text } = await run(['--sprint=5']);
    assert.equal(result.ok, false);
    assert.match(text, /Usage: ticketlens plan KEY/);
  });

  it('plans the keys with the sprint and team flags and the confirm flag', async () => {
    const { result, deps } = await run(['PROJ-1', 'PROJ-2', '--sprint=5', `--team=${TEAM}`, '--confirm']);
    assert.equal(result.ok, true);
    assert.equal(deps._adapter.calls.length, 2);
  });

  it('without --confirm it previews and writes nothing', async () => {
    const { result, deps } = await run(['PROJ-1', '--sprint=5'], { confirm: undefined });
    assert.equal(result.reason, 'confirm-required');
    assert.equal(deps._adapter.calls.length, 0);
  });

  it('keeps a sprint name with spaces and an equals sign intact', async () => {
    const catalog = [{ id: 5, name: 'Q4 = Launch', state: 'future', boardId: 1 }];
    const { result } = await run(['PROJ-1', '--sprint=Q4 = Launch', '--confirm'], { adapter: fakeAdapter({ catalog }) });
    assert.equal(result.ok, true);
  });

  it('passes --profile to the connection lookup', async () => {
    let seen;
    await run(['PROJ-1', '--sprint=5', '--profile=work', '--confirm'], { resolveConnectionFn: (key, opts) => { seen = opts.profileName; return { baseUrl: 'https://x' }; } });
    assert.equal(seen, 'work');
  });

  for (const [label, args, pattern] of [
    ['an unknown flag', ['PROJ-1', '--sprint=5', '--bogus=1'], /Unknown option --bogus/],
    ['a value flag without a value', ['PROJ-1', '--sprint'], /Unknown option --sprint \(use --sprint=VALUE\)/],
    ['an empty value', ['PROJ-1', '--sprint='], /--sprint needs a value/],
    ['a repeated flag', ['PROJ-1', '--sprint=5', '--sprint=6'], /--sprint was given more than once/],
    ['a repeated team flag', ['PROJ-1', `--team=${TEAM}`, `--team=${OTHER_TEAM}`], /--team was given more than once/],
  ]) {
    it(`${label}: refused with usage, nothing resolved`, async () => {
      let resolves = 0;
      const { result, text } = await run(args, { resolveConnectionFn: () => { resolves++; return { baseUrl: 'x' }; } });
      assert.equal(result.ok, false);
      assert.match(text, pattern);
      assert.match(text, /Usage:/);
      assert.equal(resolves, 0);
    });
  }

  it('a key that looks like a flag is never treated as a ticket', async () => {
    const { text } = await run(['--confirm', '--sprint=5']);
    assert.match(text, /Usage:/);
  });
});
