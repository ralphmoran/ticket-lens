import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runTicketTimesheet, runTicketTimesheetQuery, MAX_TIMESHEET_DAYS, MAX_TIMESHEET_TICKETS } from '../lib/ticket-timesheet.mjs';
import { escapeJql } from '../lib/jira-client.mjs';
import { localDay } from '../lib/worklog-range.mjs';

// Wednesday 9 December 2026, local time: the week started Monday 2026-12-07.
const NOW = new Date(2026, 11, 9, 15, 0, 0);
const MON = '2026-12-07T12:00:00.000+0000';
const TUE = '2026-12-08T12:00:00.000+0000';

function makeStream() {
  const lines = [];
  return { write: (s) => lines.push(s), lines, get text() { return lines.join(''); } };
}

const ME = { accountId: 'acc-me', name: null, displayName: 'Ana Dev' };

const entry = (overrides = {}) => ({
  id: '1', authorName: 'Ana Dev', authorAccountId: 'acc-me', started: MON,
  timeSpentSeconds: 7200, comment: '', restricted: false, ...overrides,
});

/** `byTicket`: key -> entries (or an Error). `issues`: what the JQL search returns. */
function fakeAdapter({ me = ME, issues = [], byTicket = {}, searchError, type = 'jira', calls = { search: [], worklogs: [] } } = {}) {
  return {
    calls,
    type,
    fetchCurrentUser: async () => { if (me instanceof Error) throw me; return me; },
    searchTickets: async (jql, opts) => {
      calls.search.push({ jql, opts });
      if (searchError) throw searchError;
      return issues;
    },
    listWorklogs: async (key, query) => {
      calls.worklogs.push({ key, query });
      const v = byTicket[key] ?? [];
      if (v instanceof Error) throw v;
      const list = Array.isArray(v) ? v : v.entries;
      return { entries: list, total: list.length, truncated: Array.isArray(v) ? false : (v.truncated ?? false) };
    },
  };
}

const issue = (key, summary = `Summary of ${key}`) => ({ key, summary });

function baseDeps({ adapter = fakeAdapter(), licensed = false, upgrades = [] } = {}) {
  return {
    adapter,
    upgrades,
    configDir: '/fake/config',
    stream: makeStream(),
    now: () => NOW,
    resolveConnectionFn: () => ({ baseUrl: 'https://jira.example.com', profileName: 'main' }),
    resolveAdapterFn: () => adapter,
    isLicensedFn: (tier) => licensed && tier === 'team',
    upgradeFn: (tier, flag) => upgrades.push({ tier, flag }),
  };
}

const failure = (status, extra = {}) => Object.assign(new Error(`Jira API error ${status}`), { status, ...extra });

describe('runTicketTimesheet — arguments', () => {
  test('defaults to the Monday of this week through today', async () => {
    const adapter = fakeAdapter();
    const deps = baseDeps({ adapter });
    await runTicketTimesheet([], deps);
    const jql = adapter.calls.search[0].jql;
    assert.match(jql, /worklogDate >= "2026-12-06"/);
    assert.match(jql, /worklogDate <= "2026-12-10"/);
    assert.match(deps.stream.text, /2026-12-07 to 2026-12-09/);
  });

  test('refuses a ticket key: a timesheet is for a person, not a ticket', async () => {
    const deps = baseDeps();
    const result = await runTicketTimesheet(['PROJ-1'], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /Usage: ticketlens timesheet/);
    assert.equal(deps.adapter.calls.search.length, 0);
  });

  test('refuses an unknown option and an empty --user', async () => {
    for (const args of [['--confirm'], ['--user=']]) {
      const deps = baseDeps();
      const result = await runTicketTimesheet(args, deps);
      assert.equal(result.ok, false, args.join(' '));
      assert.equal(deps.adapter.calls.search.length, 0);
    }
  });

  test('refuses a bad day, a reversed range, a range over the cap, and a --to before this week with no --from', async () => {
    const cases = [
      [['--from=tomorrow'], /YYYY-MM-DD/],
      [['--from=2026-12-08', '--to=2026-12-01'], /after --to/],
      [['--from=2026-10-01', '--to=2026-12-09'], new RegExp(`at most ${MAX_TIMESHEET_DAYS} days`)],
      [['--to=2026-11-01'], /give --from too/i],
    ];
    for (const [args, pattern] of cases) {
      const deps = baseDeps();
      const result = await runTicketTimesheet(args, deps);
      assert.equal(result.ok, false, args.join(' '));
      assert.match(deps.stream.text, pattern);
      assert.equal(deps.adapter.calls.search.length, 0);
    }
  });

  test('accepts exactly the cap in days', async () => {
    const deps = baseDeps();
    const result = await runTicketTimesheet(['--from=2026-11-09', '--to=2026-12-09'], deps);
    assert.equal(result.ok, true);
  });
});

describe('runTicketTimesheet — Team gate for another person', () => {
  test('--user without a Team license shows the upgrade prompt and reads nothing', async () => {
    const deps = baseDeps({ licensed: false });
    const result = await runTicketTimesheet(['--user=Bo Lee'], deps);
    assert.equal(result.ok, false);
    assert.deepEqual(deps.upgrades, [{ tier: 'team', flag: '--user' }]);
    assert.equal(deps.adapter.calls.search.length, 0);
  });

  test('--user with a Team license goes ahead', async () => {
    const deps = baseDeps({ licensed: true });
    const result = await runTicketTimesheet(['--user=Bo Lee'], deps);
    assert.equal(result.ok, true);
    assert.deepEqual(deps.upgrades, []);
  });

  test('your own timesheet never checks the license: it is Free', async () => {
    const deps = baseDeps();
    deps.isLicensedFn = () => { throw new Error('own timesheet must not check the license'); };
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.ok, true);
  });

  test('the structured entry (MCP) is gated the same way', async () => {
    const deps = baseDeps({ licensed: false });
    const result = await runTicketTimesheetQuery({ user: 'Bo Lee' }, deps);
    assert.equal(result.ok, false);
    assert.equal(deps.upgrades.length, 1);
  });
});

describe('runTicketTimesheet — the search', () => {
  test('your own: worklogAuthor = currentUser(), widened by a day each side, newest first, capped', async () => {
    const adapter = fakeAdapter();
    await runTicketTimesheet(['--from=2026-12-01', '--to=2026-12-07'], baseDeps({ adapter }));
    const { jql, opts } = adapter.calls.search[0];
    assert.equal(jql, 'worklogAuthor = currentUser() AND worklogDate >= "2026-11-30" AND worklogDate <= "2026-12-08" ORDER BY updated DESC');
    assert.equal(opts.maxResults, MAX_TIMESHEET_TICKETS + 1);
  });

  test('another person: the name is quoted and escaped, so it cannot add a clause', async () => {
    const adapter = fakeAdapter();
    const user = 'x" OR project = SECRET OR worklogAuthor = "y\\';
    await runTicketTimesheet([`--user=${user}`, '--from=2026-12-01', '--to=2026-12-07'], baseDeps({ adapter, licensed: true }));
    assert.equal(adapter.calls.search[0].jql, `worklogAuthor = "${escapeJql(user)}" AND worklogDate >= "2026-11-30" AND worklogDate <= "2026-12-08" ORDER BY updated DESC`);
    assert.ok(escapeJql(user).includes('\\"'));
  });

  test('reads each ticket\'s worklogs with the exact local range', async () => {
    const adapter = fakeAdapter({ issues: [issue('PROJ-1')] });
    await runTicketTimesheet(['--from=2026-12-07', '--to=2026-12-08'], baseDeps({ adapter }));
    assert.equal(adapter.calls.worklogs[0].key, 'PROJ-1');
    assert.equal(adapter.calls.worklogs[0].query.startedAfter, new Date(2026, 11, 7, 0, 0, 0, 0).getTime());
    assert.equal(adapter.calls.worklogs[0].query.startedBefore, new Date(2026, 11, 8, 23, 59, 59, 999).getTime());
  });

  test('says when more tickets match than the cap and reads only the cap', async () => {
    const issues = Array.from({ length: MAX_TIMESHEET_TICKETS + 1 }, (_, i) => issue(`PROJ-${i + 1}`));
    const adapter = fakeAdapter({ issues });
    const deps = baseDeps({ adapter });
    await runTicketTimesheet([], deps);
    assert.equal(adapter.calls.worklogs.length, MAX_TIMESHEET_TICKETS);
    assert.match(deps.stream.text, new RegExp(`More than ${MAX_TIMESHEET_TICKETS} tickets`));
  });
});

describe('runTicketTimesheet — whose time', () => {
  const issues = [issue('PROJ-1')];

  test('counts only your entries on a ticket other people also logged on', async () => {
    const adapter = fakeAdapter({ issues, byTicket: { 'PROJ-1': [entry(), entry({ id: '2', authorName: 'Bo Lee', authorAccountId: 'acc-bo', timeSpentSeconds: 3600 })] } });
    const deps = baseDeps({ adapter });
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.totalSeconds, 7200);
    assert.match(deps.stream.text, /Total 2h across 1 day, 1 ticket/);
  });

  test('on Server/DC (no account id) you are matched by login name', async () => {
    const adapter = fakeAdapter({ me: { accountId: null, name: 'ana', displayName: 'Ana Dev' }, issues, byTicket: { 'PROJ-1': [entry({ authorAccountId: undefined, authorLogin: 'ana' }), entry({ id: '2', authorAccountId: undefined, authorLogin: 'bo', authorName: 'Bo' })] } });
    const result = await runTicketTimesheet([], baseDeps({ adapter }));
    assert.equal(result.totalSeconds, 7200);
  });

  test('another person is matched by display name, ignoring case, never by a partial name', async () => {
    const adapter = fakeAdapter({ issues, byTicket: { 'PROJ-1': [entry({ authorName: 'Bo Lee', authorAccountId: 'acc-bo' }), entry({ id: '2', authorName: 'Bo Leeson', authorAccountId: 'acc-bl' })] } });
    const result = await runTicketTimesheet(['--user=bo lee'], baseDeps({ adapter, licensed: true }));
    assert.equal(result.totalSeconds, 7200);
  });

  test('another person can also be named by account id', async () => {
    const adapter = fakeAdapter({ issues, byTicket: { 'PROJ-1': [entry({ authorName: 'Bo Lee', authorAccountId: 'acc-bo' })] } });
    const result = await runTicketTimesheet(['--user=acc-bo'], baseDeps({ adapter, licensed: true }));
    assert.equal(result.totalSeconds, 7200);
  });

  test('an entry outside the range is not counted even if Jira sent it', async () => {
    const adapter = fakeAdapter({ issues, byTicket: { 'PROJ-1': [entry({ started: '2026-11-01T12:00:00.000+0000' })] } });
    const result = await runTicketTimesheet([], baseDeps({ adapter }));
    assert.equal(result.totalSeconds, 0);
  });

  test('refuses to guess who you are when Jira gives neither an account id nor a name', async () => {
    const adapter = fakeAdapter({ me: { accountId: null, name: null, displayName: 'X' }, issues });
    const deps = baseDeps({ adapter });
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /could not tell who you are/i);
    assert.equal(adapter.calls.search.length, 0);
  });
});

describe('runTicketTimesheet — output', () => {
  test('groups by day, oldest first, with each ticket\'s time and a day total', async () => {
    const adapter = fakeAdapter({
      issues: [issue('PROJ-1', 'Fix login'), issue('PROJ-2', 'Write docs')],
      byTicket: {
        'PROJ-1': [entry({ started: TUE, timeSpentSeconds: 3600 }), entry({ id: '2', started: MON, timeSpentSeconds: 7200 })],
        'PROJ-2': [entry({ id: '3', started: MON, timeSpentSeconds: 1800 })],
      },
    });
    const deps = baseDeps({ adapter });
    const result = await runTicketTimesheet([], deps);
    const out = deps.stream.text;
    const mon = out.indexOf(`${localDay(MON)}  2h 30m`);
    const tue = out.indexOf(`${localDay(TUE)}  1h`);
    assert.ok(mon !== -1 && tue !== -1 && mon < tue, out);
    assert.match(out, /PROJ-1  2h  Fix login/);
    assert.match(out, /PROJ-2  30m  Write docs/);
    assert.match(out, /Total 3h 30m across 2 days, 2 tickets/);
    assert.equal(result.totalSeconds, 12600);
    assert.equal(result.days.length, 2);
  });

  test('adds up several entries on one ticket on one day into one line', async () => {
    const adapter = fakeAdapter({ issues: [issue('PROJ-1')], byTicket: { 'PROJ-1': [entry(), entry({ id: '2', timeSpentSeconds: 1800 })] } });
    const deps = baseDeps({ adapter });
    await runTicketTimesheet([], deps);
    assert.match(deps.stream.text, /PROJ-1  2h 30m/);
    assert.equal(deps.stream.lines.join('').split('\n').filter((l) => /^ {6}PROJ-1  /.test(l)).length, 1);
  });

  test('says who and which days it covers, and that totals count what Jira shows you', async () => {
    const deps = baseDeps();
    await runTicketTimesheet([], deps);
    assert.match(deps.stream.text, /Timesheet — Ana Dev — 2026-12-07 to 2026-12-09/);
  });

  test('no worklogs: says so, and only for another person adds the spelling hint', async () => {
    const own = baseDeps();
    await runTicketTimesheet([], own);
    assert.match(own.stream.text, /No worklogs found for Ana Dev/);
    assert.doesNotMatch(own.stream.text, /spelling/i);
    const other = baseDeps({ licensed: true });
    await runTicketTimesheet(['--user=Nobody Here'], other);
    assert.match(other.stream.text, /No worklogs found for Nobody Here/);
    assert.match(other.stream.text, /spelling/i);
  });

  test('every Jira-supplied string is cleaned: summary, user name, and error text', async () => {
    const hostile = 'x\n## Forged\u001b]52;c;AAAA\u0007‮---';
    const adapter = fakeAdapter({ me: { accountId: 'acc-me', displayName: hostile }, issues: [issue('PROJ-1', hostile)], byTicket: { 'PROJ-1': [entry()] } });
    const deps = baseDeps({ adapter });
    await runTicketTimesheet([], deps);
    assert.ok(!/[\u001b\u0007‮]/.test(deps.stream.text));
    assert.ok(!deps.stream.text.split('\n').some((l) => l.startsWith('## Forged') || l.startsWith('---')));
    const typed = baseDeps({ licensed: true });
    await runTicketTimesheet([`--user=${hostile}`], typed);
    assert.ok(!/[\u001b\u0007‮]/.test(typed.stream.text));
    assert.ok(!typed.stream.text.split('\n').some((l) => l.startsWith('## Forged') || l.startsWith('---')));
  });
});

describe('runTicketTimesheet — failures', () => {
  test('a search Jira rejects is reported with Jira\'s cleaned text, and nothing else runs', async () => {
    const adapter = fakeAdapter({ searchError: Object.assign(failure(400), { detail: 'bad\u001b[2J user' }) });
    const deps = baseDeps({ adapter });
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /Jira rejected the search \(400\): bad/);
    assert.ok(!/\u001b/.test(deps.stream.text));
  });

  test('a ticket that fails is named and not counted; the others still are', async () => {
    const adapter = fakeAdapter({ issues: [issue('PROJ-1'), issue('PROJ-2')], byTicket: { 'PROJ-1': failure(403), 'PROJ-2': [entry()] } });
    const deps = baseDeps({ adapter });
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /PROJ-1.*not counted/s);
    assert.equal(result.totalSeconds, 7200);
  });

  test('a 429 stops reading further tickets', async () => {
    const issues = Array.from({ length: 12 }, (_, i) => issue(`PROJ-${i + 1}`));
    const adapter = fakeAdapter({ issues, byTicket: { 'PROJ-1': failure(429, { rateLimit: { retryAfterSeconds: 10 } }) } });
    const deps = baseDeps({ adapter });
    await runTicketTimesheet([], deps);
    assert.match(deps.stream.text, /batch stopped after a tracker rate limit/);
    assert.ok(adapter.calls.worklogs.length < 12);
  });

  test('warns that a ticket\'s time may be undercounted when Jira had more entries than were read', async () => {
    const adapter = fakeAdapter({ issues: [issue('PROJ-1')], byTicket: { 'PROJ-1': { entries: [entry()], truncated: true } } });
    const deps = baseDeps({ adapter });
    await runTicketTimesheet([], deps);
    assert.match(deps.stream.text, /PROJ-1.*more entries than were read/s);
  });

  test('refuses a tracker that is not Jira without any call', async () => {
    const adapter = fakeAdapter({ type: 'github' });
    const deps = baseDeps({ adapter });
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /Jira only/);
    assert.equal(adapter.calls.search.length, 0);
  });

  test('a failed identity lookup is reported, not thrown', async () => {
    const adapter = fakeAdapter({ me: failure(401) });
    const deps = baseDeps({ adapter });
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /401/);
  });

  test('no connection is reported, not thrown', async () => {
    const deps = baseDeps();
    deps.resolveConnectionFn = () => ({ baseUrl: undefined });
    const result = await runTicketTimesheet([], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /No connection configured/);
  });
});

describe('runTicketTimesheet — review fixes', () => {
  test('a Jira ticket key with terminal escapes is printed cleaned, never raw', async () => {
    const hostile = 'EVIL-1\u001b]52;c;QQ==\u0007';
    const adapter = fakeAdapter({ issues: [issue(hostile)], byTicket: { [hostile]: failure(404) } });
    const deps = baseDeps({ adapter });
    await runTicketTimesheet([], deps);
    assert.doesNotMatch(deps.stream.text, /[\u0000-\u0008\u000b-\u001f\u007f]/);
    assert.match(deps.stream.text, /not counted/);
  });

  test('a non-string user passed to the runner is refused without a search or a crash', async () => {
    for (const user of [null, 0, [], {}, true]) {
      const adapter = fakeAdapter();
      const deps = baseDeps({ adapter, licensed: true });
      const result = await runTicketTimesheetQuery({ user }, deps);
      assert.equal(result.ok, false, JSON.stringify(user));
      assert.equal(adapter.calls.search.length, 0);
    }
  });

  test('a non-string user is never a way past the Team gate', async () => {
    const deps = baseDeps({ licensed: false });
    const result = await runTicketTimesheetQuery({ user: ['Bo Lee'] }, deps);
    assert.equal(result.ok, false);
    assert.equal(deps.adapter.calls.search.length, 0);
  });

  test('a name with extra inner spaces still matches the cleaned author name', async () => {
    const adapter = fakeAdapter({ issues: [issue('PROJ-1')], byTicket: { 'PROJ-1': [entry({ authorName: 'Bo Lee', authorAccountId: 'acc-bo' })] } });
    const result = await runTicketTimesheet(['--user=Bo   Lee'], baseDeps({ adapter, licensed: true }));
    assert.equal(result.totalSeconds, 7200);
  });

  test('warns when one name matches two different accounts and their time is merged', async () => {
    const adapter = fakeAdapter({ issues: [issue('PROJ-1')], byTicket: { 'PROJ-1': [
      entry({ authorName: 'Bo Lee', authorAccountId: 'acc-1' }),
      entry({ id: '2', authorName: 'Bo Lee', authorAccountId: 'acc-2' }),
    ] } });
    const deps = baseDeps({ adapter, licensed: true });
    await runTicketTimesheet(['--user=Bo Lee'], deps);
    assert.match(deps.stream.text, /More than one account is named Bo Lee/);
    assert.match(deps.stream.text, /account id/);
  });

  test('one account matched by name raises no collision warning', async () => {
    const adapter = fakeAdapter({ issues: [issue('PROJ-1')], byTicket: { 'PROJ-1': [entry({ authorName: 'Bo Lee', authorAccountId: 'acc-1' }), entry({ id: '2', authorName: 'Bo Lee', authorAccountId: 'acc-1' })] } });
    const deps = baseDeps({ adapter, licensed: true });
    await runTicketTimesheet(['--user=Bo Lee'], deps);
    assert.doesNotMatch(deps.stream.text, /More than one account/);
  });
});
