import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Content-presence checks against the published README.md — not behavioral
 * tests. These guard the 2026-08-01 audit's M-7/M-8/M-9/M-11 findings against
 * silent regression (badge creeping back, TOC deleted again, etc.).
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const README = readFileSync(join(__dirname, '..', '..', '..', '..', 'README.md'), 'utf8');

function section(headerText) {
  const start = README.indexOf(headerText);
  assert.ok(start !== -1, `expected to find "${headerText}" in README.md`);
  const end = README.indexOf('\n### ', start + 1);
  return end === -1 ? README.slice(start) : README.slice(start, end);
}

function proTierExampleBlock() {
  const sectionStart = README.indexOf('### Pro — $9/mo');
  assert.ok(sectionStart !== -1, 'expected the Pro tier section to still exist');
  const start = README.indexOf('```bash', sectionStart);
  assert.ok(start !== -1, 'expected a bash example block in the Pro tier section');
  const end = README.indexOf('```', start + 7);
  return README.slice(start, end);
}

describe('README — M-7 free commands are not mis-badged as Pro', () => {
  it('install-hooks is not badged [Pro] or described as requiring a license', () => {
    const installHooksLines = README.split('\n').filter((l) => l.includes('install-hooks'));
    assert.ok(installHooksLines.length > 0);
    for (const line of installHooksLines) {
      assert.doesNotMatch(line, /\[Pro\]/, `unexpected [Pro] badge: ${line}`);
    }
    assert.doesNotMatch(section('### Git Hook'), /Requires a Pro license/i);
  });

  it('ticketlens pr <TICKET-KEY> is not badged [Pro] or described as requiring a license', () => {
    const prLines = README.split('\n').filter((l) => /ticketlens pr </.test(l));
    assert.ok(prLines.length > 0);
    for (const line of prLines) {
      assert.doesNotMatch(line, /\[Pro\]/, `unexpected [Pro] badge: ${line}`);
    }
    assert.doesNotMatch(section('### PR Description'), /Requires a Pro license/i);
  });

  it('the Pro tier showcase\'s bash example no longer lists the free triage --stale flag', () => {
    assert.doesNotMatch(proTierExampleBlock(), /triage --stale/);
  });
});

const WRITE_BACK_HEADING = '### Comment, Transition, Assign, Duplicates, Link, Update, Create & Worklog';

describe('README — M-8 documents --attach for comment/create', () => {
  it('the write-back section mentions --attach', () => {
    assert.match(section(WRITE_BACK_HEADING), /--attach/);
  });
});

describe('README — worklog is documented (ROADMAP 56)', () => {
  it('the write-back section shows preview and --confirm examples and points at worklog --help', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /ticketlens worklog \S+=\S+ +#[^\n]*[Pp]review/);
    assert.match(body, /ticketlens worklog [^\n]*--confirm/);
    assert.match(body, /ticketlens worklog --help/);
  });

  it('states Jira-only, hours/minutes only, and the confirm-or-preview rule', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /no worklog API/i);
    assert.match(body, /hours and minutes only/i);
    assert.match(body, /Nothing is written without `--confirm`/);
  });

  it('the Contents TOC links to the renamed write-back heading', () => {
    assert.match(README, /\]\(#comment-transition-assign-duplicates-link-update-create--worklog\)/);
  });

  it('every command block that lists the write family also lists worklog --help or a worklog example', () => {
    assert.ok((README.match(/ticketlens worklog /g) ?? []).length >= 6, 'expected worklog in all three example blocks');
  });

  it('Recently shipped lists Worklog', () => {
    const start = README.indexOf('Recently shipped:');
    assert.notEqual(start, -1);
    // Whole list, not a fixed char window — a magic-number slice (previously
    // 600) breaks the instant a newer item is legitimately prepended above
    // Worklog, which isn't a real regression. `\n---` closes the Roadmap
    // section, same end-marker convention as this file's own section().
    const end = README.indexOf('\n---', start);
    assert.match(README.slice(start, end === -1 ? undefined : end), /\*\*Worklog\*\*/);
  });
});

describe('README — M-9 Contents TOC exists', () => {
  it('has a ## Contents section linking to Commands', () => {
    const start = README.indexOf('## Contents');
    assert.notEqual(start, -1, 'expected a ## Contents section');
    const end = README.indexOf('\n## ', start + 1);
    const toc = README.slice(start, end);
    assert.match(toc, /#commands/);
  });
});

describe('README — M-11 duplicates hedges both directions', () => {
  it('warns that an empty result is not a guaranteed absence, not just that matches can be imprecise', () => {
    const start = README.indexOf('`ticketlens duplicates` is read-only');
    assert.ok(start !== -1, 'expected the duplicates command prose to still exist');
    const prose = README.slice(start, start + 800);
    assert.match(prose, /miss|not a guarantee|not a confirmed absence/i);
  });
});

describe('README — parent is documented (backlog #70)', () => {
  it('the write-back section shows preview and --confirm examples, points at parent --help, and names Jira and Linear', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /ticketlens parent \S+ \S+ \S+ +#[^\n]*[Pp]review/);
    assert.match(body, /ticketlens parent [^\n]*--confirm/);
    assert.match(body, /ticketlens parent --help/);
    assert.match(body, /Jira and Linear/);
    assert.match(body, /sub-task/i);
  });

  it('names the ticket_parent MCP tool in the write-back summary and the MCP paragraph', () => {
    assert.match(section(WRITE_BACK_HEADING), /`ticket_parent`/);
    assert.match(README, /`ticket_parent`, and `ticket_plan` as native tools/);
  });

  it('every command block that lists the write family also lists a parent example', () => {
    assert.ok((README.match(/ticketlens parent /g) ?? []).length >= 6, 'expected parent in all three example blocks');
  });

  it('Recently shipped lists Parent', () => {
    const start = README.indexOf('Recently shipped:');
    assert.notEqual(start, -1);
    const end = README.indexOf('\n---', start);
    assert.match(README.slice(start, end === -1 ? undefined : end), /\*\*Parent\*\*/);
  });
});

describe('README — plan is documented (backlog #77)', () => {
  it('the write-back section shows preview and --confirm examples, points at plan --help, and names Jira Cloud and sub-tasks', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /ticketlens plan \S+ \S+ --sprint=\S+ +#[^\n]*[Pp]review/);
    assert.match(body, /ticketlens plan [^\n]*--confirm/);
    assert.match(body, /ticketlens plan --help/);
    assert.match(body, /Jira Cloud only/);
    assert.match(body, /sub-task/i);
  });

  it('names the ticket_plan MCP tool in the write-back summary and the MCP paragraph', () => {
    assert.match(section(WRITE_BACK_HEADING), /`ticket_plan`/);
    assert.match(README, /`ticket_parent`, and `ticket_plan` as native tools/);
  });

  it('every command block that lists the write family also lists a plan example', () => {
    assert.ok((README.match(/ticketlens plan /g) ?? []).length >= 6, 'expected plan in all three example blocks');
  });

  it('explains how to clear and that team names are not looked up', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /--sprint=none/);
    assert.match(body, /[Tt]eam names are not looked up/);
  });

  it('Recently shipped lists Plan', () => {
    const start = README.indexOf('Recently shipped:');
    assert.notEqual(start, -1);
    const end = README.indexOf('\n---', start);
    assert.match(README.slice(start, end === -1 ? undefined : end), /\*\*Plan\*\*/);
  });
});

describe('README — Epic Name is documented', () => {
  it('the write-back section shows --epic-name on create and update and explains the "unlabelled" symptom', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /ticketlens create [^\n]*--type="Epic"[^\n]*--epic-name=/);
    assert.match(body, /ticketlens update [^\n]*--epic-name=/);
    assert.match(body, /unlabelled-/);
    assert.match(body, /Epic Name/);
  });

  it('the All Examples block lists the Epic create and the epic-name update', () => {
    assert.ok((README.match(/--epic-name=/g) ?? []).length >= 4, 'expected --epic-name in the write-back and All Examples blocks');
  });
});

describe('README — reading worklogs and timesheets is documented (backlog #75)', () => {
  it('the write-back section shows worklogs and timesheet examples and points at both --help', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /ticketlens worklogs \S+ \S+ +#[^\n]*[Rr]ead/);
    assert.match(body, /ticketlens worklogs [^\n]*--from=/);
    assert.match(body, /ticketlens timesheet +#[^\n]*/);
    assert.match(body, /ticketlens timesheet [^\n]*--user=/);
    assert.match(body, /ticketlens worklogs --help/);
    assert.match(body, /ticketlens timesheet --help/);
  });

  it('says they are read-only and Free, that --user is Team, and Jira only', () => {
    const body = section(WRITE_BACK_HEADING);
    const worklogs = body.slice(body.indexOf('`ticketlens worklogs KEY'));
    assert.notEqual(body.indexOf('`ticketlens worklogs KEY'), -1, 'expected the worklogs paragraph');
    assert.match(worklogs, /read-only/i);
    assert.match(worklogs, /Free/);
    assert.match(worklogs, /Jira only/);
    assert.match(worklogs, /--user[^\n]*Team/);
  });

  it('warns that restricted entries are not counted and that an unknown --user name is not an error', () => {
    const body = section(WRITE_BACK_HEADING);
    assert.match(body, /restricted/i);
    assert.match(body, /unknown name/i);
  });

  it('says a fetched brief shows a Time item', () => {
    assert.match(section(WRITE_BACK_HEADING), /\*\*Time:\*\*|Time item/);
  });

  it('names both MCP tools in the write-back summary and in the MCP paragraph, as Free', () => {
    assert.match(section(WRITE_BACK_HEADING), /`ticket_worklogs`/);
    assert.match(section(WRITE_BACK_HEADING), /`ticket_timesheet`/);
    assert.match(README, /`ticket_worklog`, `ticket_worklogs`, `ticket_timesheet`, `ticket_parent`, and `ticket_plan` as native tools/);
    assert.match(README, /`ticket_worklogs` and `ticket_timesheet` are Free/);
  });

  it('every command block lists worklogs and timesheet examples', () => {
    assert.ok((README.match(/ticketlens worklogs /g) ?? []).length >= 6, 'expected worklogs in all example blocks');
    assert.ok((README.match(/ticketlens timesheet/g) ?? []).length >= 6, 'expected timesheet in all example blocks');
  });

  it('the MCP tool count matches the tools the server really lists', () => {
    const real = readFileSync(join(__dirname, '..', 'lib', 'mcp-tool-schemas.mjs'), 'utf8').match(/^ {4}name: '/gm).length;
    assert.match(README, new RegExp(`Exposes ${real} tools`));
  });

  it('Recently shipped lists Worklogs read and Timesheet', () => {
    const start = README.indexOf('Recently shipped:');
    assert.notEqual(start, -1);
    const end = README.indexOf('\n---', start);
    const block = README.slice(start, end === -1 ? undefined : end);
    assert.match(block, /\*\*Worklogs\*\*/);
    assert.match(block, /\*\*Timesheet\*\*/);
  });
});
