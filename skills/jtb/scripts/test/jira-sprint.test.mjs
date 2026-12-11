import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTicket, fetchTicket, searchTickets } from '../lib/jira-client.mjs';

const SPRINT_SCHEMA = 'com.pyxis.greenhopper.jira:gh-sprint';
const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'tok' };

const sprintField = { type: 'array', custom: SPRINT_SCHEMA };
const userPicker = { type: 'array', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multiuserpicker' };

const issue = (fields, schema, extra = {}) => ({
  key: 'T-1',
  fields: { summary: 'Test', issuetype: { name: 'Task' }, status: { name: 'Open' }, ...fields },
  ...(schema === undefined ? {} : { schema }),
  ...extra,
});

/** The sprint a ticket shows when its only Sprint field is `customfield_12310921`. */
const sprintOf = (value) => normalizeTicket(issue({ customfield_12310921: value }, { customfield_12310921: sprintField })).sprint;

/** A sprint as Jira Server/DC sends it: Java toString text, keys in alphabetical order. */
const serverSprint = ({ name, state = 'ACTIVE', goal = '<null>', id = 1 }) =>
  'com.atlassian.greenhopper.service.sprint.Sprint@990fd93[activatedDate=2017-06-19T07:00:53.927Z,autoStartStop=false,'
  + `completeDate=<null>,endDate=2017-07-03T07:00:00.000Z,goal=${goal},id=${id},incompleteIssuesDestinationId=<null>,`
  + `name=${name},rapidViewId=182,sequence=${id},startDate=2017-06-19T07:00:53.927Z,state=${state},synced=false]`;

describe('Sprint field — found by schema', () => {
  it('finds the Sprint field at whatever id the site gave it', () => {
    assert.equal(sprintOf([{ id: 1, name: 'Sprint 7', state: 'active' }]), 'Sprint 7');
  });

  it('shows nothing for customfield_10020 when that field is not the Sprint field', () => {
    const raw = issue({ customfield_10020: [{ name: 'jsmith', displayName: 'J Smith' }] }, { customfield_10020: userPicker });
    assert.equal(normalizeTicket(raw).sprint, null);
  });

  it('merges two Sprint fields and prefers the active sprint', () => {
    const raw = issue(
      { customfield_1: [{ name: 'Active one', state: 'active' }], customfield_2: [{ name: 'Old one', state: 'closed' }] },
      { customfield_1: sprintField, customfield_2: sprintField },
    );
    assert.equal(normalizeTicket(raw).sprint, 'Active one');
  });

  it('shows no sprint on a site without a Sprint field', () => {
    assert.equal(normalizeTicket(issue({ customfield_10020: [{ name: 'x' }] }, {})).sprint, null);
  });

  it('shows no sprint when the response carries no schema', () => {
    assert.equal(normalizeTicket(issue({ customfield_10020: [{ name: 'x', state: 'active' }] })).sprint, null);
  });
});

describe('Sprint field — Server/DC string values', () => {
  it('reads an array of strings and prefers the active sprint', () => {
    const value = [serverSprint({ name: 'Sprint 2', state: 'ACTIVE', id: 2 }), serverSprint({ name: 'Sprint 1', state: 'CLOSED' })];
    assert.equal(sprintOf(value), 'Sprint 2');
  });

  it('falls back to the last sprint when none is active', () => {
    const value = [serverSprint({ name: 'Sprint 1', state: 'CLOSED' }), serverSprint({ name: 'Sprint 2', state: 'CLOSED', id: 2 })];
    assert.equal(sprintOf(value), 'Sprint 2');
  });

  it('keeps the real name when the goal text contains name=', () => {
    assert.equal(sprintOf([serverSprint({ name: 'Sprint 3', goal: 'rename the name=foo field, then,name=bar' })]), 'Sprint 3');
  });

  it('keeps commas, brackets and non-latin text in a name', () => {
    const name = 'Sprint 1, hardening [A] — été 🚀';
    assert.equal(sprintOf([serverSprint({ name })]), name);
  });

  it('reads a name that is the last key', () => {
    assert.equal(sprintOf(['x.Sprint@1[id=1,state=ACTIVE,name=Sprint 9]']), 'Sprint 9');
  });

  /** The older Server key order: `goal` comes after `name`, not before it. */
  const olderSprint = ({ name, state = 'ACTIVE', goal = '<null>', id = 1 }) =>
    `com.atlassian.greenhopper.service.sprint.Sprint@1b2c[id=${id},rapidViewId=41,state=${state},name=${name},goal=${goal},`
    + `startDate=2019-11-25T12:23:56.930Z,endDate=2019-12-09T12:23:00.000Z,completeDate=<null>,sequence=${id}]`;

  it('stops the name before the goal in the older key order', () => {
    for (const goal of ['Ship it', '', '<null>', 'see, name=x, startDate=later']) {
      assert.equal(sprintOf([olderSprint({ name: 'Sprint 1', goal })]), 'Sprint 1', `goal: ${goal}`);
    }
  });

  /** The key order seen on a real Server 8.11 site: `goal` is the last key, after `sequence`. */
  const goalLastSprint = ({ name, state = 'ACTIVE', goal = '', id = 1 }) =>
    `com.atlassian.greenhopper.service.sprint.Sprint@7a8b[id=${id},rapidViewId=5,state=${state},name=${name},`
    + `startDate=2030-01-07T09:00:00.000Z,endDate=2030-01-21T09:00:00.000Z,completeDate=<null>,activatedDate=2030-01-07T09:01:00.000Z,sequence=${id},goal=${goal}]`;

  it('reads a name followed by startDate with the goal as the last key', () => {
    const closed = goalLastSprint({ name: 'Alpha 1', state: 'CLOSED' });
    for (const goal of ['', '<null>', 'ship it, then name=x, startDate=later']) {
      const active = goalLastSprint({ name: 'Alpha 2, [B] — été', goal, id: 2 });
      assert.equal(sprintOf([closed, active]), 'Alpha 2, [B] — été', `goal: ${goal}`);
      assert.equal(sprintOf([active, closed]), 'Alpha 2, [B] — été', `goal: ${goal}`);
    }
  });

  it('falls back to the last sprint when none is active, goal last', () => {
    const value = [goalLastSprint({ name: 'Alpha 1', state: 'CLOSED' }), goalLastSprint({ name: 'Alpha 2', state: 'CLOSED', id: 2 })];
    assert.equal(sprintOf(value), 'Alpha 2');
  });

  it('does not mistake goal text for the sprint state', () => {
    const value = [serverSprint({ name: 'Sprint 1', state: 'CLOSED', goal: 'done,state=ACTIVE for now' }), serverSprint({ name: 'Sprint 2', state: 'CLOSED', id: 2 })];
    assert.equal(sprintOf(value), 'Sprint 2');
  });

  it('shows no sprint for a string that names none', () => {
    assert.equal(sprintOf(['not a sprint']), null);
  });
});

describe('Sprint field — unusual values', () => {
  it('skips empty items instead of failing the whole ticket', () => {
    assert.equal(sprintOf([null, { name: 'Sprint 2', state: 'active' }, undefined, {}]), 'Sprint 2');
  });
});

describe('Sprint field — a schema that names no real field', () => {
  it('invents no sprint from a schema key the ticket does not carry', () => {
    for (const id of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      assert.equal(normalizeTicket(issue({}, { [id]: sprintField })).sprint, null, id);
    }
  });
});

describe('Sprint field — what is requested', () => {
  const recordingFetcher = (urls, bodyFor) => async (url) => {
    urls.push(new URL(url));
    return { ok: true, json: async () => bodyFor(urls.length) };
  };

  const linkTo = (key) => ({ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key, fields: { summary: key } } });

  it('asks for the schema with the main ticket only, never with linked tickets', async () => {
    const urls = [];
    const bodyFor = (call) => (call === 1 ? { ...issue({ issuelinks: [linkTo('T-2')] }), key: 'T-1' } : { ...issue({}), key: 'T-2' });
    await fetchTicket('T-1', { env: ENV, depth: 1, fetcher: recordingFetcher(urls, bodyFor) });
    assert.deepEqual(urls.map(u => u.searchParams.get('expand')), ['schema', null]);
  });

  it('asks for the changelog and the schema in one expand', async () => {
    const urls = [];
    await fetchTicket('T-1', { env: ENV, depth: 0, expandChangelog: true, fetcher: recordingFetcher(urls, () => issue({})) });
    assert.deepEqual(urls[0].searchParams.getAll('expand'), ['changelog,schema']);
  });

  it('reads the Sprint from the same single request', async () => {
    const urls = [];
    const body = issue({ customfield_555: [serverSprint({ name: 'Sprint 4' })] }, { customfield_555: sprintField });
    const ticket = await fetchTicket('T-1', { env: ENV, depth: 0, fetcher: recordingFetcher(urls, () => body) });
    assert.equal(ticket.sprint, 'Sprint 4');
    assert.equal(urls.length, 1);
  });

  it('no longer asks a search for a fixed Sprint field', async () => {
    const urls = [];
    await searchTickets('project = T', { env: ENV, fetcher: recordingFetcher(urls, () => ({ issues: [] })) });
    assert.doesNotMatch(urls[0].searchParams.get('fields'), /customfield_/);
  });
});
