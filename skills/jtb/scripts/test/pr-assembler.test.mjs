import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assemblePr } from '../lib/pr-assembler.mjs';
import { runComplianceCheck } from '../lib/compliance-checker.mjs';

const TICKET_KEY = 'PROJ-123';

const MOCK_TICKET = {
  key: 'PROJ-123',
  summary: 'Fix login',
  description: 'AC: must validate\n',
  status: 'In Progress',
  comments: [],
  linkedIssues: [],
};

const MOCK_TICKET_WITH_LINKED = {
  key: 'PROJ-123',
  summary: 'Fix login',
  description: 'AC: must validate\n',
  status: 'In Progress',
  comments: [],
  linkedIssues: [
    { key: 'PROJ-100', summary: 'Parent epic — Auth overhaul', linkType: 'Epic Link', direction: 'outward', status: 'In Progress', type: 'Epic' },
  ],
};

const MOCK_COMMITS = [{ sha: 'abc1234', message: 'feat: PROJ-123 login' }];
const MOCK_REQUIREMENTS = ['Must validate email'];
const MOCK_COMPLIANCE = {
  coveragePercent: 75,
  results: [{ requirement: 'Must validate email', status: 'FOUND', evidence: 'src/Auth.php:10' }],
};

function makeOpts(overrides = {}) {
  return {
    configDir: '/tmp/test-config',
    fetchTicketFn:           async () => MOCK_TICKET,
    extractRequirementsFn:   (desc) => MOCK_REQUIREMENTS,
    findLinkedCommitsFn:     async () => MOCK_COMMITS,
    runComplianceCheckFn:    async ({ brief, ticketKey, configDir }) => MOCK_COMPLIANCE,
    execFn:                  () => ({ stdout: '', status: 1 }),
    // Never default to the real process.stdout — its TTY-ness depends on how
    // the test runner happens to be invoked, which would make styling tests
    // (and every other assertion here) non-deterministic.
    outStream:               { write: () => {}, isTTY: false },
    ...overrides,
  };
}

describe('assemblePr', () => {
  it('returns a string', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts());
    assert.equal(typeof result, 'string');
  });

  it('output starts with "## PROJ-123:"', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts());
    assert.ok(result.startsWith('## PROJ-123:'), `Expected to start with "## PROJ-123:" but got: ${result.slice(0, 60)}`);
  });

  it('styles the header ticket key with brand+bold when outStream is a TTY', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({ outStream: { write: () => {}, isTTY: true } }));
    assert.match(result, /^## \x1b\[38;5;117m\x1b\[1mPROJ-123\x1b\[22m\x1b\[39m:/, 'expected the header key brand+bold');
  });

  it('output has zero ANSI codes when outStream is not a TTY — critical since `tl pr KEY | pbcopy` pipes this straight into a real PR description', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts());
    assert.doesNotMatch(result, /\x1b\[/, 'raw ANSI codes must never leak into piped/redirected PR markdown');
  });

  it('defaults outStream to process.stdout without throwing when omitted entirely', async () => {
    const opts = makeOpts();
    delete opts.outStream;
    const result = await assemblePr(TICKET_KEY, opts);
    assert.equal(typeof result, 'string');
  });

  it('includes "### What changed" section', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts());
    assert.ok(result.includes('### What changed'), 'Missing "### What changed" section');
  });

  it('includes "### Requirements coverage" section with percentage', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts());
    assert.ok(result.includes('### Requirements coverage'), 'Missing "### Requirements coverage" section');
    assert.ok(result.includes('75%'), 'Missing coverage percentage');
  });

  it('includes "### Acceptance criteria" section', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts());
    assert.ok(result.includes('### Acceptance criteria'), 'Missing "### Acceptance criteria" section');
  });

  it('includes "### Linked tickets" section when linkedTicketDetails present', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      fetchTicketFn: async () => MOCK_TICKET_WITH_LINKED,
    }));
    assert.ok(result.includes('### Linked tickets'), 'Missing "### Linked tickets" section');
    assert.ok(result.includes('PROJ-100'), 'Missing linked ticket key PROJ-100');
  });

  it('styles the linked-ticket key with brand+bold when outStream is a TTY', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      fetchTicketFn: async () => MOCK_TICKET_WITH_LINKED,
      outStream: { write: () => {}, isTTY: true },
    }));
    assert.match(result, /\x1b\[38;5;117m\x1b\[1mPROJ-100\x1b\[22m\x1b\[39m/, 'expected the linked ticket key brand+bold');
  });

  it('adds "Closes PROJ-123" footer for github.com remote', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      execFn: () => ({ stdout: 'https://github.com/org/repo.git', status: 0 }),
    }));
    assert.ok(result.includes('Closes PROJ-123'), 'Missing "Closes PROJ-123" for GitHub remote');
  });

  it('adds "Closes PROJ-123" footer for gitlab.com remote', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      execFn: () => ({ stdout: 'https://gitlab.com/org/repo.git', status: 0 }),
    }));
    assert.ok(result.includes('Closes PROJ-123'), 'Missing "Closes PROJ-123" for GitLab remote');
  });

  it('omits close footer for non-GitHub/GitLab remotes', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      execFn: () => ({ stdout: 'https://bitbucket.org/org/repo.git', status: 0 }),
    }));
    assert.ok(!result.includes('Closes PROJ-123'), 'Should omit "Closes" for non-GitHub/GitLab remote');
  });

  it('omits close footer when no remote detected', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      execFn: () => ({ stdout: '', status: 1 }),
    }));
    assert.ok(!result.includes('Closes PROJ-123'), 'Should omit "Closes" when no remote detected');
  });

  it('passes the explicit cwd option through to execFn for remote detection, not process.cwd()', async () => {
    let seenCwd;
    await assemblePr(TICKET_KEY, makeOpts({
      cwd: '/tmp/explicit-repo',
      execFn: (cmd, args, opts) => {
        seenCwd = opts.cwd;
        return { stdout: 'https://github.com/org/repo.git', status: 0 };
      },
    }));
    assert.equal(seenCwd, '/tmp/explicit-repo', 'detectRemoteUrl must read the same repo findLinkedCommitsFn was given, not the process cwd');
  });

  it('marks FOUND requirements with ✔ and NOT_FOUND with ✖', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      extractRequirementsFn: () => ['Must validate email', 'Must handle empty fields'],
      runComplianceCheckFn: async () => ({
        coveragePercent: 50,
        results: [
          { requirement: 'Must validate email', status: 'FOUND', evidence: 'src/Auth.php:10' },
          { requirement: 'Must handle empty fields', status: 'NOT_FOUND', evidence: null },
        ],
      }),
    }));
    assert.ok(result.includes('✔ Must validate email'), 'Missing ✔ for FOUND requirement');
    assert.ok(result.includes('✖ Must handle empty fields'), 'Missing ✖ for NOT_FOUND requirement');
    assert.ok(!result.includes('undefined'), 'Coverage section must not render raw "undefined"');
  });

  it('colors FOUND green and NOT_FOUND dim when outStream is a TTY', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      extractRequirementsFn: () => ['Must validate email', 'Must handle empty fields'],
      runComplianceCheckFn: async () => ({
        coveragePercent: 50,
        results: [
          { requirement: 'Must validate email', status: 'FOUND', evidence: 'src/Auth.php:10' },
          { requirement: 'Must handle empty fields', status: 'NOT_FOUND', evidence: null },
        ],
      }),
      outStream: { write: () => {}, isTTY: true },
    }));
    assert.match(result, /\x1b\[38;5;71m✔\x1b\[39m/, 'expected a green FOUND icon');
    assert.match(result, /\x1b\[2m✖\x1b\[22m/, 'expected a dim NOT_FOUND icon');
  });

  it('marks PARTIAL requirements with ~', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      runComplianceCheckFn: async () => ({
        coveragePercent: 50,
        results: [{ requirement: 'Must validate email', status: 'PARTIAL', evidence: null }],
      }),
    }));
    assert.ok(result.includes('~ Must validate email'), 'Missing ~ for PARTIAL requirement');
  });

  it('handles ticket with no requirements gracefully', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      extractRequirementsFn: () => [],
      runComplianceCheckFn: async () => ({
        coveragePercent: 0,
        results: [],
      }),
    }));
    assert.equal(typeof result, 'string');
    assert.ok(result.includes('### Requirements coverage'), 'Should still include section header');
  });

  it('renders correctly against the real runComplianceCheck (integration — guards against interface drift)', async () => {
    // Regression guard: buildCoverageSection previously assumed runComplianceCheck
    // returned an array as `report`; it actually returns a formatted string under
    // `report` and the structured per-requirement data under `results`. Every prior
    // test here mocked runComplianceCheckFn, so the mismatch shipped undetected.
    const result = await assemblePr(TICKET_KEY, makeOpts({
      fetchTicketFn: async () => ({ ...MOCK_TICKET, description: '- Must validate email\n' }),
      extractRequirementsFn: undefined,
      runComplianceCheckFn: ({ brief, ticketKey, configDir }) => runComplianceCheck({
        brief,
        ticketKey,
        configDir,
        isLicensedFn: () => true,
        checkUsageFn: () => ({ count: 0, month: '2026-03', canUse: true }),
        incrementUsageFn: () => {},
        findLinkedCommitsFn: () => ({ commits: [], branches: [], diff: '+validateEmail(input)' }),
        appendLedgerFn: () => {},
      }),
    }));
    assert.ok(result.includes('✔ Must validate email'), `Expected real FOUND requirement, got: ${result}`);
    assert.ok(!result.includes('undefined'), 'Coverage section must not render raw "undefined"');
  });

  it('handles ticket with no linked commits gracefully', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      findLinkedCommitsFn: async () => [],
    }));
    assert.equal(typeof result, 'string');
    assert.ok(result.includes('### What changed'), 'Should still include section header');
  });
});

// ---------------------------------------------------------------------------
// ROADMAP 80 — "### Linked tickets" states the stored relation, not a bare type
// ---------------------------------------------------------------------------
describe('assemblePr — link relation (ROADMAP 80)', () => {
  const ticketWith = (linkedIssues) => ({ ...MOCK_TICKET, linkedIssues });
  const linkedLines = async (linkedIssues, overrides = {}) => {
    const result = await assemblePr(TICKET_KEY, makeOpts({ fetchTicketFn: async () => ticketWith(linkedIssues), ...overrides }));
    return result.split('### Linked tickets\n')[1].split('\n\n')[0].split('\n');
  };

  it('LOCK: a link without a stored phrase keeps today\'s "key: type — summary" line', async () => {
    const lines = await linkedLines([
      { key: 'PROJ-100', summary: 'Parent epic', linkType: 'Epic Link', direction: 'outward' },
    ]);
    assert.deepEqual(lines, ['- PROJ-100: Epic Link — Parent epic']);
  });

  it('LOCK: with no type and no phrase the line still falls back to "Linked"', async () => {
    const lines = await linkedLines([{ key: 'PROJ-100', summary: 'Parent epic' }]);
    assert.deepEqual(lines, ['- PROJ-100: Linked — Parent epic']);
  });

  it('states the full relation sentence for an outward link', async () => {
    const lines = await linkedLines([
      { key: 'PROJ-100', summary: 'Auth overhaul', linkType: 'Blocks', direction: 'outward', linkPhrase: 'blocks' },
    ]);
    assert.deepEqual(lines, ['- PROJ-123 blocks PROJ-100 — Auth overhaul']);
  });

  it('states the reverse for an inward link — a bare "Blocks" never told these two apart', async () => {
    const lines = await linkedLines([
      { key: 'PROJ-100', summary: 'Auth overhaul', linkType: 'Blocks', direction: 'inward', linkPhrase: 'is blocked by' },
    ]);
    assert.deepEqual(lines, ['- PROJ-123 is blocked by PROJ-100 — Auth overhaul']);
  });

  it('keeps the linked ticket key brand+bold when outStream is a TTY', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      fetchTicketFn: async () => ticketWith([
        { key: 'PROJ-100', summary: 'Auth overhaul', linkType: 'Blocks', direction: 'outward', linkPhrase: 'blocks' },
      ]),
      outStream: { write: () => {}, isTTY: true },
    }));
    assert.match(result, /blocks \x1b\[38;5;117m\x1b\[1mPROJ-100\x1b\[22m\x1b\[39m/);
  });

  it('a phrase carrying "## " after a newline cannot forge a heading in the PR description', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      fetchTicketFn: async () => ticketWith([
        { key: 'PROJ-100', summary: 'x', linkType: 'Blocks', direction: 'outward', linkPhrase: 'blocks\n## Injected\nforged' },
      ]),
    }));
    assert.doesNotMatch(result, /^## Injected/m);
  });
});

describe('assemblePr — benign ticket text renders unchanged (lock for #62)', () => {
  it('LOCK: the heading is "## KEY: summary" and the linked line is "key: type — summary"', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      fetchTicketFn: async () => ({ ...MOCK_TICKET, linkedIssues: [{ key: 'PROJ-9', summary: 'Auth overhaul', linkType: 'Blocks' }] }),
    }));
    assert.ok(result.startsWith('## PROJ-123: Fix login\n'));
    assert.ok(result.includes('- PROJ-9: Blocks — Auth overhaul'));
  });
});

describe('assemblePr — external ticket text cannot forge a section (#62)', () => {
  const FORGED = /(?:^|[\n\u2028\u2029])## Recall/;
  const SHAPES = {
    newline: 'x\n## Recall\nforged',
    CRLF: 'x\r\n## Recall\r\nforged',
    'U+2028': 'x\u2028## Recall\u2029forged',
  };
  const link = (patch) => ({ key: 'PROJ-9', summary: 'Auth', ...patch });
  const withLinks = (linkedIssues) => ({ fetchTicketFn: async () => ({ ...MOCK_TICKET, linkedIssues }) });

  const FIELDS = {
    'ticket summary':                (p) => ({ fetchTicketFn: async () => ({ ...MOCK_TICKET, summary: p }) }),
    'linked issue summary':          (p) => withLinks([link({ summary: p, linkType: 'Blocks' })]),
    'linkType fallback':             (p) => withLinks([link({ linkType: p })]),
    'direction fallback':            (p) => withLinks([link({ direction: p })]),
    'requirement (acceptance list)': (p) => ({ extractRequirementsFn: () => [p] }),
    'requirement (coverage off)':    (p) => ({ extractRequirementsFn: () => [p], runComplianceCheckFn: async () => null }),
    'requirement (coverage on)':     (p) => ({ runComplianceCheckFn: async () => ({ coveragePercent: 0, results: [{ requirement: p, status: 'NOT_FOUND', evidence: '' }] }) }),
  };

  for (const [field, build] of Object.entries(FIELDS)) {
    for (const [shape, payload] of Object.entries(SHAPES)) {
      it(`${field} (${shape}) cannot start a "## Recall" line`, async () => {
        const result = await assemblePr(TICKET_KEY, makeOpts(build(payload)));
        assert.doesNotMatch(result, FORGED);
      });
    }
  }
});

// ─── backlog #69: evidence and commit lines come from the local repo, not the tracker ───

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const RLO = String.fromCharCode(0x202e);
const LS = String.fromCharCode(0x2028);
const CONTROL_BYTES = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
const LINE_SHAPES = {
  'escape sequence': `x${ESC}[2J${ESC}]0;t${BEL}y`,
  'bare CR': 'x\r## Recall',
  'U+2028': `x${LS}## Recall`,
  'CRLF': 'x\r\n## Recall',
};

describe('assemblePr — ordinary evidence and commit lines are unchanged (backlog #69 lock)', () => {
  it('LOCK: a commit line and an 80-character evidence line print as before (correctness)', async () => {
    const evidence = '+' + 'e'.repeat(79);
    const result = await assemblePr(TICKET_KEY, makeOpts({
      findLinkedCommitsFn: async () => ({ commits: ['abc1234 feat: PROJ-123 login', 'def5678 fix: PROJ-123 retry'], branches: [] }),
      runComplianceCheckFn: async () => ({ coveragePercent: 100, results: [{ requirement: 'Must validate email', status: 'FOUND', evidence }] }),
    }));
    assert.ok(result.includes('- abc1234 feat: PROJ-123 login\n- def5678 fix: PROJ-123 retry\n'));
    assert.ok(result.includes(`- ✔ Must validate email (${evidence})\n`));
  });
});

describe('assemblePr — evidence and commit lines cannot drive the terminal or forge a line (backlog #69)', () => {
  function assertClean(result) {
    assert.doesNotMatch(result, CONTROL_BYTES);
    assert.doesNotMatch(result, /\r|\u2028/);
    assert.doesNotMatch(result, /(?:^|\n)## Recall/);
  }

  for (const [shape, payload] of Object.entries(LINE_SHAPES)) {
    it(`evidence (${shape}) stays one clean line (real behaviour)`, async () => {
      assertClean(await assemblePr(TICKET_KEY, makeOpts({
        runComplianceCheckFn: async () => ({ coveragePercent: 100, results: [{ requirement: 'Must validate email', status: 'FOUND', evidence: payload }] }),
      })));
    });

    it(`commit line (${shape}) stays one clean line (real behaviour)`, async () => {
      assertClean(await assemblePr(TICKET_KEY, makeOpts({
        findLinkedCommitsFn: async () => ({ commits: [`abc1234 ${payload}`], branches: [] }),
      })));
    });
  }

  it('a commit line keeps its sha and message after cleaning (correctness)', async () => {
    const result = await assemblePr(TICKET_KEY, makeOpts({
      findLinkedCommitsFn: async () => ({ commits: [`abc1234 fix${ESC}[31m PROJ-123 ${RLO}ok`], branches: [] }),
    }));
    assert.ok(result.includes('- abc1234 fix[31m PROJ-123'));
  });
});
