import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { runConsensusCheck } from '../lib/consensus-checker.mjs';

const BRIEF = `
## Description
Payment form must validate email format.
Acceptance Criteria:
- Must validate email
- Must handle empty fields
`;

const TWO_PROVIDER_ROLE = {
  roles: [{ id: 1, label: 'Consensus', kind: 'consensus', providers: [{ id: 1, title: 'A' }, { id: 2, title: 'B' }] }],
};

const CONSENSUS_RESULT_BODY = {
  results: [
    { requirement: 'Must validate email', status: 'FOUND', evidence: null },
    { requirement: 'Must handle empty fields', status: 'NOT_FOUND', evidence: null },
  ],
  perAgent: [
    { title: 'A', round1Verdicts: ['FOUND', 'NOT_FOUND'], verdicts: ['FOUND', 'NOT_FOUND'] },
    { title: 'B', round1Verdicts: ['NOT_FOUND', 'NOT_FOUND'], verdicts: ['FOUND', 'NOT_FOUND'] },
  ],
  disagreedCount: 1,
  warnings: [],
};

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Routes GET /v1/ai-provider-roles and POST /v1/consensus to injectable responses. */
function fakeFetcher({ rolesResponse = jsonResponse(200, TWO_PROVIDER_ROLE), consensusResponse = jsonResponse(200, CONSENSUS_RESULT_BODY) } = {}) {
  return async (url) => {
    if (url.includes('/v1/ai-provider-roles')) return rolesResponse;
    if (url.includes('/v1/consensus')) return consensusResponse;
    throw new Error(`unexpected fetch: ${url}`);
  };
}

function fakeStream() {
  const lines = [];
  return { write: (s) => lines.push(s), lines, isTTY: false };
}

function makeOpts(overrides = {}) {
  return {
    brief: BRIEF,
    ticketKey: 'PROJ-123',
    configDir: '/tmp/test-config',
    stream: fakeStream(),
    outStream: { write: () => {}, isTTY: false },
    forceYes: true,
    cliToken: 'tl_test_token',
    isLicensedFn: () => true,
    showUpgradeFn: () => {},
    extractRequirementsFn: () => ['Must validate email', 'Must handle empty fields'],
    findLinkedCommitsFn: () => ({ commits: [], branches: [], diff: '+validate(email)' }),
    fetcher: fakeFetcher(),
    ...overrides,
  };
}

describe('runConsensusCheck — license gate', () => {
  it('returns null and shows the Pro upsell when not licensed, without any network call', async () => {
    const showUpgradeFn = mock.fn();
    const fetcher = mock.fn(async () => { throw new Error('must not be called'); });
    const result = await runConsensusCheck(makeOpts({ isLicensedFn: () => false, showUpgradeFn, fetcher }));
    assert.equal(result, null);
    assert.equal(showUpgradeFn.mock.calls.length, 1);
    assert.equal(showUpgradeFn.mock.calls[0].arguments[0], 'pro');
  });
});

describe('runConsensusCheck — no acceptance criteria', () => {
  it('returns a no-criteria report without making any network calls', async () => {
    const fetcher = mock.fn(async () => { throw new Error('must not be called'); });
    const result = await runConsensusCheck(makeOpts({ extractRequirementsFn: () => [], fetcher }));
    assert.equal(result.noCriteria, true);
    assert.equal(fetcher.mock.calls.length, 0);
  });
});

describe('runConsensusCheck — auth', () => {
  it('returns null when no CLI token is available', async () => {
    const stream = fakeStream();
    const result = await runConsensusCheck(makeOpts({ cliToken: undefined, readCliTokenFn: () => null, stream }));
    assert.equal(result, null);
    assert.ok(stream.lines.some(l => l.includes('ticketlens login')));
  });
});

describe('runConsensusCheck — pre-flight role check', () => {
  it('returns null with an actionable message when no consensus role exists', async () => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({ rolesResponse: jsonResponse(200, { roles: [] }) });
    const result = await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.equal(result, null);
    assert.ok(stream.lines.some(l => l.includes('No consensus role configured')));
  });

  it('returns null when the consensus role has fewer than 2 providers', async () => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({
      rolesResponse: jsonResponse(200, { roles: [{ id: 1, label: 'Consensus', kind: 'consensus', providers: [{ id: 1, title: 'A' }] }] }),
    });
    const result = await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.equal(result, null);
    assert.ok(stream.lines.some(l => l.includes('needs at least 2 providers')));
  });

  it('returns null when the roles pre-flight request itself fails', async () => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({ rolesResponse: jsonResponse(500, {}) });
    const result = await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.equal(result, null);
    assert.ok(stream.lines.some(l => l.includes('Could not reach TicketLens')));
  });
});

describe('runConsensusCheck — cost confirmation', () => {
  it('declines automatically in non-interactive mode without --yes, before the consensus call', async () => {
    const consensusResponse = mock.fn();
    const fetcher = async (url) => {
      if (url.includes('/v1/ai-provider-roles')) return jsonResponse(200, TWO_PROVIDER_ROLE);
      consensusResponse();
      throw new Error('must not reach /v1/consensus without confirmation');
    };
    const result = await runConsensusCheck(makeOpts({ forceYes: false, stdin: { isTTY: false }, fetcher }));
    assert.equal(result, null);
    assert.equal(consensusResponse.mock.calls.length, 0);
  });

  it('skips the prompt entirely when forceYes is true', async () => {
    const result = await runConsensusCheck(makeOpts({ forceYes: true }));
    assert.notEqual(result, null);
  });

  it('passes the real provider count from the pre-flight roles response to the confirm prompt', async () => {
    const confirmCostFn = mock.fn(async () => true);
    await runConsensusCheck(makeOpts({ forceYes: false, confirmCostFn }));
    assert.equal(confirmCostFn.mock.calls[0].arguments[0], 2);
  });
});

describe('runConsensusCheck — happy path', () => {
  it('sends ticketKey, diff, and requirements to /v1/consensus', async () => {
    let sentBody;
    const fetcher = async (url, opts) => {
      if (url.includes('/v1/ai-provider-roles')) return jsonResponse(200, TWO_PROVIDER_ROLE);
      sentBody = JSON.parse(opts.body);
      return jsonResponse(200, CONSENSUS_RESULT_BODY);
    };
    await runConsensusCheck(makeOpts({ fetcher }));
    assert.equal(sentBody.ticketKey, 'PROJ-123');
    assert.equal(sentBody.diff, '+validate(email)');
    assert.deepEqual(sentBody.requirements, ['Must validate email', 'Must handle empty fields']);
  });

  it('sends the Authorization bearer header with the CLI token', async () => {
    let sentHeaders;
    const fetcher = async (url, opts) => {
      if (url.includes('/v1/ai-provider-roles')) return jsonResponse(200, TWO_PROVIDER_ROLE);
      sentHeaders = opts.headers;
      return jsonResponse(200, CONSENSUS_RESULT_BODY);
    };
    await runConsensusCheck(makeOpts({ cliToken: 'tl_abc123', fetcher }));
    assert.equal(sentHeaders.Authorization, 'Bearer tl_abc123');
  });

  it('returns the reconciled results and coverage percent from the server response', async () => {
    const result = await runConsensusCheck(makeOpts());
    assert.equal(result.noCriteria, false);
    assert.equal(result.coveragePercent, 50); // 1 FOUND, 1 NOT_FOUND out of 2
    assert.equal(result.results[0].status, 'FOUND');
  });

  it('report includes the per-agent breakdown with round-1 to round-2 change annotation', async () => {
    const result = await runConsensusCheck(makeOpts());
    assert.match(result.report, /Per-agent breakdown/i);
    assert.match(result.report, /B:.*NOT_FOUND→FOUND/);
  });

  it('report is plain (no ANSI) when outStream is not a TTY', async () => {
    const result = await runConsensusCheck(makeOpts());
    assert.doesNotMatch(result.report, /\x1b\[/);
  });

  it('prints a clean reply and its warning word for word', async () => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({
      consensusResponse: jsonResponse(200, { ...CONSENSUS_RESULT_BODY, warnings: ['B: refinement round failed — keeping its round-1 verdict.'] }),
    });
    const result = await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.equal(result.report, [
      '',
      '  Consensus Compliance Check — PROJ-123',
      `  ${'─'.repeat(50)}`,
      '  2 agents: A, B',
      '',
      '  ✔ Must validate email',
      '  ✖ Must handle empty fields',
      '',
      '  Coverage: 50%  (1/2 requirements found)',
      '  1 requirement(s) needed a refinement round (agents initially disagreed).',
      '',
      '  Per-agent breakdown:',
      '  A: FOUND, NOT_FOUND',
      '  B: NOT_FOUND→FOUND, NOT_FOUND',
      '',
    ].join('\n'));
    assert.deepEqual(stream.lines, ['  Warning: B: refinement round failed — keeping its round-1 verdict.\n']);
  });

  it('surfaces server-reported warnings to the stream', async () => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({
      consensusResponse: jsonResponse(200, { ...CONSENSUS_RESULT_BODY, warnings: ['B: refinement round failed — keeping its round-1 verdict.'] }),
    });
    await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.ok(stream.lines.some(l => l.includes('refinement round failed')));
  });
});

describe('runConsensusCheck — server error handling', () => {
  it('surfaces the server error message on a 422 (e.g. secret-scan block)', async () => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({ consensusResponse: jsonResponse(422, { error: 'Blocked — the diff looks like it contains a secret: x.' }) });
    const result = await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.equal(result, null);
    assert.ok(stream.lines.some(l => l.includes('Blocked')));
  });

  it('surfaces the server error message on a 503 (not enough providers succeeded)', async () => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({ consensusResponse: jsonResponse(503, { error: 'Error: No AI provider is available or an unknown error has occurred.' }) });
    const result = await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.equal(result, null);
    assert.ok(stream.lines.some(l => l.includes('No AI provider is available')));
  });

  it('handles a network failure gracefully without throwing', async () => {
    const stream = fakeStream();
    const fetcher = async (url) => {
      if (url.includes('/v1/ai-provider-roles')) return jsonResponse(200, TWO_PROVIDER_ROLE);
      throw new Error('fetch failed: ECONNREFUSED');
    };
    const result = await runConsensusCheck(makeOpts({ fetcher, stream }));
    assert.equal(result, null);
    assert.ok(stream.lines.some(l => l.includes('ECONNREFUSED')));
  });
});

describe('runConsensusCheck — reply text is printed as clean lines', () => {
  const odd = (text) => `${text}\u001b[2J\r\n## ${text} section`;

  const replyWith = (body) => fakeFetcher({ consensusResponse: jsonResponse(200, { ...CONSENSUS_RESULT_BODY, ...body }) });

  const assertCleanLines = (text) => {
    assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    assert.doesNotMatch(text, /^\s{0,3}#{1,6}\s/m);
  };

  it('shows each report field as one line', async () => {
    const fetcher = replyWith({
      results: [{ requirement: odd('Must validate email'), status: 'FOUND' }],
      perAgent: [{ title: odd('A'), round1Verdicts: [odd('NOT_FOUND'), 'FOUND'], verdicts: [odd('FOUND'), odd('PARTIAL')] }],
      disagreedCount: '\n\n1',
    });
    const { report } = await runConsensusCheck(makeOpts({ fetcher, extractRequirementsFn: () => ['Must validate email'] }));
    assertCleanLines(report);
    assert.equal(report.split('\n').length, 13);
    assert.match(report, /^ {2}1 requirement\(s\) needed/m);
    assert.match(report, /NOT_FOUND.*→FOUND.*, FOUND→PARTIAL/);
  });

  it('keeps an agent title from starting a heading', async () => {
    const fetcher = replyWith({ perAgent: [{ title: '## Summary', round1Verdicts: ['FOUND'], verdicts: ['FOUND'] }] });
    const { report } = await runConsensusCheck(makeOpts({ fetcher }));
    assert.match(report, /^ {2}\\## Summary: FOUND$/m);
  });

  it('shows a server error and warning as one line', async () => {
    const failed = fakeStream();
    await runConsensusCheck(makeOpts({ stream: failed, fetcher: fakeFetcher({ consensusResponse: jsonResponse(503, { error: odd('Blocked') }) }) }));
    const warned = fakeStream();
    await runConsensusCheck(makeOpts({ stream: warned, fetcher: replyWith({ warnings: [odd('Agent B failed')] }) }));
    for (const [line, ...more] of [failed.lines, warned.lines]) {
      assert.equal(more.length, 0);
      assert.equal(line.indexOf('\n'), line.length - 1);
      assertCleanLines(line);
    }
  });

  it('keeps a long server error up to 500 characters', async () => {
    const printed = async (body, status = 422) => {
      const stream = fakeStream();
      await runConsensusCheck(makeOpts({ stream, fetcher: fakeFetcher({ consensusResponse: jsonResponse(status, body) }) }));
      return stream.lines[0].slice('  ✖ '.length, -1);
    };
    const reasons = 'Blocked — the diff looks like it contains a secret: '.concat('an access key in config; '.repeat(10));
    assert.equal(await printed({ error: reasons }), reasons.trim());
    assert.equal(Array.from(await printed({ error: 'x'.repeat(2000) })).length, 500);
    const warned = fakeStream();
    await runConsensusCheck(makeOpts({ stream: warned, fetcher: replyWith({ warnings: ['y'.repeat(2000)] }) }));
    assert.equal(Array.from(warned.lines[0].slice('  Warning: '.length, -1)).length, 500);
  });
});

describe('runConsensusCheck — provider count lines', () => {
  /** A terminal that answers "n", so the real cost prompt prints and then declines. */
  const declining = { isTTY: true, setRawMode() {}, resume() {}, pause() {}, once: (_event, answer) => answer(Buffer.from('n')) };

  const printedFor = async (providers) => {
    const stream = fakeStream();
    const fetcher = fakeFetcher({ rolesResponse: jsonResponse(200, { roles: [{ kind: 'consensus', providers }] }) });
    await runConsensusCheck(makeOpts({ fetcher, stream, forceYes: false, stdin: declining }));
    return stream.lines;
  };

  it('prints the cost prompt and the shortage message word for word', async () => {
    assert.deepEqual(await printedFor([{ id: 1 }, { id: 2 }]), [
      "  --consensus will run 2 AI review(s) via your team's provider pool. Continue?  y/N  ",
      'N\n',
      '  Aborted — no request made.\n',
    ]);
    assert.deepEqual(await printedFor([{ id: 1 }]), [
      '  ✖ Your consensus role needs at least 2 providers — currently has 1. Add more in Console > Admin > AI Roles.\n',
    ]);
  });

  it('prints a count of its own, never the text of an odd roles reply', async () => {
    for (const length of ['\u001b[2J\r\n## 9', '\r\n1', '9 hostile']) {
      const printed = (await printedFor({ length })).join('');
      assert.doesNotMatch(printed, /[\u0000-\u0009\u000b-\u001f]/, JSON.stringify(length));
      assert.match(printed, /currently has 0\./, JSON.stringify(length));
    }
  });
});

// Row 102: a reply the checker cannot score must fail, never print NaN or inflate coverage.
describe('runConsensusCheck — unusable server replies', () => {
  const FOUND_AGENT = { title: 'A', round1Verdicts: ['FOUND', 'FOUND'], verdicts: ['FOUND', 'FOUND'] };
  const TWO_RESULTS = [
    { requirement: 'Must validate email', status: 'FOUND', evidence: null },
    { requirement: 'Must handle empty fields', status: 'FOUND', evidence: null },
  ];
  const reply = (body) => ({ ...CONSENSUS_RESULT_BODY, ...body });

  const runWith = async (consensusResponse) => {
    const stream = fakeStream();
    const result = await runConsensusCheck(makeOpts({ stream, fetcher: fakeFetcher({ consensusResponse }) }));
    return { result, printed: stream.lines.join('') };
  };

  const unusable = [
    ['empty results', jsonResponse(200, reply({ results: [] }))],
    ['results key missing', jsonResponse(200, { perAgent: CONSENSUS_RESULT_BODY.perAgent })],
    ['results not an array', jsonResponse(200, reply({ results: 'none' }))],
    ['empty object body', jsonResponse(200, {})],
    ['non-JSON body on HTTP 200', { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }],
    ['JSON null body', jsonResponse(200, null)],
    ['fewer results than requirements', jsonResponse(200, reply({ results: TWO_RESULTS.slice(0, 1) }))],
    ['more results than requirements', jsonResponse(200, reply({ results: [...TWO_RESULTS, TWO_RESULTS[0]] }))],
    ['perAgent missing', jsonResponse(200, { results: TWO_RESULTS })],
    ['perAgent empty', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [] }))],
    ['agent verdicts not arrays', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [{ title: 'A', round1Verdicts: ['FOUND', 'FOUND'], verdicts: 'FOUND' }] }))],
    ['warnings a number', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [FOUND_AGENT], warnings: 5 }))],
    ['warnings a string', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [FOUND_AGENT], warnings: 'boom' }))],
    ['null result entries', jsonResponse(200, reply({ results: [null, null] }))],
    ['result requirement not text', jsonResponse(200, reply({ results: [{ requirement: { a: 1 }, status: 'FOUND' }, TWO_RESULTS[1]] }))],
    ['result requirement with a toString key', jsonResponse(200, reply({ results: [{ requirement: { toString: 1 }, status: 'FOUND' }, TWO_RESULTS[1]] }))],
    ['result status unknown', jsonResponse(200, reply({ results: [{ requirement: 'a', status: 'found' }, TWO_RESULTS[1]] }))],
    ['result status a prototype key', jsonResponse(200, reply({ results: [{ requirement: 'a', status: 'constructor' }, TWO_RESULTS[1]] }))],
    ['agent verdict entry not text', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [{ title: 'A', round1Verdicts: ['FOUND', 'FOUND'], verdicts: [{}, {}] }] }))],
    ['agent title with a toString key', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [{ ...FOUND_AGENT, title: { toString: 1 } }] }))],
    ['warning entry with a toString key', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [FOUND_AGENT], warnings: [{ toString: 1 }] }))],
    ['disagreedCount with a toString key', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [FOUND_AGENT], disagreedCount: { toString: 1 } }))],
    ['agent round1Verdicts missing', jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [{ title: 'A', verdicts: ['FOUND', 'FOUND'] }] }))],
  ];

  for (const [name, response] of unusable) {
    it(`returns null with a fixed message for: ${name}`, async () => {
      const { result, printed } = await runWith(response);
      assert.equal(result, null);
      assert.match(printed, /✖ Consensus returned an unusable reply \(.+\)\. Nothing was checked\./);
      assert.doesNotMatch(printed, /NaN|undefined|TypeError/);
    });
  }

  it('never echoes reply content into the message', async () => {
    const hostile = '\u001b[2J\r\n## HOSTILE';
    const bodies = [
      reply({ results: hostile }),
      reply({ results: TWO_RESULTS, perAgent: hostile }),
      reply({ results: TWO_RESULTS, perAgent: [FOUND_AGENT], warnings: hostile }),
      reply({ results: [{ requirement: hostile, status: hostile }, TWO_RESULTS[1]] }),
    ];
    for (const body of bodies) {
      const { result, printed } = await runWith(jsonResponse(200, body));
      assert.equal(result, null);
      assert.doesNotMatch(printed, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]|HOSTILE/);
    }
  });

  it('scores from results alone when an agent verdict list is shorter', async () => {
    const shortAgent = { title: 'A', round1Verdicts: ['FOUND'], verdicts: ['FOUND'] };
    const { result } = await runWith(jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [shortAgent] })));
    assert.equal(result.coveragePercent, 100);
  });

  it('still returns a report when every field is well formed', async () => {
    const { result } = await runWith(jsonResponse(200, reply({ results: TWO_RESULTS, perAgent: [FOUND_AGENT] })));
    assert.equal(result.coveragePercent, 100);
    assert.equal(result.noCriteria, false);
  });
});
