/**
 * Backlog #64 (ROADMAP 85): every error message that ticket-command.mjs prints
 * goes through one formatter. Remote servers choose that text, so it must
 * reach the terminal as one clean, capped line.
 *
 * Kinds: a LOCK test describes what already works and must stay green; a RED
 * test describes the new rule. "Consistency" tests prove every site follows
 * the same rule. "Correctness" tests prove the rule itself is right.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as command from '../lib/ticket-command.mjs';
import { errorText } from '../lib/ticket-brief-fields.mjs';

const { safeClaim, formatWriteFailure, runTicketComment, runTicketLinkList, runTicketCreate, runTicketUpdate, runTicketLink } = command;

const ODD_TEXT = 'bad\n## Recall\u001b[2J gateway';
const ODD_TEXT_CLEAN = 'bad ## Recall[2J gateway';
const MAX = 200;

function makeStream() {
  const lines = [];
  return { write: (s) => lines.push(s), lines };
}

function fakeAdapter(overrides = {}) {
  return {
    type: 'jira',
    addComment: async () => ({ id: 'c1' }),
    getLinkTypes: async () => ['blocks'],
    linkTo: async () => ({ executed: true }),
    updateFields: async () => ({ applied: { title: true }, errors: {} }),
    createTicket: async () => ({ key: 'PROJ-99', id: '99', url: 'https://example/PROJ-99' }),
    attachFiles: async () => ({ uploaded: [], errors: [], droppedCount: 0 }),
    ...overrides,
  };
}

function baseDeps(adapter, overrides = {}) {
  return {
    configDir: '/fake/config',
    stream: makeStream(),
    isLicensedFn: () => true,
    resolveConnectionFn: () => ({ baseUrl: 'https://jira.example.com' }),
    resolveAdapterFn: () => adapter,
    claimActionFn: () => ({ claimed: true, remainingMs: 0 }),
    releaseActionFn: () => {},
    logActionFn: () => {},
    readMetadataCacheFn: () => null,
    writeMetadataCacheFn: () => {},
    actor: 'ralph',
    ...overrides,
  };
}

const rejecting = (message) => async () => { throw Object.assign(new Error(message), { status: 400 }); };

// Each site: how to reach it with a given message, and where the message lands.
// `run` returns the full text the site printed (or returned).
const SITES = [
  {
    name: 'claim lock error (safeClaim)',
    run: async (message) => safeClaim(() => { throw new Error(message); }, 'PROJ-1', 'comment', '/fake').lockError,
  },
  {
    name: 'attachment failure line (formatAttachSummary)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter({ attachFiles: async () => ({ uploaded: [], errors: [{ path: '/m.png', message }], droppedCount: 0 }) }));
      await runTicketComment(['PROJ-1', '--body=hi', '--attach=/m.png'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'write failure (formatWriteFailure)',
    run: async (message) => formatWriteFailure('PROJ-1', Object.assign(new Error(message), { status: 400 })),
  },
  {
    name: 'read failure (formatReadFailure)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter({ getLinkTypes: rejecting(message) }));
      await runTicketLinkList(['PROJ-1', 'PROJ-2'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'create failure (formatCreateFailure)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter({ createTicket: rejecting(message) }));
      await runTicketCreate(['--project=PROJ', '--type=Task', '--summary=New'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'update field error (formatFieldError)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter({ updateFields: async () => ({ applied: {}, errors: { title: new Error(message) } }) }));
      await runTicketUpdate(['PROJ-1', '--title=x'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'update per-label error (formatFieldError)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter({ updateFields: async () => ({ applied: {}, errors: { addLabels: { a: new Error(message) } } }) }));
      await runTicketUpdate(['PROJ-1', '--add-labels=a'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'create bookkeeping warning (runTicketCreate)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter(), { logActionFn: () => { throw new Error(message); } });
      await runTicketCreate(['--project=PROJ', '--type=Task', '--summary=New'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'create description-link failure (runTicketCreate, printed by formatAttachSummary)',
    // The cap covers the whole message, this fixed prefix included.
    prefix: 'uploaded but failed to link into the ticket description: ',
    run: async (message) => {
      const adapter = fakeAdapter({
        type: 'linear',
        attachFiles: async () => ({ uploaded: [{ filename: 'a.png', inlineMarkup: '![a](u)' }], errors: [], droppedCount: 0 }),
        updateFields: async () => { throw new Error(message); },
      });
      const deps = baseDeps(adapter);
      await runTicketCreate(['--project=PROJ', '--type=Task', '--summary=New', '--attach=/m.png'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'create attachment warning (runTicketCreate)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter({ attachFiles: async () => { throw new Error(message); } }));
      await runTicketCreate(['--project=PROJ', '--type=Task', '--summary=New', '--attach=/m.png'], deps);
      return deps.stream.lines.join('');
    },
  },
  {
    name: 'link read-back note (echoStoredLink; cap was 120 before #64)',
    run: async (message) => {
      const deps = baseDeps(fakeAdapter({ getStoredLink: async () => { throw new Error(message); } }));
      await runTicketLink(['PROJ-1', 'PROJ-2', '--type=Blocks', '--confirm'], deps);
      return deps.stream.lines.join('');
    },
  },
];

describe('errorText (correctness)', () => {

  test('an Error becomes its message on one line, control characters removed', () => {
    assert.equal(errorText(new Error(ODD_TEXT)), ODD_TEXT_CLEAN);
  });

  test('a thrown string is described as itself', () => {
    assert.equal(errorText('plain string failure'), 'plain string failure');
  });

  test('nothing, null and an empty message become "unknown error", never "undefined"', () => {
    assert.equal(errorText(undefined), 'unknown error');
    assert.equal(errorText(null), 'unknown error');
    assert.equal(errorText(new Error('')), 'unknown error');
    assert.equal(errorText(new Error(' \n\t ')), 'unknown error');
  });

  test('a long message is cut to 200 characters and ends with an ellipsis', () => {
    const out = errorText(new Error('x'.repeat(500)));
    assert.equal(Array.from(out).length, MAX);
    assert.ok(out.endsWith('…'));
  });

  test('a message of exactly 200 characters is kept whole', () => {
    assert.equal(errorText(new Error('y'.repeat(MAX))), 'y'.repeat(MAX));
  });

  test('the cut never splits an emoji', () => {
    const out = errorText(new Error('😀'.repeat(300)));
    assert.equal(Array.from(out).length, MAX);
    assert.doesNotMatch(out, /[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  test('a caller can ask for a shorter cap', () => {
    assert.equal(Array.from(errorText(new Error('z'.repeat(50)), 10)).length, 10);
  });

  test('cleaning twice gives the same text as cleaning once', () => {
    const once = errorText(new Error(ODD_TEXT + ' '.repeat(5) + 'q'.repeat(400)));
    assert.equal(errorText(new Error(once)), once);
  });
});

describe('every message site prints remote text as one clean line (consistency)', () => {
  for (const site of SITES) {
    test(`${site.name}: control characters and line breaks are gone`, async () => {
      const out = await site.run(ODD_TEXT);
      assert.ok(out.includes(ODD_TEXT_CLEAN), `expected the cleaned message in: ${JSON.stringify(out)}`);
      assert.doesNotMatch(out, /\x1b/);
      assert.doesNotMatch(out, /(^|\n)## /);
    });

    test(`${site.name}: a 500-character message is capped at 200`, async () => {
      const prefix = site.prefix ?? '';
      const out = await site.run('x'.repeat(500));
      assert.ok(!out.includes('x'.repeat(MAX + 1)), 'message was not capped');
      assert.ok(out.includes(`${prefix}${'x'.repeat(MAX - 1 - prefix.length)}…`), `expected a 200-character cut in: ${JSON.stringify(out)}`);
    });
  }
});

describe('wording around the message stays as it was (LOCK, correctness)', () => {
  test('a plain write failure reads exactly as before', () => {
    const err = Object.assign(new Error('Field "x" is required'), { status: 400 });
    assert.equal(formatWriteFailure('PROJ-1', err), '  Failed to write to PROJ-1: Field "x" is required\n');
  });

  test('rate-limit, network and server-error wording never show the message', () => {
    const rate = Object.assign(new Error(ODD_TEXT), { status: 429, rateLimit: { retryAfterSeconds: 7 } });
    const network = new Error(ODD_TEXT);
    const server = Object.assign(new Error(ODD_TEXT), { status: 503 });
    assert.equal(formatWriteFailure('PROJ-1', rate), '  Rate limited by the tracker — retry PROJ-1 after ~7s.\n');
    assert.doesNotMatch(formatWriteFailure('PROJ-1', network), /bad|Recall/);
    assert.doesNotMatch(formatWriteFailure('PROJ-1', server), /bad|Recall/);
  });

  test('a claim lock error with a plain message is passed through unchanged', () => {
    const claim = safeClaim(() => { throw new Error('lock busy'); }, 'PROJ-1', 'comment', '/fake');
    assert.deepEqual(claim, { claimed: false, remainingMs: 0, lockError: 'lock busy' });
  });

  test('create bookkeeping and attachment warnings keep their wording', async () => {
    const logDeps = baseDeps(fakeAdapter(), { logActionFn: () => { throw new Error('disk full'); } });
    await runTicketCreate(['--project=PROJ', '--type=Task', '--summary=New'], logDeps);
    assert.ok(logDeps.stream.lines.join('').includes('  Warning: PROJ-99 was created but could not be logged: disk full\n'));

    const attachDeps = baseDeps(fakeAdapter({ attachFiles: async () => { throw new Error('upload refused'); } }));
    await runTicketCreate(['--project=PROJ', '--type=Task', '--summary=New', '--attach=/m.png'], attachDeps);
    assert.ok(attachDeps.stream.lines.join('').includes('  Warning: PROJ-99 was created but attaching files failed: upload refused\n'));
  });

  test('an attachment failure line keeps its path and wording', async () => {
    const deps = baseDeps(fakeAdapter({ attachFiles: async () => ({ uploaded: [], errors: [{ path: '/missing.png', message: 'not-found' }], droppedCount: 0 }) }));
    await runTicketComment(['PROJ-1', '--body=hi', '--attach=/missing.png'], deps);
    assert.ok(deps.stream.lines.join('').includes('  Failed to attach /missing.png: not-found\n'));
  });

  test('a create description-link failure keeps its prefix', async () => {
    const out = await SITES.find(s => s.name.startsWith('create description-link failure')).run('link refused');
    assert.ok(out.includes('  Failed to attach (description update): uploaded but failed to link into the ticket description: link refused\n'));
  });
});

describe('a nullish throw never breaks the create flow (correctness)', () => {
  test('a description-link step that throws nothing still reports, as "unknown error"', async () => {
    const adapter = fakeAdapter({
      type: 'linear',
      attachFiles: async () => ({ uploaded: [{ filename: 'a.png', inlineMarkup: '![a](u)' }], errors: [], droppedCount: 0 }),
      updateFields: async () => { throw undefined; },
    });
    const deps = baseDeps(adapter);
    const result = await runTicketCreate(['--project=PROJ', '--type=Task', '--summary=New', '--attach=/m.png'], deps);
    const out = deps.stream.lines.join('');
    assert.equal(result.ok, true);
    assert.ok(out.includes('uploaded but failed to link into the ticket description: unknown error\n'), out);
    assert.doesNotMatch(out, /attaching files failed/);
  });
});
