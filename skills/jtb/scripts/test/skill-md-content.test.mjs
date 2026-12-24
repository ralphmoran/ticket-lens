import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Content-presence checks only — not a behavioral test. There is no way to
 * unit-test "does an AI actually choose a good tag from this guidance";
 * this only guards against the guidance being accidentally deleted, mangled,
 * or silently reverted to the old bare `--tags=a,b` example with no
 * quality instruction.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILL_MD = readFileSync(join(__dirname, '..', '..', 'SKILL.md'), 'utf8');

function dispatchSection() {
  const start = SKILL_MD.indexOf('How to dispatch the call');
  assert.ok(start !== -1, 'expected the "How to dispatch the call" section to still exist');
  return SKILL_MD.slice(start, start + 2000);
}

describe('SKILL.md — Recall tag-quality guidance', () => {
  it('instructs deriving tags from the note\'s actual content, not the project name or generic category words', () => {
    const section = dispatchSection();
    assert.match(section, /content|body/i);
    assert.match(section, /(never|not|don't).*(project name|generic)/i);
  });

  it('L-12: warns against tags that just restate the title or aren\'t traceable to a specific sentence in the body', () => {
    const section = dispatchSection();
    assert.match(section, /restates? the title/i);
    assert.match(section, /trace|point to the exact phrase/i);
  });
});

describe('SKILL.md — privacy: no pilot-client identifying references', () => {
  it('does not name the pilot client\'s employer-specific wrapper command', () => {
    // This file ships in every `npm install -g ticketlens` and is copied into
    // users' AI command directories by `update-skill` — a real name here is a
    // distributed privacy leak, not just an internal doc slip.
    // Built from fragments so this file holds no literal copy of the name.
    const wrapper = new RegExp([['adv', 'ent'].join(''), 'ticket'].join('-'), 'i');
    // Positive control: a mis-built regex would pass doesNotMatch on any text.
    assert.match(`see ${wrapper.source.toUpperCase()} here`, wrapper);
    assert.doesNotMatch(SKILL_MD, wrapper);
  });
});

describe('SKILL.md — skill version marker', () => {
  it('is bumped past 0.27.0 so update-skill actually propagates the privacy fix to existing installs', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.27.0', 'marker must move — update-skill propagates on exact-string mismatch only');
  });

  it('is bumped past 0.29.0 so update-skill propagates the H-5/H-6 write-back doc fixes', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.29.0', 'marker must move past the pre-fix version');
  });

  it('is bumped past 0.30.0 so update-skill propagates the H-8 MCP cache-staleness doc fix', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.30.0', 'marker must move past the pre-fix version');
  });

  it('is bumped past 0.31.0 so update-skill propagates the M-11 duplicates-hedging fix', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.31.0', 'marker must move past the pre-fix version');
  });

  it('is bumped past 0.44.0 so update-skill propagates the short-bullet worklog docs', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.44.0', 'marker must move past the long-prose worklog version');
  });

  it('is bumped past 0.43.3 so update-skill propagates the ticket_worklog docs', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.43.3', 'marker must move past the pre-worklog version');
  });

  it('is bumped past 0.32.0 so update-skill propagates the L-12 tag-quality guidance fix', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.32.0', 'marker must move past the pre-fix version');
  });
});

function writeBackSection() {
  const start = SKILL_MD.indexOf('write back to the tracker');
  assert.ok(start !== -1, 'expected the ticket-write-back section to still exist');
  const end = SKILL_MD.indexOf('\n## ', start + 1);
  return end === -1 ? SKILL_MD.slice(start) : SKILL_MD.slice(start, end);
}

describe('SKILL.md — write-back section documents attachments (H-5)', () => {
  it('mentions --attach so an AI can discover the capability', () => {
    const section = writeBackSection();
    assert.match(section, /--attach/, 'expected --attach to be documented in the write-back section');
  });
});

describe('SKILL.md — write-back section documents link/update/create (H-6)', () => {
  it('lists ticketlens link, update, and create in the bash example block', () => {
    const section = writeBackSection();
    assert.match(section, /ticketlens link /, 'expected a `ticketlens link` example');
    assert.match(section, /ticketlens update /, 'expected a `ticketlens update` example');
    assert.match(section, /ticketlens create /, 'expected a `ticketlens create` example');
  });

  it('documents unlink in both forms and names the ticket_unlink tool', () => {
    const section = writeBackSection();
    assert.match(section, /ticketlens unlink /);
    assert.match(section, /ticketlens unlink .*--confirm/);
    assert.match(section, /ticket_unlink/);
  });

  it('names every write command in the section heading and counts ten', () => {
    const heading = SKILL_MD.match(/^## .*write back to the tracker.*$/m)[0];
    for (const name of ['Comment', 'Transition', 'Assign', 'Link', 'Unlink', 'Update', 'Create', 'Worklog', 'Parent', 'Plan']) {
      assert.match(heading, new RegExp(`\\b${name}\\b`), `heading lacks ${name}`);
    }
    assert.match(writeBackSection(), /these ten commands write/);
  });

  it('does not undercount the write-command family as "all four"', () => {
    const section = writeBackSection();
    assert.doesNotMatch(section, /all four/i, 'the family has seven commands now, not four');
  });
});

describe('SKILL.md — write-back section documents worklog', () => {
  it('lists ticketlens worklog in the bash example block, in both preview and --confirm forms', () => {
    const section = writeBackSection();
    assert.match(section, /ticketlens worklog \S+=\S+ *#[^\n]*preview/i, 'expected a preview-form example');
    assert.match(section, /ticketlens worklog [^\n]*--confirm/, 'expected a --confirm example');
  });

  it('states Jira-only, hours/minutes only, and that --confirm follows the user confirming the durations', () => {
    const section = writeBackSection();
    assert.match(section, /`worklog`[^\n]*Jira only/i);
    assert.match(section, /hours and minutes/i);
    assert.match(section, /cannot be deleted/i);
    assert.match(section, /--confirm[^\n]*(user|confirm(ed|ing) with)/i);
  });

  it('documents worklog as short bullets — a lead line plus at least ten bullets of 15 words or fewer', () => {
    const section = writeBackSection();
    const start = section.indexOf('`worklog KEY=DURATION');
    assert.notEqual(start, -1, 'expected the worklog lead line');
    const block = section.slice(start).split('\n\n')[0];
    const bullets = block.split('\n').filter((l) => l.startsWith('- '));
    assert.ok(bullets.length >= 10, `expected a bullet list, found ${bullets.length} bullets`);
    for (const bullet of bullets) {
      const words = bullet.slice(2).trim().split(/\s+/).length;
      assert.ok(words <= 15, `bullet has ${words} words: ${bullet}`);
    }
  });

  it('names the ticket_worklog MCP tool in the use-MCP-not-bash callout', () => {
    const section = writeBackSection();
    assert.match(section, /`ticket_worklog`/);
  });

  it('counts the write family as eight, never a stale "seven"', () => {
    assert.doesNotMatch(writeBackSection(), /\bseven\b/i);
  });
});

describe('SKILL.md — write-back section documents parent', () => {
  it('lists ticketlens parent in the bash example block, in both preview and --confirm forms', () => {
    const section = writeBackSection();
    assert.match(section, /ticketlens parent \S+ \S+[^\n]*#[^\n]*preview/i, 'expected a preview-form example');
    assert.match(section, /ticketlens parent [^\n]*--confirm/, 'expected a --confirm example');
  });

  it('states Jira and Linear, the sub-task refusal, and the 50-child cap', () => {
    const section = writeBackSection();
    assert.match(section, /`parent`[^\n]*Jira and Linear/i);
    assert.match(section, /sub-task/i);
    assert.match(section, /\b50\b/);
  });

  it('documents parent as short bullets — a lead line plus at least eight bullets of 15 words or fewer', () => {
    const section = writeBackSection();
    const start = section.indexOf('`parent EPIC-KEY');
    assert.notEqual(start, -1, 'expected the parent lead line');
    const block = section.slice(start).split('\n\n')[0];
    const bullets = block.split('\n').filter((l) => l.startsWith('- '));
    assert.ok(bullets.length >= 8, `expected a bullet list, found ${bullets.length} bullets`);
    for (const bullet of bullets) {
      const words = bullet.slice(2).trim().split(/\s+/).length;
      assert.ok(words <= 15, `bullet has ${words} words: ${bullet}`);
    }
  });

  it('names the ticket_parent MCP tool in the use-MCP-not-bash callout', () => {
    assert.match(writeBackSection(), /`ticket_parent`/);
  });

  it('counts the write family as eleven, never a stale "ten"', () => {
    assert.doesNotMatch(writeBackSection(), /all eight/i);
    assert.doesNotMatch(writeBackSection(), /all nine/i);
    assert.doesNotMatch(writeBackSection(), /all ten/i);
    assert.match(writeBackSection(), /all eleven/i);
  });

  it('is bumped past 0.49.3 so update-skill propagates the parent docs', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.49.3', 'marker must move past the pre-parent version');
  });
});

describe('SKILL.md — write-back section documents plan', () => {
  it('lists ticketlens plan in the bash example block, in both preview and --confirm forms', () => {
    const section = writeBackSection();
    assert.match(section, /ticketlens plan \S+ \S+ --sprint=[^\n]*#[^\n]*preview/i, 'expected a preview-form example');
    assert.match(section, /ticketlens plan [^\n]*--confirm/, 'expected a --confirm example');
  });

  it('states Jira Cloud only, the sub-task refusal, and the 50-ticket cap', () => {
    const section = writeBackSection();
    assert.match(section, /`plan`[^\n]*Jira Cloud only/i);
    assert.match(section, /sub-task/i);
    assert.match(section, /\b50 tickets\b/);
  });

  it('documents plan as short bullets — a lead line plus at least eight bullets of 15 words or fewer', () => {
    const section = writeBackSection();
    const start = section.indexOf('`plan KEY');
    assert.notEqual(start, -1, 'expected the plan lead line');
    const block = section.slice(start).split('\n\n')[0];
    const bullets = block.split('\n').filter((l) => l.startsWith('- '));
    assert.ok(bullets.length >= 8, `expected a bullet list, found ${bullets.length} bullets`);
    for (const bullet of bullets) {
      const words = bullet.slice(2).trim().split(/\s+/).length;
      assert.ok(words <= 15, `bullet has ${words} words: ${bullet}`);
    }
  });

  it('tells the AI to warn about an active sprint and about replacing a ticket\'s current sprint', () => {
    const block = writeBackSection().slice(writeBackSection().indexOf('`plan KEY')).split('\n\n')[0];
    assert.match(block, /active sprint/i);
    assert.match(block, /replaces|moved/i);
  });

  it('names the ticket_plan MCP tool in the use-MCP-not-bash callout', () => {
    assert.match(writeBackSection(), /`ticket_plan`/);
  });

  it('is bumped past 0.52.0 so update-skill propagates the plan docs', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.52.0', 'marker must move past the pre-plan version');
  });
});

describe('SKILL.md — write-back section documents Epic Name', () => {
  it('shows --epic-name on both create and update in the example block', () => {
    const section = writeBackSection();
    assert.match(section, /ticketlens create [^\n]*--type="Epic"[^\n]*--epic-name=/);
    assert.match(section, /ticketlens update [^\n]*--epic-name=/);
  });

  it('explains why it matters, that it is Jira-only, and that create defaults it to the summary', () => {
    const section = writeBackSection();
    assert.match(section, /unlabelled-/);
    assert.match(section, /Epic Name[^\n]*Jira/i);
    assert.match(section, /defaults to the summary/i);
  });

  it('names epicName for the MCP tools', () => {
    assert.match(writeBackSection(), /`epicName`/);
  });

  it('the parent bullets mention the warning for an epic with no name, in 15 words or fewer', () => {
    const section = writeBackSection();
    const start = section.indexOf('`parent EPIC-KEY');
    const block = section.slice(start).split('\n\n')[0];
    const bullet = block.split('\n').find((l) => l.startsWith('- ') && /unlabelled/.test(l));
    assert.ok(bullet, 'expected a parent bullet about unlabelled children');
    assert.ok(bullet.slice(2).trim().split(/\s+/).length <= 15, bullet);
  });

  it('is bumped past 0.50.0 so update-skill propagates the Epic Name docs', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.50.0', 'marker must move past the pre-Epic-Name version');
  });
});

function recallMcpToolSection() {
  const start = SKILL_MD.indexOf('Pick exactly one path per capture');
  assert.ok(start !== -1, 'expected the Recall MCP-tool-selection paragraph to still exist');
  const end = SKILL_MD.indexOf('\n### ', start + 1);
  return end === -1 ? SKILL_MD.slice(start) : SKILL_MD.slice(start, end);
}

describe('SKILL.md — MCP tool schema cache staleness caveat (H-8)', () => {
  it('warns that an already-connected client session can have a stale tool list after an upgrade', () => {
    const section = recallMcpToolSection();
    assert.match(section, /restart|reconnect/i);
    assert.match(section, /stale/i);
  });

  it('cross-references the same caveat from the write-back section', () => {
    const section = writeBackSection();
    assert.match(section, /MCP tool-cache staleness note above/i, 'expected the write-back section to reference the Recall section\'s cache-staleness note');
  });
});

function duplicatesProse() {
  const start = SKILL_MD.indexOf('`duplicates` lists likely-duplicate tickets');
  assert.ok(start !== -1, 'expected the duplicates prose to still exist');
  return SKILL_MD.slice(start, start + 800);
}

describe('SKILL.md — duplicates hedges both directions (M-11)', () => {
  it('warns the local scorer can also miss real duplicates, not just over-match', () => {
    assert.match(duplicatesProse(), /miss|not a guarantee|no proof/i);
  });
});

describe('SKILL.md — write-back section documents reading worklogs and timesheets (backlog #75)', () => {
  const bulletsAfter = (lead) => {
    const section = writeBackSection();
    const start = section.indexOf(lead);
    assert.notEqual(start, -1, `expected the lead line ${lead}`);
    const block = section.slice(start).split('\n\n')[0];
    return { block, bullets: block.split('\n').filter((l) => l.startsWith('- ')) };
  };

  it('lists worklogs and timesheet in the bash example block, marked read-only', () => {
    const section = writeBackSection();
    assert.match(section, /ticketlens worklogs \S+[^\n]*#[^\n]*read-only/i);
    assert.match(section, /ticketlens worklogs [^\n]*--from=/);
    assert.match(section, /ticketlens timesheet[^\n]*#[^\n]*read-only/i);
    assert.match(section, /ticketlens timesheet [^\n]*--user=/);
  });

  it('documents worklogs as short bullets of 15 words or fewer', () => {
    const { bullets } = bulletsAfter('`worklogs KEY');
    assert.ok(bullets.length >= 6, `expected a bullet list, found ${bullets.length} bullets`);
    for (const bullet of bullets) {
      const words = bullet.slice(2).trim().split(/\s+/).length;
      assert.ok(words <= 15, `bullet has ${words} words: ${bullet}`);
    }
  });

  it('worklogs bullets state Free, Jira only, the 20-ticket cap, restricted entries, and the brief Time item', () => {
    const { block } = bulletsAfter('`worklogs KEY');
    assert.match(block, /Free/);
    assert.match(block, /Jira only/i);
    assert.match(block, /\b20 tickets\b/);
    assert.match(block, /restricted/i);
    assert.match(block, /Time/);
  });

  it('documents timesheet as short bullets of 15 words or fewer', () => {
    const { bullets } = bulletsAfter('`timesheet [');
    assert.ok(bullets.length >= 6, `expected a bullet list, found ${bullets.length} bullets`);
    for (const bullet of bullets) {
      const words = bullet.slice(2).trim().split(/\s+/).length;
      assert.ok(words <= 15, `bullet has ${words} words: ${bullet}`);
    }
  });

  it('timesheet bullets state Free for your own, Team for --user, the 31-day cap, and the silent unknown name', () => {
    const { block } = bulletsAfter('`timesheet [');
    assert.match(block, /Free/);
    assert.match(block, /--user[^\n]*Team/);
    assert.match(block, /31 days/);
    assert.match(block, /unknown name/i);
    assert.match(block, /Monday/);
  });

  it('tells the AI never to guess a name, and to ask the user for the full display name', () => {
    const { block } = bulletsAfter('`timesheet [');
    assert.match(block, /never guess|do not guess/i);
  });

  it('names the ticket_worklogs and ticket_timesheet MCP tools in the use-MCP-not-bash callout', () => {
    assert.match(writeBackSection(), /`ticket_worklogs`\/`ticket_timesheet`/);
  });

  it('is bumped past 0.53.0 so update-skill propagates the worklog read docs', () => {
    const m = SKILL_MD.match(/jtb-skill-version:\s*([\d.]+)/);
    assert.ok(m, 'expected a jtb-skill-version marker on line 1');
    assert.notEqual(m[1], '0.53.0', 'marker must move past the pre-worklogs version');
  });
});
