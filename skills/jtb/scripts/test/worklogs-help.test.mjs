import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { printHelp, printWorklogsHelp, printTimesheetHelp, printMcpHelp } from '../lib/help.mjs';

function captureHelp(fn) {
  let out = '';
  fn({ stream: { write: (s) => { out += s; } } });
  return out;
}

describe('ticketlens worklogs help (backlog #75)', () => {
  it('lists worklogs in the main help as a Free, Jira-only read, next to the Pro worklog write', () => {
    const out = captureHelp(printHelp);
    const read = out.split('\n').find((l) => /ticketlens\S* worklogs\b/.test(l.replace(/\u001b\[[0-9;]*m/g, '')));
    assert.ok(read, 'main help must list "ticketlens worklogs"');
    assert.match(read, /Jira only/);
    assert.doesNotMatch(read, /\[Pro\]/);
    assert.match(out, /worklog \S*<KEY=DURATION/);
  });

  it('says what it shows, that it is read-only and Free, and Jira only', () => {
    const out = captureHelp(printWorklogsHelp);
    assert.match(out, /read-only/i);
    assert.match(out, /Free/);
    assert.match(out, /Jira only/i);
    assert.match(out, /GitHub and Linear/);
  });

  it('documents the range flags, the 20-ticket cap, and the restricted-entries caveat', () => {
    const out = captureHelp(printWorklogsHelp);
    assert.match(out, /--from/);
    assert.match(out, /--to/);
    assert.match(out, /YYYY-MM-DD/);
    assert.match(out, /20/);
    assert.match(out, /restricted/i);
    assert.match(out, /--profile/);
  });

  it('gives an example', () => {
    assert.match(captureHelp(printWorklogsHelp), /\$\S* ticketlens worklogs PROJ-/);
  });

  it('lists ticket_worklogs in the MCP help as read-only and Free', () => {
    const out = captureHelp(printMcpHelp);
    assert.match(out, /ticket_worklogs.*read-only/s);
    assert.match(out, /ticket_worklogs[^;]*Free/s);
  });
});

describe('ticketlens timesheet help (backlog #75)', () => {
  it('lists timesheet in the main help as Jira only, with the Team-gated --user', () => {
    const out = captureHelp(printHelp);
    const line = out.split('\n').find((l) => /ticketlens\S* timesheet\b/.test(l.replace(/\u001b\[[0-9;]*m/g, '')));
    assert.ok(line, 'main help must list "ticketlens timesheet"');
    assert.match(line, /Jira only/);
    assert.doesNotMatch(line, /\[Pro\]/);
  });

  it('says your own is Free and --user needs Team, like triage --assignee', () => {
    const out = captureHelp(printTimesheetHelp);
    assert.match(out, /Free/);
    assert.match(out, /--user[^\n]*Team/);
    assert.match(out, /read-only/i);
    assert.match(out, /Jira only/i);
  });

  it('documents the default range, the day cap, and that an unknown name is not an error in Jira', () => {
    const out = captureHelp(printTimesheetHelp);
    assert.match(out, /Monday/);
    assert.match(out, /31 days/);
    assert.match(out, /unknown name|spelling/i);
    assert.match(out, /--from/);
    assert.match(out, /--to/);
  });

  it('gives examples for your own and for another person', () => {
    const out = captureHelp(printTimesheetHelp);
    assert.match(out, /\$\S* ticketlens timesheet\n/);
    assert.match(out, /ticketlens timesheet [^\n]*--user=/);
  });

  it('lists ticket_timesheet in the MCP help as read-only, with user Team-gated', () => {
    const out = captureHelp(printMcpHelp);
    assert.match(out, /ticket_timesheet.*read-only/s);
    assert.match(out, /ticket_timesheet[^;]*Team/s);
  });
});
