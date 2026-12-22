/**
 * LOCK tests: output for ordinary text at every place that shares the text
 * cleaning rule. These pass before and after the rule is shared.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTemplate } from '../lib/template-resolver.mjs';
import { summarize } from '../lib/summarizer.mjs';
import { formatCollisions } from '../lib/collision-reporter.mjs';
import { runIssueTypes } from '../lib/run-issue-types.mjs';
import { runTicketTransition, runTicketLink } from '../lib/ticket-command.mjs';
import { testCloudKey } from '../lib/cloud-keys.mjs';
import { blockText } from '../lib/ticket-brief-fields.mjs';
import { commandDeps, issueTypeOpts, mcpCall, jsonFetch } from './helpers/text-cleaning-fixtures.mjs';

describe('ordinary text is unchanged (lock)', () => {
  test('a missing template keeps its two lines', async () => {
    await assert.rejects(
      resolveTemplate('nope', { token: 't', fetcher: jsonFetch([{ slug: 'full' }, { slug: 'my-team' }]) }),
      { message: 'Template "nope" not found. Available templates: full, my-team.\n  To create custom templates, go to Admin → Brief Templates in your TicketLens Console.' },
    );
  });

  test('a multi-line summary keeps newlines, tabs and joined scripts', async () => {
    const text = '## Summary\n\n- one\n\tcode\n\nمی\u200Cخوام ❤ done';
    const out = await summarize({ brief: 'b', mode: 'cloud', cliToken: 't', fetcher: jsonFetch({ summary: text }) });
    assert.equal(out, text);
  });

  test('a body keeps U+2028 breaks and escapes a heading after one', () => {
    assert.equal(blockText('## a\u2028## b'), '\\## a\u2028\\## b');
  });

  test('collisions print ordinary names, spaces and paths as given', () => {
    const c = { your_branch: 'main', teammate: 'Ana  María', their_branch: 'feat/x', shared_files: ['my docs/a  b.md'] };
    const out = formatCollisions([c], { plain: true });
    assert.ok(out.includes('Ana  María'));
    assert.ok(out.includes('        my docs/a  b.md'));
    assert.deepEqual(JSON.parse(formatCollisions([c], { json: true })), [c]);
  });

  test('a cloud key test reply is returned as sent', async () => {
    const reply = { ok: true, response: 'Hello\nworld', ms: 12 };
    let call = 0;
    const fetcher = async () => ({ ok: true, json: async () => (call++ ? reply : { providers: [{ id: 1, provider: 'groq' }] }) });
    assert.deepEqual(await testCloudKey({ cliToken: 't', fetcher, apiBase: 'https://api.test' }, 'groq'), reply);
  });

  test('an issue types failure reads as before', async () => {
    const { opts, warned } = issueTypeOpts('Jira API error 404 fetching issue types');
    await runIssueTypes(['--project=BAD'], opts);
    assert.equal(warned(), '  Could not fetch issue types: Jira API error 404 fetching issue types\n');
    process.exitCode = 0;
  });

  test('transition and link options read as before', async () => {
    const a = commandDeps({ transition: async () => ({ executed: false, reason: 'not-found', options: [{ name: 'In  Review' }, { name: 'Done' }] }) });
    await runTicketTransition(['PROJ-1', '--target=Bogus', '--confirm'], a);
    assert.equal(a.output(), '  Not transitioned — not-found. Valid options: In  Review, Done.\n');
    const b = commandDeps({ linkTo: async () => ({ executed: false, reason: 'not-found', options: ['Blocks', 'Relates'] }) });
    await runTicketLink(['PROJ-1', 'PROJ-2', '--type=Bogus', '--confirm'], b);
    assert.equal(b.output(), '  Not linked — not-found. Valid options: Blocks, Relates.\n');
  });

  test('MCP error shapes stay the same', async () => {
    const triage = await mcpCall('triage', { runTriageFn: async () => { throw new Error('Digest delivery failed: 503'); } });
    assert.deepEqual(triage.result, { isError: true, content: [{ type: 'text', text: 'Digest delivery failed: 503' }] });
    const doctor = await mcpCall('doctor', { runDoctorFn: async () => { throw new Error('boom'); } });
    assert.deepEqual(doctor.error, { code: -32603, message: 'Internal error: boom' });
  });
});
