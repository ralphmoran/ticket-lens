/**
 * One rule for text from outside: no control characters and no invisible
 * characters reach the terminal or an AI, at any place that shows it.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sanitizeUntrustedText, sanitizeUntrustedBlock } from '../lib/ansi.mjs';
import { formatCollisions } from '../lib/collision-reporter.mjs';
import { runCollisions } from '../lib/run-collisions.mjs';
import { resolveTemplate } from '../lib/template-resolver.mjs';
import { summarize } from '../lib/summarizer.mjs';
import { runIssueTypes } from '../lib/run-issue-types.mjs';
import { runTicketTransition, runTicketTransitionList, runTicketLink, runTicketLinkList, runTicketAssign, runTicketUpdate } from '../lib/ticket-command.mjs';
import { runProfilesSetTeam } from '../lib/profile-set-team.mjs';
import { testCloudKey, listCloudKeys } from '../lib/cloud-keys.mjs';
import { run } from '../fetch-ticket.mjs';
import { saveTeams, loadTeams } from '../lib/profile-resolver.mjs';
import { checkTeamMembershipUpdate } from '../lib/sync.mjs';
import { applyTeamConfigOnLogin, checkTeamJiraConfigUpdate } from '../lib/team-jira-sync.mjs';
import { readSummaryCache } from '../lib/brief-cache.mjs';
import { commandDeps, issueTypeOpts, mcpCall, jsonFetch } from './helpers/text-cleaning-fixtures.mjs';

// ESC, a direction override, a tag character, a line separator, a C1 control.
const ODD = 'a\x1b[2Jb\u202Ec\u{E0041}d\u2028e\x9Bf';
const AS_NAME = 'a[2Jbcdef';
const AS_LINE = 'a[2Jbcd ef';
const AS_BLOCK = 'a[2Jbcd\u2028ef'; // multi-line text keeps its line breaks
const HIDDEN = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200B\u202A-\u202E\u{E0000}-\u{E007F}]/u;

function assertClean(out, expected) {
  assert.doesNotMatch(out, HIDDEN);
  assert.ok(out.includes(expected), `expected ${JSON.stringify(expected)} in ${JSON.stringify(out)}`);
}

async function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'tl-clean-'));
  try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const saveToken = (dir) => writeFileSync(join(dir, 'cli-token.json'), JSON.stringify({ token: 'tl_' + 't'.repeat(40) }), { mode: 0o600 });

describe('the shared sanitizers', () => {
  test('a name loses control, separator and invisible characters', () => {
    assert.equal(sanitizeUntrustedText(ODD), AS_NAME);
    assert.equal(sanitizeUntrustedText('x\u200By\uFEFF\u2029z'), 'xyz');
  });

  test('joiners between letters stay, and cleaning twice equals once', () => {
    assert.equal(sanitizeUntrustedText('می\u200Cخوام'), 'می\u200Cخوام');
    const once = sanitizeUntrustedText('a\x01\u200D\u200Db\u200D\u{E0041}c');
    assert.equal(sanitizeUntrustedText(once), once);
  });

  test('a block keeps newlines and tabs', () => {
    assert.equal(sanitizeUntrustedBlock(`1\n\t${ODD}\r\n2`), `1\n\t${AS_BLOCK}\n2`);
    assert.equal(sanitizeUntrustedBlock(undefined), '');
  });
});

describe('collisions', () => {
  const collision = { your_branch: ODD, your_tickets: [ODD], teammate: ODD, their_branch: ODD, their_tickets: [ODD], shared_files: [ODD] };

  test('every field is clean as text', () => {
    const out = formatCollisions([collision], { plain: true });
    assertClean(out, AS_NAME);
    assert.equal(out.split(AS_NAME).length - 1, 6);
  });

  test('every field is clean as JSON', () => {
    const out = formatCollisions([collision], { json: true });
    assertClean(out, AS_NAME);
    assert.equal(JSON.parse(out)[0].shared_files[0], AS_NAME);
  });

  test('the server message is clean', async () => {
    let out = '';
    await runCollisions([], { readCliTokenFn: () => 't', fetcher: jsonFetch({ collisions: [], message: ODD }), print: (s) => { out += s; }, warn: () => {} });
    assertClean(out, AS_NAME);
  });
});

describe('server replies', () => {
  test('template slugs', async () => {
    await assert.rejects(resolveTemplate('nope', { token: 't', fetcher: jsonFetch([{ slug: ODD }]) }), (err) => {
      assertClean(err.message, `Available templates: ${AS_NAME}.\n`);
      return true;
    });
  });

  test('a summary', async () => {
    assertClean(await summarize({ brief: 'b', mode: 'cloud', cliToken: 't', fetcher: jsonFetch({ summary: ODD }) }), AS_BLOCK);
  });

  test('cloud key replies and errors', async () => {
    const config = (fetcher) => ({ cliToken: 't', fetcher, apiBase: 'https://api.test' });
    const [provider] = await listCloudKeys(config(jsonFetch({ providers: [{ provider: ODD, masked_key: ODD }] })));
    assert.deepEqual(provider, { provider: AS_BLOCK, masked_key: AS_BLOCK });
    let call = 0;
    const fetcher = async () => ({ ok: true, json: async () => (call++ ? { ok: false, error: ODD, response: ODD } : { providers: [{ id: 1, provider: 'groq' }] }) });
    assert.deepEqual(await testCloudKey(config(fetcher), 'groq'), { ok: false, error: AS_BLOCK, response: AS_BLOCK });
    await assert.rejects(listCloudKeys(config(jsonFetch({ error: ODD }, false, 500))), { message: AS_LINE });
  });

  test('transition and link option names', async () => {
    const a = commandDeps({ transition: async () => ({ executed: false, reason: ODD, options: [{ name: ODD }] }) });
    await runTicketTransition(['PROJ-1', '--target=Bogus', '--confirm'], a);
    assertClean(a.output(), `Not transitioned — ${AS_NAME}. Valid options: ${AS_NAME}.`);
    const b = commandDeps({ linkTo: async () => ({ executed: false, reason: ODD, options: [ODD] }) });
    await runTicketLink(['PROJ-1', 'PROJ-2', '--type=Bogus', '--confirm'], b);
    assertClean(b.output(), `Not linked — ${AS_NAME}. Valid options: ${AS_NAME}.`);
  });
});

describe('error messages', () => {
  for (const [name, args] of [['one project', ['--project=BAD']], ['all projects', []]]) {
    test(`issue types, ${name}`, async () => {
      const { opts, warned } = issueTypeOpts(ODD);
      await runIssueTypes(args, opts);
      process.exitCode = 0;
      assertClean(warned(), `Could not fetch issue types: ${AS_LINE}\n`);
    });
  }

  test('MCP triage and protocol errors', async () => {
    const fail = async () => { throw new Error(ODD); };
    const triage = await mcpCall('triage', { runTriageFn: fail });
    assert.equal(triage.result.content[0].text, AS_LINE);
    const doctor = await mcpCall('doctor', { runDoctorFn: fail });
    assert.equal(doctor.error.message, `Internal error: ${AS_LINE}`);
  });

  for (const flag of ['--summarize', '--handoff']) {
    test(`fetch ${flag} failure`, () => withDir(async (configDir) => {
      const errors = [];
      const ticket = { key: 'ABC-1', fields: { summary: 's', status: { name: 'Open' } } };
      await run(['ABC-1', flag, '--plain', '--no-cache', '--no-attachments', '--depth=0'], {
        env: { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'x' },
        configDir,
        fetcher: jsonFetch(ticket),
        credentials: {},
        isLicensed: () => true,
        print: () => {},
        printErr: () => {},
        onError: (msg) => errors.push(msg),
        summarizer: async () => { throw new Error(ODD); },
      });
      process.exitCode = 0;
      assertClean(errors.join('\n'), AS_LINE);
    }));
  }
});

describe('team names from the server', () => {
  test('saved teams keep clean name and role', () => withDir((dir) => {
    saveTeams([{ id: 1, name: ODD, role: ODD }], dir);
    assert.deepEqual(loadTeams(dir), [{ id: 1, name: AS_NAME, role: AS_NAME }]);
  }));

  test('the membership banner and cache are clean', () => withDir(async (configDir) => {
    saveToken(configDir);
    const result = await checkTeamMembershipUpdate({ configDir, fetcher: jsonFetch({ tier: 'team', teams: [{ id: 1, name: ODD, role: ODD }] }) });
    assertClean(result.banner, AS_NAME);
    assert.deepEqual(loadTeams(configDir), [{ id: 1, name: AS_NAME, role: AS_NAME }]);
  }));

  const login = (configDir, group_name) => {
    saveToken(configDir);
    return applyTeamConfigOnLogin({ configDir, fetcher: jsonFetch({ group_name, jira_base_url: 'https://acme.atlassian.net', auth_type: 'cloud' }) });
  };

  test('a team profile is stored under a clean name', () => withDir(async (dir) => {
    const result = await login(dir, ODD);
    assert.equal(result.groupName, AS_NAME);
    assert.ok(Object.hasOwn(JSON.parse(readFileSync(join(dir, 'profiles.json'), 'utf8')).profiles, AS_NAME));
  }));

  test('a reserved name is refused after cleaning', () => withDir(async (dir) => {
    assert.deepEqual(await login(dir, '__pro\u200Bto__'), { ok: false, error: 'invalid-group-name' });
  }));
});

describe('text cached by an earlier version', () => {
  test('a stored summary is clean when read', () => withDir((dir) => {
    mkdirSync(join(dir, 'cache', 'default', 'ABC-1'), { recursive: true });
    writeFileSync(join(dir, 'cache', 'default', 'ABC-1', 'brief.json'), JSON.stringify({ summary: `1\n${ODD}` }));
    assert.equal(readSummaryCache('ABC-1', 'default', dir), `1\n${AS_BLOCK}`);
  }));

  test('stored teams are clean when read', () => withDir((dir) => {
    writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ profiles: {}, teams: [{ id: 1, name: ODD, role: ODD }] }));
    assert.deepEqual(loadTeams(dir), [{ id: 1, name: AS_NAME, role: AS_NAME }]);
  }));
});

describe('names listed from the tracker', () => {
  test('transitions, and the status reached', async () => {
    const list = commandDeps({ getTransitions: async () => [{ id: '1', name: ODD }] });
    await runTicketTransitionList(['PROJ-1'], list);
    assertClean(list.output(), AS_NAME);
    const done = commandDeps({ transition: async () => ({ executed: true, to: ODD }) });
    await runTicketTransition(['PROJ-1', '--target=Done', '--confirm'], done);
    assertClean(done.output(), `"${AS_NAME}"`);
  });

  test('link types', async () => {
    const list = commandDeps({ getLinkTypes: async () => [{ name: ODD, outward: ODD }, ODD] });
    await runTicketLinkList(['PROJ-1', 'PROJ-2'], list);
    assertClean(list.output(), `${AS_NAME} — PROJ-1 ${AS_NAME} PROJ-2`);
  });

  const person = { displayName: ODD, accountId: ODD };
  for (const [name, args, adapter] of [
    ['to self', ['--to=me', '--confirm'], { assignToSelf: async () => ({ assignee: ODD }) }],
    ['several matches', ['--to=a'], { searchAssignableUsers: async () => [person, person] }],
    ['one match', ['--to=a'], { searchAssignableUsers: async () => [person] }],
    ['confirmed', ['--to=a', '--confirm'], { searchAssignableUsers: async () => [person], assignToUser: async () => {} }],
  ]) {
    test(`assignee names, ${name}`, async () => {
      const deps = commandDeps(adapter, { resolveConnectionFn: () => ({ baseUrl: 'https://jira.example.com', profileName: 'p' }) });
      await runTicketAssign(['PROJ-1', ...args], deps);
      assertClean(deps.output(), AS_NAME);
    });
  }

  test('allowed values of a field that was not found', async () => {
    const deps = commandDeps({ updateFields: async () => ({ applied: {}, errors: { priority: { reason: 'not-found', options: [ODD] } } }) });
    await runTicketUpdate(['PROJ-1', '--priority=x', '--confirm'], deps);
    assertClean(deps.output(), `priority (not found: ${AS_NAME})`);
  });
});

describe('team names that change when cleaned', () => {
  const reply = (extra) => jsonFetch({ group_name: 'Ops \u2699\uFE0F', jira_base_url: 'https://acme.atlassian.net', auth_type: 'cloud', ...extra });

  test('an existing profile keeps its name, so its credentials stay linked', () => withDir(async (configDir) => {
    saveToken(configDir);
    writeFileSync(join(configDir, 'profiles.json'), JSON.stringify({ profiles: { 'Ops \u2699\uFE0F': { baseUrl: 'https://acme.atlassian.net' } } }));
    writeFileSync(join(configDir, 'team-jira-meta.json'), JSON.stringify({ group_name: 'Ops \u2699\uFE0F' }));
    await applyTeamConfigOnLogin({ configDir, fetcher: reply() });
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(configDir, 'profiles.json'), 'utf8')).profiles), ['Ops \u2699\uFE0F']);
  }));

  test('the update banner is clean', () => withDir(async (configDir) => {
    saveToken(configDir);
    const result = await checkTeamJiraConfigUpdate({ configDir, fetcher: reply({ updated_at: ODD }) });
    assertClean(result.banner, AS_NAME);
  }));

  test('set-team accepts the name as typed', async () => {
    let out = '';
    let chosen;
    await runProfilesSetTeam('work', 'Ops \u2699\uFE0F', {
      stream: { write: (s) => { out += s; } },
      loadProfilesFn: () => ({ profiles: { work: {} } }),
      loadTeamsFn: () => [{ id: 4, name: 'Ops \u2699', role: 'member' }],
      saveProfileRecallTeamIdFn: (_profile, id) => { chosen = id; },
    });
    assert.equal(chosen, 4, out);
  });
});

describe('a reply that is not JSON', () => {
  test('the cloud key error quotes no raw bytes', async () => {
    const fetcher = async () => new Response(ODD.slice(0, 6), { status: 200 });
    await assert.rejects(listCloudKeys({ cliToken: 't', fetcher, apiBase: 'https://api.test' }), (err) => {
      assert.doesNotMatch(err.message, HIDDEN);
      return true;
    });
  });
});

describe('cleaned names never choose between two records', () => {
  const HOST = 'https://acme.atlassian.net';
  const profilesOf = (dir) => JSON.parse(readFileSync(join(dir, 'profiles.json'), 'utf8')).profiles;
  const seedProfiles = (dir, profiles) => writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ profiles }));
  const seedMeta = (dir, group_name) => writeFileSync(join(dir, 'team-jira-meta.json'), JSON.stringify({ group_name }));
  const sync = (configDir, group_name, fn = applyTeamConfigOnLogin, updated_at = 'now') => {
    saveToken(configDir);
    return fn({ configDir, fetcher: jsonFetch({ group_name, jira_base_url: HOST, auth_type: 'cloud', updated_at }) });
  };

  test('a personal profile that only looks like the team name is left alone', () => withDir(async (dir) => {
    seedProfiles(dir, { 'work\u200B': { baseUrl: 'https://mine.atlassian.net' } });
    await sync(dir, 'work');
    assert.equal(profilesOf(dir)['work\u200B'].baseUrl, 'https://mine.atlassian.net');
    assert.equal(profilesOf(dir).work.baseUrl, HOST);
  }));

  for (const [name, fn] of [['login', applyTeamConfigOnLogin], ['update check', checkTeamJiraConfigUpdate]]) {
    test(`the recorded team profile is reused on every ${name}`, () => withDir(async (dir) => {
      seedProfiles(dir, { 'Ops \u2699\uFE0F': { baseUrl: HOST } });
      seedMeta(dir, 'Ops \u2699\uFE0F');
      for (const stamp of ['one', 'two']) await sync(dir, 'Ops \u2699\uFE0F', fn, stamp);
      assert.deepEqual(Object.keys(profilesOf(dir)), ['Ops \u2699\uFE0F']);
    }));

    test(`a team name that cleans to a personal profile name is kept apart on ${name}`, () => withDir(async (dir) => {
      seedProfiles(dir, { work: { baseUrl: 'https://mine.atlassian.net' } });
      for (const stamp of ['one', 'two']) await sync(dir, 'work\u200B', fn, stamp);
      assert.equal(profilesOf(dir).work.baseUrl, 'https://mine.atlassian.net');
      assert.deepEqual(Object.keys(profilesOf(dir)), ['work', 'work (team)']);
    }));
  }

  test('a suffix on a name at the cap is still reported', () => withDir(async (dir) => {
    seedProfiles(dir, { ['a'.repeat(99)]: { baseUrl: 'https://mine.atlassian.net' } });
    assert.equal((await sync(dir, `\u200B${'a'.repeat(99)}`)).groupName, `${'a'.repeat(99)} (team)`);
  }));

  test('profiles that already carry the suffix are left alone', () => withDir(async (dir) => {
    const mine = { baseUrl: 'https://mine.atlassian.net' };
    seedProfiles(dir, { work: mine, 'work (team)': mine, 'work (team 2)': mine });
    await sync(dir, 'work\u200B', applyTeamConfigOnLogin, 'one');
    await sync(dir, 'work\u200B', checkTeamJiraConfigUpdate, 'two');
    const profiles = profilesOf(dir);
    assert.deepEqual(Object.keys(profiles), ['work', 'work (team)', 'work (team 2)', 'work (team 3)']);
    for (const key of ['work', 'work (team)', 'work (team 2)']) assert.equal(profiles[key].baseUrl, mine.baseUrl);
  }));

  test('a long name that ends in a space after the cap is reused', () => withDir(async (dir) => {
    const name = `\u200B${'a'.repeat(99)} tail`;
    await sync(dir, name, applyTeamConfigOnLogin, 'one');
    await sync(dir, name, checkTeamJiraConfigUpdate, 'two');
    assert.equal(Object.keys(profilesOf(dir)).length, 1);
  }));

  test('the login result names the profile that was written', () => withDir(async (dir) => {
    seedProfiles(dir, { work: { baseUrl: 'https://mine.atlassian.net' } });
    assert.equal((await sync(dir, 'work\u200B')).groupName, 'work (team)');
  }));

  for (const [label, serverName] of [['', 'Ops \u2699\uFE0F'], [' longer than the cap', `\u200B${'a'.repeat(120)}`]]) {
    test(`a profile stored under the exact server name${label} is reused`, () => withDir(async (dir) => {
      const key = serverName.slice(0, 100);
      seedProfiles(dir, { [key]: { baseUrl: HOST } });
      await sync(dir, serverName);
      assert.deepEqual(Object.keys(profilesOf(dir)), [key]);
    }));
  }

  test('the recorded team profile wins over a personal one with the clean name', () => withDir(async (dir) => {
    seedProfiles(dir, { 'Ops \u2699': { baseUrl: 'https://mine.atlassian.net' }, 'Ops \u2699\uFE0F': { baseUrl: HOST } });
    seedMeta(dir, 'Ops \u2699\uFE0F');
    await sync(dir, 'Ops \u2699\uFE0F');
    assert.equal(profilesOf(dir)['Ops \u2699'].baseUrl, 'https://mine.atlassian.net');
  }));

  const twins = [{ id: 1, name: 'Ops\u200B', role: 'member' }, { id: 2, name: 'Ops', role: 'manager' }];
  const setTeam = async (dir, teamName, opts = {}) => {
    saveTeams(opts.teams ?? twins, dir);
    const seen = { out: '', chosen: null };
    await runProfilesSetTeam('work', teamName, {
      configDir: dir,
      stream: { isTTY: opts.isTTY, write: (s) => { seen.out += s; } },
      loadProfilesFn: () => ({ profiles: { work: {} } }),
      saveProfileRecallTeamIdFn: (_profile, id) => { seen.chosen = id; },
      promptSelectFn: opts.pick,
    });
    process.exitCode = 0;
    return seen;
  };

  test('a typed name matching two teams is refused and lists both', () => withDir(async (dir) => {
    const { chosen, out } = await setTeam(dir, 'Ops');
    assert.equal(chosen, null);
    assert.match(out, /matches 2 teams/);
    assert.match(out, /member, id 1/);
    assert.match(out, /manager, id 2/);
  }));

  test('team ids are printed clean', () => withDir(async (dir) => {
    const teams = [{ id: '1\x1b[2J', name: 'Ops', role: 'member' }, { id: 2, name: 'Ops', role: 'member' }];
    const { out } = await setTeam(dir, 'Ops', { teams });
    assert.doesNotMatch(out, /\x1b\[2J/);
    assert.match(out, /in a terminal/);
  }));

  test('the list and the picker show ids for teams sharing a name', () => withDir(async (dir) => {
    assert.match((await setTeam(dir, undefined)).out, /Ops \(manager, id 2\)/);
    let items;
    const { chosen } = await setTeam(dir, undefined, { isTTY: true, pick: async (list) => { items = list; return 1; } });
    assert.deepEqual(items.map((i) => i.sublabel), ['member, id 1', 'manager, id 2']);
    assert.equal(chosen, 2);
  }));
});
