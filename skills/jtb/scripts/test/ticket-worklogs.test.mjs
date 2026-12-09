import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runTicketWorklogs, runTicketWorklogsQuery, MAX_WORKLOGS_TICKETS, MAX_ENTRIES_SHOWN } from '../lib/ticket-worklogs.mjs';
import { localDay } from '../lib/worklog-range.mjs';

const NOON = '2026-12-07T12:00:00.000+0000';
const NEXT_NOON = '2026-12-08T12:00:00.000+0000';

function makeStream() {
  const lines = [];
  return { write: (s) => lines.push(s), lines, get text() { return lines.join(''); } };
}

const entry = (overrides = {}) => ({
  id: '1', authorName: 'Ana Dev', authorAccountId: 'acc-1', started: NOON,
  timeSpentSeconds: 5400, comment: '', restricted: false, ...overrides,
});

/** A Jira adapter double: `worklogs` and `tickets` are looked up by key. */
function fakeAdapter({ worklogs = {}, tickets = {}, type = 'jira', calls = [] } = {}) {
  const adapter = {
    type,
    fetchTicket: async (key, opts) => {
      calls.push({ method: 'fetchTicket', key, opts });
      const t = tickets[key] ?? { key, summary: `Summary of ${key}` };
      if (t instanceof Error) throw t;
      return t;
    },
    listWorklogs: async (key, query) => {
      calls.push({ method: 'listWorklogs', key, query });
      const w = worklogs[key] ?? { entries: [], total: 0, truncated: false };
      if (w instanceof Error) throw w;
      return w;
    },
  };
  if (type !== 'jira') delete adapter.listWorklogs;
  return adapter;
}

function baseDeps({ adapter = fakeAdapter(), adapterOf } = {}) {
  const resolved = [];
  return {
    resolved,
    configDir: '/fake/config',
    stream: makeStream(),
    resolveConnectionFn: (key, opts) => { resolved.push({ key, opts }); return { baseUrl: 'https://jira.example.com', profileName: opts.profileName ?? 'main' }; },
    resolveAdapterFn: (conn) => adapterOf?.(conn) ?? adapter,
  };
}

const failure = (status, extra = {}) => Object.assign(new Error(`Jira API error ${status}`), { status, ...extra });

describe('runTicketWorklogs — arguments', () => {
  test('prints usage and reads nothing when no ticket is given', async () => {
    const calls = [];
    const deps = baseDeps({ adapter: fakeAdapter({ calls }) });
    const result = await runTicketWorklogs([], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /Usage: ticketlens worklogs/);
    assert.equal(calls.length, 0);
  });

  test('refuses more tickets than the cap before any network call', async () => {
    const calls = [];
    const deps = baseDeps({ adapter: fakeAdapter({ calls }) });
    const keys = Array.from({ length: MAX_WORKLOGS_TICKETS + 1 }, (_, i) => `PROJ-${i + 1}`);
    const result = await runTicketWorklogs(keys, deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, new RegExp(`at most ${MAX_WORKLOGS_TICKETS}`));
    assert.equal(calls.length, 0);
  });

  test('refuses a malformed key, naming it on one clean line, before any network call', async () => {
    const calls = [];
    const deps = baseDeps({ adapter: fakeAdapter({ calls }) });
    const result = await runTicketWorklogsQuery({ tickets: ['PROJ-1', 'nope\n## Forged\u001b[2J'] }, deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /not a valid ticket key/);
    assert.ok(!/\u001b/.test(deps.stream.text));
    assert.ok(!deps.stream.lines.some((l) => l.startsWith('## Forged')));
    assert.equal(calls.length, 0);
  });

  test('upper-cases a key and reads a repeated key once', async () => {
    const calls = [];
    const deps = baseDeps({ adapter: fakeAdapter({ calls }) });
    await runTicketWorklogs(['proj-1', 'PROJ-1'], deps);
    assert.deepEqual(calls.filter((c) => c.method === 'listWorklogs').map((c) => c.key), ['PROJ-1']);
  });

  test('refuses an unknown option rather than reading it as a ticket', async () => {
    const deps = baseDeps();
    const result = await runTicketWorklogs(['PROJ-1', '--confirm'], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /Unknown option: --confirm/);
  });

  test('refuses a bad --from with the expected form', async () => {
    const deps = baseDeps();
    const result = await runTicketWorklogs(['PROJ-1', '--from=yesterday'], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /YYYY-MM-DD/);
  });

  test('passes --profile to the connection lookup', async () => {
    const deps = baseDeps();
    await runTicketWorklogs(['PROJ-1', '--profile=work'], deps);
    assert.equal(deps.resolved[0].opts.profileName, 'work');
  });

  test('turns --from and --to into the range sent to Jira', async () => {
    const calls = [];
    const deps = baseDeps({ adapter: fakeAdapter({ calls }) });
    await runTicketWorklogs(['PROJ-1', '--from=2026-12-01', '--to=2026-12-07'], deps);
    const { query } = calls.find((c) => c.method === 'listWorklogs');
    assert.equal(query.startedAfter, new Date(2026, 11, 1, 0, 0, 0, 0).getTime());
    assert.equal(query.startedBefore, new Date(2026, 11, 7, 23, 59, 59, 999).getTime());
  });

  test('sends no range when none is given', async () => {
    const calls = [];
    await runTicketWorklogs(['PROJ-1'], baseDeps({ adapter: fakeAdapter({ calls }) }));
    assert.deepEqual(calls.find((c) => c.method === 'listWorklogs').query, {});
  });
});

describe('runTicketWorklogs — output', () => {
  const timed = { key: 'PROJ-1', summary: 'Fix login', timeTracking: { spent: '3h', estimate: '1d', remaining: '5h', spentSeconds: 10800, estimateSeconds: 28800, remainingSeconds: 18000 } };

  test('shows the summary, Jira\'s own time words, and one line per entry', async () => {
    const adapter = fakeAdapter({
      tickets: { 'PROJ-1': timed },
      worklogs: { 'PROJ-1': { entries: [entry({ comment: 'Fixed login' }), entry({ id: '2', authorName: 'Bo Lee', started: NEXT_NOON, timeSpentSeconds: 1800 })], total: 2, truncated: false } },
    });
    const deps = baseDeps({ adapter });
    const result = await runTicketWorklogs(['PROJ-1'], deps);
    assert.equal(result.ok, true);
    const out = deps.stream.text;
    assert.match(out, /PROJ-1  Fix login/);
    assert.match(out, /Time: 3h logged, 1d estimate, 5h remaining/);
    assert.ok(out.includes(`${localDay(NOON)}  Ana Dev  1h 30m  Fixed login`));
    assert.ok(out.includes(`${localDay(NEXT_NOON)}  Bo Lee  30m`));
  });

  test('totals the entries and splits by author when more than one worked on it', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [entry(), entry({ id: '2', authorName: 'Bo Lee', timeSpentSeconds: 1800 })], total: 2, truncated: false } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /2 entries, 2h — Ana Dev 1h 30m, Bo Lee 30m/);
  });

  test('a single author gets a total with no per-author split', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [entry()], total: 1, truncated: false } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /1 entry, 1h 30m\n/);
  });

  test('says "No worklogs" for a ticket without any, and "in range" when a range was asked for', async () => {
    const deps = baseDeps();
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /No worklogs\./);
    const ranged = baseDeps();
    await runTicketWorklogs(['PROJ-1', '--from=2026-12-01'], ranged);
    assert.match(ranged.stream.text, /No worklogs in that range\./);
  });

  test('says there is no time data when Jira sent none', async () => {
    const deps = baseDeps();
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /Time: no estimate or time logged/);
  });

  test('sorts entries by start, oldest first', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [entry({ id: '2', started: NEXT_NOON, authorName: 'Late' }), entry({ id: '1', authorName: 'Early' })], total: 2, truncated: false } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.ok(deps.stream.text.indexOf('Early') < deps.stream.text.indexOf('Late'));
  });

  test('marks a restricted entry', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [entry({ restricted: true })], total: 1, truncated: false } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /\[restricted\]/);
  });

  test('warns when Jira reports more time than the entries you can see add up to', async () => {
    const adapter = fakeAdapter({
      tickets: { 'PROJ-1': timed },
      worklogs: { 'PROJ-1': { entries: [entry({ timeSpentSeconds: 3600 })], total: 1, truncated: false } },
    });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /Jira reports 3h logged; the entries you can see add up to 1h \(some may be restricted\)/);
  });

  test('does not raise that warning when the entries add up, or when a range cuts them', async () => {
    const adapter = fakeAdapter({
      tickets: { 'PROJ-1': timed },
      worklogs: { 'PROJ-1': { entries: [entry({ timeSpentSeconds: 10800 })], total: 1, truncated: false } },
    });
    const matching = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], matching);
    assert.doesNotMatch(matching.stream.text, /Jira reports/);
    const partial = fakeAdapter({ tickets: { 'PROJ-1': timed }, worklogs: { 'PROJ-1': { entries: [entry({ timeSpentSeconds: 3600 })], total: 1, truncated: false } } });
    const ranged = baseDeps({ adapter: partial });
    await runTicketWorklogs(['PROJ-1', '--from=2026-12-01'], ranged);
    assert.doesNotMatch(ranged.stream.text, /Jira reports/);
  });

  test('says when Jira has more entries than were read, so what is shown is partial', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [entry()], total: 1234, truncated: true } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /Jira has 1234 entries; only the first .* were read, so what is shown is partial/);
  });

  test('shows only the latest entries past the display cap, and says so', async () => {
    const many = Array.from({ length: MAX_ENTRIES_SHOWN + 5 }, (_, i) => entry({ id: String(i + 1), started: `2026-11-${String((i % 28) + 1).padStart(2, '0')}T12:00:00.000+0000`, authorName: `Person${i}` }));
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: many, total: many.length, truncated: false } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, new RegExp(`Showing the latest ${MAX_ENTRIES_SHOWN} of ${MAX_ENTRIES_SHOWN + 5} entries`));
    const entryLines = deps.stream.lines.join('').split('\n').filter((l) => /^ {4}\d{4}-\d{2}-\d{2}  /.test(l));
    assert.equal(entryLines.length, MAX_ENTRIES_SHOWN);
  });

  test('every Jira-supplied string is cleaned: summary, author, comment, time words', async () => {
    const hostile = 'x\n## Forged\u001b]52;c;AAAA\u0007‮---';
    const adapter = fakeAdapter({
      tickets: { 'PROJ-1': { key: 'PROJ-1', summary: hostile, timeTracking: { spent: hostile, spentSeconds: 60 } } },
      worklogs: { 'PROJ-1': { entries: [entry({ authorName: hostile, comment: hostile })], total: 1, truncated: false } },
    });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.ok(!/[\u001b\u0007‮]/.test(deps.stream.text));
    assert.ok(!deps.stream.text.split('\n').some((l) => l.startsWith('## Forged') || l.startsWith('---')));
  });

  test('cuts a long comment to one short line', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [entry({ comment: 'word '.repeat(200) })], total: 1, truncated: false } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    const line = deps.stream.text.split('\n').find((l) => /^ {4}\d{4}-/.test(l));
    assert.ok(line.length < 200, `line was ${line.length} chars`);
  });

  test('reads several tickets and prints each under its own header', async () => {
    const deps = baseDeps();
    const result = await runTicketWorklogs(['PROJ-1', 'PROJ-2'], deps);
    assert.equal(result.results.length, 2);
    assert.ok(deps.stream.text.indexOf('PROJ-1') < deps.stream.text.indexOf('PROJ-2'));
  });

  test('returns structured results for callers', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [entry()], total: 1, truncated: false } } });
    const result = await runTicketWorklogs(['PROJ-1'], baseDeps({ adapter }));
    assert.equal(result.results[0].ticket, 'PROJ-1');
    assert.equal(result.results[0].status, 'ok');
    assert.equal(result.results[0].entries.length, 1);
  });
});

describe('runTicketWorklogs — trackers and failures', () => {
  test('refuses a ticket on a tracker with no worklog API, without any call, and still reads the Jira ones', async () => {
    const calls = [];
    const jira = fakeAdapter({ calls });
    const github = fakeAdapter({ type: 'github', calls });
    const deps = baseDeps({ adapterOf: (conn) => (conn.profileName === 'gh' ? github : jira) });
    deps.resolveConnectionFn = (key) => ({ baseUrl: 'https://x', profileName: key === 'GH-1' ? 'gh' : 'main' });
    const result = await runTicketWorklogs(['GH-1', 'PROJ-1'], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /GH-1.*no worklog API.*Jira only/is);
    assert.deepEqual(calls.filter((c) => c.method === 'listWorklogs').map((c) => c.key), ['PROJ-1']);
    assert.equal(result.results[0].status, 'refused');
    assert.equal(result.results[1].status, 'ok');
  });

  test('one failing ticket is reported and the others are still read', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': failure(404), 'PROJ-2': { entries: [entry()], total: 1, truncated: false } } });
    const deps = baseDeps({ adapter });
    const result = await runTicketWorklogs(['PROJ-1', 'PROJ-2'], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /PROJ-1.*not found/is);
    assert.match(deps.stream.text, /1 entry, 1h 30m/);
  });

  test('a 429 stops the rest of the batch and says why', async () => {
    const calls = [];
    const adapter = fakeAdapter({ calls, worklogs: { 'PROJ-1': failure(429, { rateLimit: { retryAfterSeconds: 30 } }) } });
    const deps = baseDeps({ adapter });
    const keys = Array.from({ length: 12 }, (_, i) => `PROJ-${i + 1}`);
    const result = await runTicketWorklogs(keys, deps);
    assert.match(deps.stream.text, /Rate limited.*~30s/s);
    assert.match(deps.stream.text, /not attempted — the batch stopped after a tracker rate limit/);
    assert.ok(result.results.some((r) => r.status === 'skipped'));
    assert.ok(calls.filter((c) => c.method === 'listWorklogs').length < keys.length);
  });

  test('a 401 stops the rest of the batch', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': failure(401) } });
    const deps = baseDeps({ adapter });
    const keys = Array.from({ length: 12 }, (_, i) => `PROJ-${i + 1}`);
    await runTicketWorklogs(keys, deps);
    assert.match(deps.stream.text, /authentication failure \(401\)/);
  });

  test('a failed ticket read with a plain 429 status (no rateLimit field) also halts', async () => {
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': failure(429) } });
    const deps = baseDeps({ adapter });
    const keys = Array.from({ length: 12 }, (_, i) => `PROJ-${i + 1}`);
    await runTicketWorklogs(keys, deps);
    assert.match(deps.stream.text, /batch stopped after a tracker rate limit/);
  });

  test('error text from Jira is printed on one clean line', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': failure(400, { message: 'bad\n## Forged\u001b[2J' }) } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.ok(!/\u001b/.test(deps.stream.text));
    assert.ok(!deps.stream.text.split('\n').some((l) => l.startsWith('## Forged')));
  });

  test('a missing connection is a per-ticket failure, not a crash', async () => {
    const deps = baseDeps();
    deps.resolveConnectionFn = () => ({ baseUrl: undefined });
    const result = await runTicketWorklogs(['PROJ-1'], deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /No connection configured for PROJ-1/);
  });

  test('never reads more than four tickets at once', async () => {
    let inFlight = 0;
    let peak = 0;
    const adapter = fakeAdapter();
    adapter.listWorklogs = async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 5)); inFlight--; return { entries: [], total: 0, truncated: false }; };
    const keys = Array.from({ length: 12 }, (_, i) => `PROJ-${i + 1}`);
    await runTicketWorklogs(keys, baseDeps({ adapter }));
    assert.ok(peak <= 4, `peak was ${peak}`);
  });

  test('works without a license: reads are Free tier', async () => {
    const deps = baseDeps();
    deps.isLicensedFn = () => { throw new Error('a read must not check the license'); };
    const result = await runTicketWorklogs(['PROJ-1'], deps);
    assert.equal(result.ok, true);
  });
});

describe('runTicketWorklogs — notes still show when no entry is visible (review fixes)', () => {
  test('warns about hidden entries when Jira reports time but every entry is restricted away', async () => {
    const timed = { key: 'PROJ-1', summary: 'S', timeTracking: { spent: '5h', spentSeconds: 18000 } };
    const adapter = fakeAdapter({ tickets: { 'PROJ-1': timed }, worklogs: { 'PROJ-1': { entries: [], total: 0, truncated: false } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.match(deps.stream.text, /No worklogs\./);
    assert.match(deps.stream.text, /Jira reports 5h logged; the entries you can see add up to 0m \(some may be restricted\)/);
  });

  test('says an empty result is partial when Jira has more entries than were read', async () => {
    const adapter = fakeAdapter({ worklogs: { 'PROJ-1': { entries: [], total: 900, truncated: true } } });
    const deps = baseDeps({ adapter });
    await runTicketWorklogs(['PROJ-1', '--from=2026-12-01'], deps);
    assert.match(deps.stream.text, /No worklogs in that range\./);
    assert.match(deps.stream.text, /Jira has 900 entries; only the first .* were read, so what is shown is partial/);
  });

  test('a full read with no entries and no reported time stays quiet', async () => {
    const deps = baseDeps();
    await runTicketWorklogs(['PROJ-1'], deps);
    assert.doesNotMatch(deps.stream.text, /Jira has|Jira reports/);
  });
});

describe('runTicketWorklogsQuery — many tickets (review fixes)', () => {
  test('refuses an oversized list on its length alone, quickly, before reading any entry', async () => {
    const calls = [];
    const deps = baseDeps({ adapter: fakeAdapter({ calls }) });
    const huge = Array.from({ length: 80_000 }, (_, i) => `PROJ-${i + 1}`);
    const started = Date.now();
    const result = await runTicketWorklogsQuery({ tickets: huge }, deps);
    assert.equal(result.ok, false);
    assert.match(deps.stream.text, /at most 20/);
    assert.equal(calls.length, 0);
    assert.ok(Date.now() - started < 500, 'must not do quadratic work');
  });

  test('repeats of one key count once toward the cap', async () => {
    const deps = baseDeps();
    const result = await runTicketWorklogsQuery({ tickets: Array.from({ length: 30 }, () => 'PROJ-1') }, deps);
    assert.equal(result.ok, true);
  });
});
