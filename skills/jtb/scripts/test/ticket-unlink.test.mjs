import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runTicketUnlinkList, runTicketUnlink, runUnlinkCommand } from '../lib/ticket-unlink.mjs';

const BLOCKS = { id: '101', type: 'Blocks', forward: true, symmetric: false, sentence: 'PROJ-1 blocks PROJ-2' };
const BLOCKED = { id: '102', type: 'Blocks', forward: false, symmetric: false, sentence: 'PROJ-1 is blocked by PROJ-2' };
const RELATES = { id: '103', type: 'Relates', forward: true, symmetric: true, sentence: 'PROJ-1 relates to PROJ-2' };
const RELATED_BACK = { id: '104', type: 'Relates', forward: false, symmetric: true, sentence: 'PROJ-1 relates to PROJ-2' };

/** A tracker holding `links`; removeLink drops the link it is given. */
function fakeTracker(links, overrides = {}) {
  const state = { links: [...links], removed: [] };
  const adapter = {
    type: 'jira',
    listLinks: async () => ({ links: [...state.links] }),
    removeLink: async (_source, _target, link) => {
      state.removed.push(link.id);
      state.links = state.links.filter((l) => l.id !== link.id);
      return {};
    },
    ...overrides,
  };
  return { adapter, state };
}

function deps(adapter, overrides = {}) {
  const lines = [];
  const claims = [];
  const released = [];
  const logged = [];
  return {
    lines, claims, released, logged,
    text: () => lines.join(''),
    options: {
      configDir: '/fake/config',
      stream: { write: (s) => lines.push(s) },
      isLicensedFn: () => true,
      resolveConnectionFn: () => ({ baseUrl: 'https://x.atlassian.net' }),
      resolveAdapterFn: () => adapter,
      claimActionFn: (key, action) => { claims.push(`${action} ${key}`); return { claimed: true }; },
      releaseActionFn: (key, action) => { released.push(`${action} ${key}`); },
      logActionFn: (entry) => { logged.push(entry); },
      actor: 'tester',
      ...overrides,
    },
  };
}

const run = (args, d) => runTicketUnlink(args, d.options);
const confirmed = (type, a = 'PROJ-1', b = 'PROJ-2') => [a, b, `--type=${type}`, '--confirm'];

describe('runTicketUnlinkList', () => {
  it('lists every link between the pair with the command that removes it, and writes nothing', async () => {
    const { adapter, state } = fakeTracker([BLOCKS, BLOCKED, RELATES]);
    const d = deps(adapter);
    const result = await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    assert.equal(result.ok, true);
    assert.match(d.text(), /PROJ-1 blocks PROJ-2/);
    assert.match(d.text(), /ticketlens unlink PROJ-1 PROJ-2 --type="Blocks" --confirm/);
    assert.match(d.text(), /ticketlens unlink PROJ-2 PROJ-1 --type="Blocks" --confirm/);
    assert.deepEqual(state.removed, []);
    assert.deepEqual(d.claims, []);
  });

  it('says so when the pair has no link', async () => {
    const d = deps(fakeTracker([]).adapter);
    const result = await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    assert.equal(result.ok, true);
    assert.match(d.text(), /No link between PROJ-1 and PROJ-2/);
  });

  it('words the hint for MCP when cliHints is false', async () => {
    const d = deps(fakeTracker([BLOCKS]).adapter);
    await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], { ...d.options, cliHints: false });
    assert.match(d.text(), /ticket_unlink with ticket="PROJ-1", target="PROJ-2", type="Blocks", confirm: true/);
    assert.doesNotMatch(d.text(), /--confirm/);
  });

  it('keeps --profile in the hint', async () => {
    const d = deps(fakeTracker([BLOCKS]).adapter);
    await runTicketUnlinkList(['PROJ-1', 'PROJ-2', '--profile=work'], d.options);
    assert.match(d.text(), /--confirm --profile=work/);
  });

  it('quotes a tracker-supplied type name so a pasted hint cannot run shell code', async () => {
    const evil = { ...BLOCKS, type: 'x"$(id)\u001b[31m', sentence: 'PROJ-1 x PROJ-2' };
    const d = deps(fakeTracker([evil]).adapter);
    await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    assert.doesNotMatch(d.text(), /ticketlens unlink/);
    assert.match(d.text(), /no safe command/);
    assert.ok(!d.text().includes('\u001b'));
  });

  it('encodes hint values for MCP so a type name cannot forge arguments', async () => {
    const d = deps(fakeTracker([{ ...BLOCKS, type: 'B", target="PROJ-9' }]).adapter);
    await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], { ...d.options, cliHints: false });
    assert.match(d.text(), /type="B\\", target=\\"PROJ-9"/);
  });

  it('gives each of two symmetric links the call that removes that one', async () => {
    const d = deps(fakeTracker([RELATES, RELATED_BACK]).adapter);
    await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    const hints = d.text().match(/unlink PROJ-\d PROJ-\d/g);
    assert.deepEqual(hints, ['unlink PROJ-1 PROJ-2', 'unlink PROJ-2 PROJ-1']);
  });

  it('does not deny a link it could not look for', async () => {
    const d = deps({ type: 'linear', listLinks: async () => ({ links: [], truncated: true }) });
    await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    assert.doesNotMatch(d.text(), /No link between/);
    assert.match(d.text(), /none found/i);
  });

  it('gives a paste command for type names with a slash or parentheses', async () => {
    const d = deps(fakeTracker([{ ...BLOCKS, type: 'Problem/Incident (JSM)' }]).adapter);
    await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    assert.match(d.text(), /--type="Problem\/Incident \(JSM\)" --confirm/);
  });

  it('refuses without a Pro licence before reading anything', async () => {
    let read = false;
    const d = deps({ type: 'jira', listLinks: async () => { read = true; return { links: [] }; } }, { isLicensedFn: () => false });
    const result = await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    assert.equal(result.ok, false);
    assert.equal(read, false);
  });

  it('reports a failed read as a read failure, not a write', async () => {
    const d = deps({ type: 'jira', listLinks: async () => { throw new Error('boom'); } });
    const result = await runTicketUnlinkList(['PROJ-1', 'PROJ-2'], d.options);
    assert.equal(result.ok, false);
    assert.doesNotMatch(d.text(), /writing|landed/);
  });
});

describe('runTicketUnlink — removes exactly one link', () => {
  it('removes the forward link and leaves the reverse one and other types', async () => {
    const { adapter, state } = fakeTracker([BLOCKED, BLOCKS, RELATES]);
    const d = deps(adapter);
    const result = await run(confirmed('blocks'), d);
    assert.equal(result.ok, true);
    assert.deepEqual(state.removed, ['101']);
    assert.match(d.text(), /✔ Removed: PROJ-1 blocks PROJ-2/);
  });

  it('matches a symmetric type stored the other way round when there is no forward link', async () => {
    const { adapter, state } = fakeTracker([RELATED_BACK, BLOCKS]);
    const result = await run(confirmed('Relates'), deps(adapter));
    assert.equal(result.ok, true);
    assert.deepEqual(state.removed, ['104']);
  });

  it('prefers the forward link when a symmetric type is stored both ways', async () => {
    const { adapter, state } = fakeTracker([RELATED_BACK, RELATES]);
    await run(confirmed('Relates'), deps(adapter));
    assert.deepEqual(state.removed, ['103']);
  });

  it('audits the removal with target, type and link id', async () => {
    const d = deps(fakeTracker([BLOCKS]).adapter);
    await run(confirmed('Blocks'), d);
    assert.deepEqual(d.logged, [{ ticketKey: 'PROJ-1', action: 'unlink', actor: 'tester', tracker: 'jira', detail: { targetKey: 'PROJ-2', type: 'Blocks', linkId: '101' } }]);
  });

  it('claims the unlink cooldown per pair and type, and frees both link cooldowns on success', async () => {
    const d = deps(fakeTracker([BLOCKS]).adapter);
    await run(confirmed('Blocks'), d);
    assert.deepEqual(d.claims, ['unlink PROJ-1:PROJ-2:blocks']);
    assert.deepEqual(d.released, ['link PROJ-1:PROJ-2', 'link PROJ-2:PROJ-1']);
  });
});

describe('runTicketUnlink — refusals write nothing', () => {
  async function refused(args, links, overrides = {}) {
    const { adapter, state } = fakeTracker(links);
    const d = deps(adapter, overrides);
    const result = await run(args, d);
    assert.equal(result.ok, false);
    assert.deepEqual(state.removed, []);
    assert.deepEqual(d.logged, []);
    return d;
  }

  it('without --confirm', async () => {
    const d = await refused(['PROJ-1', 'PROJ-2', '--type=Blocks'], [BLOCKS]);
    assert.match(d.text(), /without --confirm/);
    assert.deepEqual(d.claims, []);
  });

  it('without --type', async () => {
    const d = await refused(['PROJ-1', 'PROJ-2', '--confirm'], [BLOCKS]);
    assert.match(d.text(), /Usage/);
  });

  it('for a type the pair does not have, listing what it does have', async () => {
    const d = await refused(confirmed('Cloners'), [BLOCKS]);
    assert.match(d.text(), /no "Cloners" link/i);
    assert.match(d.text(), /PROJ-1 blocks PROJ-2/);
    assert.deepEqual(d.released, ['unlink PROJ-1:PROJ-2:cloners']);
  });

  it('for the wrong direction, printing the swapped command', async () => {
    const d = await refused(confirmed('Blocks'), [BLOCKED]);
    assert.match(d.text(), /ticketlens unlink PROJ-2 PROJ-1 --type="Blocks" --confirm/);
  });

  it('when two links match', async () => {
    const d = await refused(confirmed('Blocks'), [BLOCKS, { ...BLOCKS, id: '105' }]);
    assert.match(d.text(), /2 links/);
  });

  it('when the list was truncated and nothing matched', async () => {
    const adapter = { type: 'linear', listLinks: async () => ({ links: [], truncated: true }), removeLink: async () => assert.fail('must not write') };
    const d = deps(adapter);
    const result = await run(confirmed('blocks'), d);
    assert.equal(result.ok, false);
    assert.match(d.text(), /too many links/i);
  });

  it('without a Pro licence', async () => {
    await refused(confirmed('Blocks'), [BLOCKS], { isLicensedFn: () => false });
  });

  it('while the cooldown is claimed', async () => {
    const d = await refused(confirmed('Blocks'), [BLOCKS], { claimActionFn: () => ({ claimed: false, remainingMs: 3000 }) });
    assert.match(d.text(), /Skipped/);
  });

  it('for a malformed ticket key', async () => {
    await refused(confirmed('Blocks', 'PROJ-1', '../x'), [BLOCKS]);
  });
});

describe('runTicketUnlink — never claims success without proof', () => {
  it('fails when the link is still there afterwards', async () => {
    const d = deps(fakeTracker([BLOCKS], { removeLink: async () => ({}) }).adapter);
    const result = await run(confirmed('Blocks'), d);
    assert.equal(result.ok, false);
    assert.match(d.text(), /still/i);
    assert.doesNotMatch(d.text(), /✔/);
  });

  it('prints no success mark when the read-back fails', async () => {
    let reads = 0;
    const d = deps(fakeTracker([BLOCKS], {
      listLinks: async () => { if (++reads > 1) throw new Error('down'); return { links: [BLOCKS] }; },
    }).adapter);
    const result = await run(confirmed('Blocks'), d);
    assert.deepEqual(result, { ok: false, reason: 'unverified' });
    assert.match(d.text(), /could not verify/i);
    assert.doesNotMatch(d.text(), /✔/);
    assert.equal(d.logged.length, 1);
  });

  it('releases the claim and logs nothing when the delete throws', async () => {
    const d = deps(fakeTracker([BLOCKS], { removeLink: async () => { throw Object.assign(new Error('no permission'), { status: 401 }); } }).adapter);
    const result = await run(confirmed('Blocks'), d);
    assert.equal(result.ok, false);
    assert.deepEqual(d.released, ['unlink PROJ-1:PROJ-2:blocks']);
    assert.deepEqual(d.logged, []);
    assert.match(d.text(), /no permission/);
  });

  it('reports a half-done removal as a failure, and still audits it', async () => {
    const d = deps(fakeTracker([BLOCKS], { removeLink: async () => ({ partial: 'PROJ-1 is still closed.' }) }).adapter);
    const result = await run(confirmed('Blocks'), d);
    assert.equal(result.ok, false);
    assert.match(d.text(), /PROJ-1 is still closed/);
    assert.equal(d.logged.length, 1);
  });

  it('says when the ticket was reopened', async () => {
    const { adapter } = fakeTracker([BLOCKS]);
    const remove = adapter.removeLink;
    adapter.removeLink = async (...args) => ({ ...(await remove(...args)), reopened: true });
    const d = deps(adapter);
    await run(confirmed('Blocks'), d);
    assert.match(d.text(), /Reopened PROJ-1/);
  });

  it('still says the ticket was reopened when the read-back fails', async () => {
    let reads = 0;
    const d = deps(fakeTracker([BLOCKS], {
      listLinks: async () => { if (++reads > 1) throw new Error('down'); return { links: [BLOCKS] }; },
      removeLink: async () => ({ reopened: true }),
    }).adapter);
    await run(confirmed('Blocks'), d);
    assert.match(d.text(), /Reopened PROJ-1/);
  });

  it('verifies the removal even when the audit log cannot be written', async () => {
    const d = deps(fakeTracker([BLOCKS]).adapter, { logActionFn: () => { throw new Error('disk full'); } });
    const result = await run(confirmed('Blocks'), d);
    assert.equal(result.ok, true);
    assert.match(d.text(), /audit log.*disk full/i);
    assert.match(d.text(), /✔ Removed/);
  });
});

describe('runTicketUnlink — a lost reply to a removal that would reopen the ticket', () => {
  async function fail(error, link = { ...BLOCKS, reopen: true }, extra = {}) {
    const d = deps(fakeTracker([link], { removeLink: async () => { throw error; } }).adapter);
    await runTicketUnlink(confirmed('Blocks'), { ...d.options, ...extra });
    return d.text();
  }
  const serverError = Object.assign(new Error('bad gateway'), { status: 502 });

  it('warns the ticket may still be closed, with the command that reopens it', async () => {
    for (const error of [new Error('socket hang up'), serverError]) {
      const text = await fail(error);
      assert.match(text, /PROJ-1 may still be closed/);
      assert.match(text, /ticketlens transition PROJ-1 --target="open" --confirm/);
    }
  });

  it('keeps --profile in that command, and words it for MCP', async () => {
    const d = deps(fakeTracker([{ ...BLOCKS, reopen: true }], { removeLink: async () => { throw serverError; } }).adapter);
    await runTicketUnlink([...confirmed('Blocks'), '--profile=work'], d.options);
    assert.match(d.text(), /--confirm --profile=work/);
    assert.match(await fail(serverError, undefined, { cliHints: false }), /ticket_transition with ticket="PROJ-1", target="open", confirm: true/);
  });

  it('prints no command, rather than one for another profile, when the profile cannot be pasted', async () => {
    const d = deps(fakeTracker([{ ...BLOCKS, reopen: true }], { removeLink: async () => { throw serverError; } }).adapter);
    await runTicketUnlink([...confirmed('Blocks'), '--profile=R&D'], d.options);
    assert.match(d.text(), /may still be closed/);
    assert.match(d.text(), /same --profile/);
    assert.doesNotMatch(d.text(), /ticketlens transition/);
  });

  it('gives the same working command when the removal landed but the reopen did not', async () => {
    const run = async (args, extra = {}) => {
      const d = deps(fakeTracker([BLOCKS], { removeLink: async () => ({ partial: 'PROJ-1 was not confirmed reopened.' }) }).adapter);
      await runTicketUnlink(args, { ...d.options, ...extra });
      return d.text();
    };
    assert.match(await run([...confirmed('Blocks'), '--profile=work']), /not confirmed reopened[\s\S]*ticketlens transition PROJ-1 --target="open" --confirm --profile=work/);
    assert.match(await run(confirmed('Blocks'), { cliHints: false }), /ticket_transition with ticket="PROJ-1", target="open", confirm: true/);
  });

  it('says nothing about reopening when the tracker refused, or the removal reopens nothing', async () => {
    assert.doesNotMatch(await fail(Object.assign(new Error('denied'), { status: 403 })), /still be closed/);
    assert.doesNotMatch(await fail(serverError, BLOCKS), /still be closed/);
  });
});

describe('runUnlinkCommand — which of list or remove the CLI runs', () => {
  async function route(args) {
    const { adapter, state } = fakeTracker([BLOCKS]);
    const d = deps(adapter);
    const result = await runUnlinkCommand(args, d.options);
    return { result, state, text: d.text() };
  }

  it('lists with neither --type nor --confirm', async () => {
    const { result, state, text } = await route(['PROJ-1', 'PROJ-2']);
    assert.equal(result.ok, true);
    assert.match(text, /remove:/);
    assert.deepEqual(state.removed, []);
  });

  it('refuses --type without --confirm', async () => {
    const { result, state } = await route(['PROJ-1', 'PROJ-2', '--type=Blocks']);
    assert.equal(result.ok, false);
    assert.deepEqual(state.removed, []);
  });

  it('removes with both', async () => {
    assert.deepEqual((await route(confirmed('Blocks'))).state.removed, ['101']);
  });

  it('fails, not lists, for a removal typed in a form it does not read', async () => {
    for (const args of [['PROJ-1', 'PROJ-2', '--type', 'Blocks', '--confirm'], ['PROJ-1', 'PROJ-2', '--confirm']]) {
      const { result, state, text } = await route(args);
      assert.equal(result.ok, false);
      assert.match(text, /Usage/);
      assert.deepEqual(state.removed, []);
    }
  });
});
