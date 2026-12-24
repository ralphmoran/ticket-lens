import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMcpServer } from '../lib/mcp-server.mjs';

/**
 * Drives runMcpServer with fake stdin/stdout PassThrough streams: writes
 * each request as one JSON-RPC line, ends stdin, waits for the server to
 * finish (mirrors the spec's real lifecycle — client closes stdin to end
 * the session), then hands back every line the server wrote to "stdout".
 */
async function drive(requests, opts = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stdoutChunks = [];
  stdout.on('data', (chunk) => stdoutChunks.push(chunk));

  const serverDone = runMcpServer({ stdin, stdout, ...opts });

  for (const req of requests) {
    stdin.write(JSON.stringify(req) + '\n');
  }
  stdin.end();

  await serverDone;
  const raw = Buffer.concat(stdoutChunks).toString('utf8');
  const lines = raw.split('\n').filter(Boolean);
  return { raw, lines, messages: lines.map((l) => JSON.parse(l)) };
}

function freshConfigDir() {
  return mkdtempSync(join(tmpdir(), 'ticketlens-mcp-'));
}

describe('mcp-server', () => {
  let configDir;
  beforeEach(() => { configDir = freshConfigDir(); });
  afterEach(() => { rmSync(configDir, { recursive: true, force: true }); });

  describe('stdout purity (protocol MUST — spec: server MUST NOT write anything to stdout that is not a valid MCP message)', () => {
    it('every line written to stdout is valid JSON with a jsonrpc field, for a full mixed session', async () => {
      const { lines } = await drive(
        [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'x', body: 'y' } } },
        ],
        { configDir },
      );
      assert.ok(lines.length >= 3, 'must have produced at least one response per request');
      for (const line of lines) {
        const parsed = JSON.parse(line); // throws (test fails) if any line isn't valid JSON
        assert.equal(parsed.jsonrpc, '2.0');
      }
    });
  });

  describe('initialize', () => {
    it('returns protocolVersion, capabilities.tools, and serverInfo', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }], { configDir });
      const [msg] = messages;
      assert.equal(msg.id, 1);
      assert.equal(typeof msg.result.protocolVersion, 'string');
      assert.ok(msg.result.capabilities.tools, 'must advertise tools capability');
      assert.equal(typeof msg.result.serverInfo.name, 'string');
      assert.equal(typeof msg.result.serverInfo.version, 'string');
    });
  });

  describe('tools/list', () => {
    it('returns exactly fetch, recall_add, recall_search, ticket_comment, ticket_transition with valid JSON Schema params', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      const names = messages[0].result.tools.map((t) => t.name).sort();
      assert.deepEqual(names, ['collisions', 'compliance', 'doctor', 'fetch', 'history', 'issue_types', 'ledger', 'pr', 'recall_add', 'recall_delete', 'recall_search', 'recall_update', 'review', 'standup', 'stats', 'ticket_assign', 'ticket_comment', 'ticket_create', 'ticket_duplicates', 'ticket_link', 'ticket_parent', 'ticket_plan', 'ticket_search', 'ticket_timesheet', 'ticket_transition', 'ticket_unlink', 'ticket_update', 'ticket_worklog', 'ticket_worklogs', 'triage', 'why']);
      for (const tool of messages[0].result.tools) {
        assert.equal(tool.inputSchema.type, 'object');
        assert.ok(tool.inputSchema.properties, `${tool.name} must declare input properties`);
      }
    });

    it('L-8: ticket_update\'s description states the "at least one field required" precondition, matching the CLI help — previously only the CLI stated it', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      const ticketUpdate = messages[0].result.tools.find((t) => t.name === 'ticket_update');
      assert.match(ticketUpdate.description, /at least one field is required/i);
    });

    it('recall_add\'s tags property guides the caller toward content-specific tags, not generic project/category labels', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      const recallAdd = messages[0].result.tools.find((t) => t.name === 'recall_add');
      const tagsDesc = recallAdd.inputSchema.properties.tags.description;
      assert.ok(tagsDesc.length > 'Optional tags.'.length, 'must be more than a bare placeholder description');
      assert.match(tagsDesc, /content|body|specific/i);
    });

    it('L-12: recall_add\'s tags property also warns against tags that just restate the title or aren\'t traceable to the body', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      const recallAdd = messages[0].result.tools.find((t) => t.name === 'recall_add');
      const tagsDesc = recallAdd.inputSchema.properties.tags.description;
      assert.match(tagsDesc, /restates? the title/i);
    });

    it('ticket_duplicates warns an empty result can be a false negative, not just that matches can be imprecise (M-11)', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      const dup = messages[0].result.tools.find((t) => t.name === 'ticket_duplicates');
      assert.match(dup.description, /miss|not a guarantee/i);
    });

    it('backlog #19: recall_add\'s attachments property states it syncs to Console with the note, superseding backlog #16\'s local-only wording', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      const recallAdd = messages[0].result.tools.find((t) => t.name === 'recall_add');
      const attachDesc = recallAdd.inputSchema.properties.attachments.description;
      assert.match(attachDesc, /sync/i);
      assert.doesNotMatch(attachDesc, /never (be )?(pushed|synced)/i);
    });
  });

  describe('tools/call fetch', () => {
    it('happy path: forwards ticket/profile/depth and returns a non-error result with the brief, without touching real stdout', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('PROJ-1: Login broken\n\nSteps to reproduce...\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch', arguments: { ticket: 'PROJ-1', profile: 'work', depth: 2 } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Login broken'));
      assert.deepEqual(seen, ['PROJ-1', '--profile=work', '--depth=2']);
    });

    it('omits --profile and --depth when not given', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('brief\n');
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['PROJ-1']);
    });

    it('missing ticket returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runFetchTicketFn = async () => { called = true; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch', arguments: {} } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('a failure (print never receives the brief) maps to a JSON-RPC tool error carrying the printErr message', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('Error: "BAD" is not a valid ticket key. Expected format: PROJ-123\n');
        // print is never called — this is the real function's actual failure contract.
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch', arguments: { ticket: 'BAD' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /not a valid ticket key/);
    });

    it('regression guard: informational printErr chatter alongside a real brief must NOT be misread as failure — runFetchTicket writes cache-hit/download-progress notices via printErr on every successful call, not just failures', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('  ○ PROJ-1 · from cache (2m)  ·  --no-cache to refresh\n\n');
        opts.printErr('Downloading 1 attachment…\n  ✓ 1 downloaded\n\n');
        opts.print('PROJ-1: Login broken\n\nSteps to reproduce...\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Login broken'));
    });

    it('CRITICAL regression guard: a ticket argument of literally "--help" must not leak fetch-ticket.mjs\'s help text to real stdout — must route through the real (unmocked) run()\'s injected print, never desyncing the JSON-RPC channel', async () => {
      const origWrite = process.stdout.write;
      const realStdoutChunks = [];
      process.stdout.write = (s) => { realStdoutChunks.push(String(s)); return origWrite.call(process.stdout, s); };
      let messages;
      try {
        ({ messages } = await drive(
          [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch', arguments: { ticket: '--help' } } }],
          { configDir },
        ));
      } finally {
        process.stdout.write = origWrite;
      }
      assert.ok(
        !realStdoutChunks.some((s) => s.includes('ticketlens <TICKET-KEY>')),
        'help text must never reach real stdout — it would desync the JSON-RPC channel',
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /ticketlens <TICKET-KEY>/);
    });
  });

  describe('tools/call compliance', () => {
    it('happy path: forwards ticket/profile as a compliance dispatch and returns a non-error result with the report, without touching real stdout', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('  Compliance Check — PROJ-1\n  Coverage: 90%\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: 'PROJ-1', profile: 'work' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Coverage: 90%'));
      assert.deepEqual(seen, ['compliance', 'PROJ-1', '--profile=work']);
    });

    it('omits --profile when not given', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('report\n');
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['compliance', 'PROJ-1']);
    });

    it('consensus: true appends --consensus and --yes — MCP has no TTY to answer the interactive cost prompt', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('report\n');
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: 'PROJ-1', consensus: true } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['compliance', 'PROJ-1', '--consensus', '--yes']);
    });

    it('omits --consensus/--yes when consensus is false or absent', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('report\n');
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: 'PROJ-1', consensus: false } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['compliance', 'PROJ-1']);
    });

    it('missing ticket returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runFetchTicketFn = async () => { called = true; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: {} } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('a failure (print never receives the report) maps to a JSON-RPC tool error carrying the printErr message', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('Error: No Jira credentials found. Run \'ticketlens init\' or set JIRA_BASE_URL + JIRA_API_TOKEN.\n');
        // print is never called — this is the real function's actual failure contract.
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /No Jira credentials/);
    });

    it('a below-threshold coverage report is still a successful tool call — the CLI signals fail/pass via process.exitCode, which this tool never reads; the report content itself is what tells the caller coverage is low', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.print('  Compliance Check — PROJ-1\n  Coverage: 40%\n  Missing: error handling, retry logic\n');
        process.exitCode = 1; // real dispatch sets this on below-threshold; the MCP wrapper must not read it
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      process.exitCode = undefined;
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Coverage: 40%'));
    });

    it('the license/usage-gate case (no report printed) surfaces as isError with the upgrade-prompt text from printErr', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('  ◆ --compliance requires Pro\n  Upgrade: https://ticketlens.dev/upgrade\n');
        process.exitCode = 1;
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      process.exitCode = undefined;
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /requires Pro/);
    });

    it('CRITICAL regression guard: a ticket argument of literally "--help" must not leak fetch-ticket.mjs\'s help text to real stdout — same shared run(), reached via the compliance dispatch', async () => {
      const origWrite = process.stdout.write;
      const realStdoutChunks = [];
      process.stdout.write = (s) => { realStdoutChunks.push(String(s)); return origWrite.call(process.stdout, s); };
      let messages;
      try {
        ({ messages } = await drive(
          [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compliance', arguments: { ticket: '--help' } } }],
          { configDir },
        ));
      } finally {
        process.stdout.write = origWrite;
      }
      assert.ok(
        !realStdoutChunks.some((s) => s.includes('ticketlens <TICKET-KEY>')),
        'help text must never reach real stdout — it would desync the JSON-RPC channel',
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /ticketlens <TICKET-KEY>/);
    });
  });

  describe('tools/call review', () => {
    it('happy path: forwards base/profile as a review dispatch and returns a non-error result with the markdown', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('## PR Review Context\n\n### Changed files (2)\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review', arguments: { base: 'develop', profile: 'work' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('PR Review Context'));
      assert.deepEqual(seen, ['review', '--base=develop', '--profile=work']);
    });

    it('branch is an alias for base — forwarded as --branch= when base is omitted', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('## PR Review Context\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review', arguments: { branch: 'develop' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['review', '--branch=develop']);
    });

    it('base wins when both base and branch are given', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('## PR Review Context\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review', arguments: { base: 'develop', branch: 'main' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['review', '--base=develop']);
    });

    it('omits every flag when no args given, forwarding only the subcommand', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('## PR Review Context\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review', arguments: {} } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['review']);
    });

    it('a failure (print never receives the markdown) maps to a JSON-RPC tool error carrying the printErr message', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('✖ Profile "nonexistent" not found.\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review', arguments: { profile: 'nonexistent' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /not found/);
    });
  });

  describe('tools/call standup', () => {
    it('happy path: forwards since/format/profile and returns a non-error result with the markdown', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('## Standup — Mon\n\n- PROJ-1: add login\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'standup', arguments: { since: '48', format: 'pr', profile: 'work' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('add login'));
      assert.deepEqual(seen, ['standup', '--since=48', '--format=pr', '--profile=work']);
    });

    it('omits every flag when no args given, forwarding only the subcommand', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('## Standup\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'standup', arguments: {} } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['standup']);
    });

    it('a failure (print never receives the markdown) maps to a JSON-RPC tool error carrying the printErr message', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('✖ Invalid --format value: "bogus". Expected: standup or pr\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'standup', arguments: { format: 'bogus' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /Invalid --format/);
    });
  });

  describe('tools/call pr', () => {
    it('happy path: forwards ticket/profile as a pr dispatch and returns a non-error result with the markdown', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('# PROJ-1\n\n### What changed\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr', arguments: { ticket: 'PROJ-1', profile: 'work' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('What changed'));
      assert.deepEqual(seen, ['pr', 'PROJ-1', '--profile=work']);
    });

    it('omits --profile when not given', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('brief\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['pr', 'PROJ-1']);
    });

    it('forwards --open when open: true (backlog #27)', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('Opening: https://github.com/acme/widgets/compare/main...x?expand=1\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr', arguments: { ticket: 'PROJ-1', open: true } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['pr', 'PROJ-1', '--open']);
    });

    it('omits --open when open: false or absent', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('brief\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr', arguments: { ticket: 'PROJ-1', open: false } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['pr', 'PROJ-1']);
    });

    it('missing ticket returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runFetchTicketFn = async () => { called = true; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr', arguments: {} } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('a failure (print never receives the markdown) maps to a JSON-RPC tool error carrying the printErr message', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('Error: No Jira credentials found. Run \'ticketlens init\' or set JIRA_BASE_URL + JIRA_API_TOKEN.\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /No Jira credentials/);
    });

    it('CRITICAL regression guard: a ticket argument of literally "--help" must not leak fetch-ticket.mjs\'s help text to real stdout — same shared run(), reached via the pr dispatch', async () => {
      const origWrite = process.stdout.write;
      const realStdoutChunks = [];
      process.stdout.write = (s) => { realStdoutChunks.push(String(s)); return origWrite.call(process.stdout, s); };
      let messages;
      try {
        ({ messages } = await drive(
          [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr', arguments: { ticket: '--help' } } }],
          { configDir },
        ));
      } finally {
        process.stdout.write = origWrite;
      }
      assert.ok(
        !realStdoutChunks.some((s) => s.includes('ticketlens <TICKET-KEY>')),
        'help text must never reach real stdout — it would desync the JSON-RPC channel',
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /ticketlens <TICKET-KEY>/);
    });
  });

  describe('tools/call ledger', () => {
    it('happy path: defaults to json format when no format given, and returns a non-error result with the export', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('{"records":[],"exportedAt":"2026-08-14T00:00:00.000Z","signature":"abc"}\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ledger', arguments: {} } }],
        { configDir, runFetchTicketFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('exportedAt'));
      assert.deepEqual(seen, ['ledger']);
    });

    it('forwards format:"csv" as --format=csv', async () => {
      let seen;
      const runFetchTicketFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('ts,ticketKey\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ledger', arguments: { format: 'csv' } } }],
        { configDir, runFetchTicketFn },
      );
      assert.deepEqual(seen, ['ledger', '--format=csv']);
    });

    it('the license-gate case (no export printed) surfaces as isError with the upgrade-prompt text from printErr', async () => {
      const runFetchTicketFn = async (cmdArgs, opts) => {
        opts.printErr('  ◆ ledger requires Pro\n  Upgrade: https://ticketlens.dev/upgrade\n');
        process.exitCode = 1;
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ledger', arguments: {} } }],
        { configDir, runFetchTicketFn },
      );
      process.exitCode = undefined;
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /requires Pro/);
    });
  });

  describe('tools/call triage', () => {
    it('happy path: forwards every field to CLI flags, always forcing --plain, and returns the summary', async () => {
      let seen;
      const runTriageFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('3 tickets need attention\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'triage', arguments: {
          profile: 'work', stale: 3, status: ['QA', 'Code Review'], sort: 'age',
          save: '/tmp/x.txt', all: true, digest: false,
          assignee: 'jane', sprint: 'Sprint 4', export: 'csv',
          project: 'PROJ', label: ['urgent', 'backend'], priority: 'High',
        } } }],
        { configDir, runTriageFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('3 tickets need attention'));
      assert.deepEqual(seen, [
        '--plain', '--profile=work', '--stale=3', '--status=QA,Code Review', '--sort=age',
        '--save=/tmp/x.txt', '--all', '--assignee=jane', '--sprint=Sprint 4', '--export=csv',
        '--project=PROJ', '--label=urgent,backend', '--priority=High',
      ]);
    });

    it('omits every optional flag when not given, forwarding only --plain', async () => {
      let seen;
      const runTriageFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('All clear\n');
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'triage', arguments: {} } }],
        { configDir, runTriageFn },
      );
      assert.deepEqual(seen, ['--plain']);
    });

    it('a failure (print never receives a summary) maps to a JSON-RPC tool error carrying the stream message', async () => {
      const runTriageFn = async (cmdArgs, opts) => {
        opts.stream.write('Error: Could not determine Jira profile.\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'triage', arguments: {} } }],
        { configDir, runTriageFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /Could not determine Jira profile/);
    });

    it('a failure with nothing captured anywhere falls back to a generic error, never a false success', async () => {
      const runTriageFn = async () => {};
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'triage', arguments: {} } }],
        { configDir, runTriageFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /triage failed/);
    });

    it('a thrown error (e.g. from the digest deliverer) is caught and returned as a JSON-RPC tool error, not an internal error', async () => {
      const runTriageFn = async () => { throw new Error('Digest delivery failed: 503'); };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'triage', arguments: { digest: true } } }],
        { configDir, runTriageFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /Digest delivery failed/);
      assert.equal(messages[0].error, undefined, 'must be a normal tool result, not a JSON-RPC protocol-level error');
    });

    it('regression guard: --digest succeeds silently on stdout by design — empty print must NOT be misread as failure', async () => {
      const runTriageFn = async () => {
        // Real digest behavior: delivers to the backend, calls neither print nor stream on success.
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'triage', arguments: { digest: true } } }],
        { configDir, runTriageFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /Digest delivered/);
    });

    it('a --digest gate rejection (captured in stream, not print) still maps to isError, unlike the silent-success case', async () => {
      const runTriageFn = async (cmdArgs, opts) => {
        opts.stream.write('  ◆ --digest requires Pro\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'triage', arguments: { digest: true } } }],
        { configDir, runTriageFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /--digest requires Pro/);
    });
  });

  describe('tools/call stats', () => {
    it('happy path: forwards profile/days/format and returns the report', async () => {
      let seen;
      const runStatsFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('Avg response time  4.2h\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stats', arguments: { profile: 'work', days: 14, format: 'json' } } }],
        { configDir, runStatsFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Avg response time'));
      assert.deepEqual(seen, ['--profile=work', '--days=14', '--format=json']);
    });

    it('omits every optional flag when not given', async () => {
      let seen;
      const runStatsFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('ok\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stats', arguments: {} } }],
        { configDir, runStatsFn },
      );
      assert.deepEqual(seen, []);
    });

    it('a failure (print never receives a report) maps to a JSON-RPC tool error carrying the warn message', async () => {
      const runStatsFn = async (cmdArgs, opts) => {
        opts.warn('Error: --days must be between 1 and 30, got: 99\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stats', arguments: { days: 99 } } }],
        { configDir, runStatsFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /--days must be between 1 and 30/);
    });

    it('a failure with nothing captured anywhere falls back to a generic error, never a false success', async () => {
      const runStatsFn = async () => {};
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stats', arguments: {} } }],
        { configDir, runStatsFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /stats failed/);
    });
  });

  describe('tools/call issue_types', () => {
    it('happy path: forwards profile/refresh/format and returns the report', async () => {
      let seen;
      const runIssueTypesFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('PROD  Task, Bug\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'issue_types', arguments: { profile: 'work', refresh: true, format: 'json' } } }],
        { configDir, runIssueTypesFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('PROD'));
      assert.deepEqual(seen, ['--profile=work', '--refresh', '--format=json']);
    });

    it('omits every optional flag when not given', async () => {
      let seen;
      const runIssueTypesFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('ok\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'issue_types', arguments: {} } }],
        { configDir, runIssueTypesFn },
      );
      assert.deepEqual(seen, []);
    });

    it('forwards project as --project=KEY', async () => {
      let seen;
      const runIssueTypesFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('ok\n'); };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'issue_types', arguments: { project: 'PROD' } } }],
        { configDir, runIssueTypesFn },
      );
      assert.deepEqual(seen, ['--project=PROD']);
    });

    it('a failure (print never receives a report) maps to a JSON-RPC tool error carrying the warn message', async () => {
      const runIssueTypesFn = async (cmdArgs, opts) => {
        opts.warn('  Issue types are not available for this tracker (linear) — only Jira exposes per-project issue types.\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'issue_types', arguments: {} } }],
        { configDir, runIssueTypesFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /not available for this tracker/);
    });

    it('a failure with nothing captured anywhere falls back to a generic error, never a false success', async () => {
      const runIssueTypesFn = async () => {};
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'issue_types', arguments: {} } }],
        { configDir, runIssueTypesFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /issue-types failed/);
    });
  });

  describe('tools/call history', () => {
    it('happy path: forwards ticket and returns the timeline', async () => {
      let seen;
      const runHistoryFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('History for PROJ-1 (2 entries)\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'history', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runHistoryFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('History for PROJ-1'));
      assert.deepEqual(seen, ['PROJ-1']);
    });

    it('rejects a missing ticket argument before ever calling runHistoryFn', async () => {
      let called = false;
      const runHistoryFn = async () => { called = true; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'history', arguments: {} } }],
        { configDir, runHistoryFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /Missing required argument: ticket/);
      assert.equal(called, false);
    });

    it('CRITICAL regression guard: a ticket argument of literally "--help" must not leak help text to real stdout — it must route through the real (unmocked) runHistory\'s injected print, never desyncing the JSON-RPC channel', async () => {
      // Patches real process.stdout.write to inspect content, not mere
      // occurrence — `node --test`'s own reporter writes to real stdout
      // asynchronously during this await, which is unrelated noise. The
      // actual regression signature is the distinctive help text leaking
      // onto that stream; anything else here is the test runner itself.
      const origWrite = process.stdout.write;
      const realStdoutChunks = [];
      process.stdout.write = (s) => { realStdoutChunks.push(String(s)); return origWrite.call(process.stdout, s); };
      let messages;
      try {
        ({ messages } = await drive(
          [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'history', arguments: { ticket: '--help' } } }],
          { configDir },
        ));
      } finally {
        process.stdout.write = origWrite;
      }
      assert.ok(
        !realStdoutChunks.some((s) => s.includes('ticketlens history TICKET-KEY')),
        'help text must never reach real stdout — it would desync the JSON-RPC channel',
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /ticketlens history TICKET-KEY/);
    });

    it('regression guard: a Pro-gate rejection surfaces the real upgrade-prompt text through the injected warn, not a generic fallback (same leak class fixed for compliance/pr)', async () => {
      const runHistoryFn = async (cmdArgs, opts) => {
        opts.warn('  ◆ ticketlens history requires Pro\n');
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'history', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runHistoryFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /requires Pro/);
    });

    it('a failure with nothing captured anywhere falls back to a generic error, never a false success', async () => {
      const runHistoryFn = async () => {};
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'history', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runHistoryFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /history failed/);
    });
  });

  describe('tools/call collisions', () => {
    it('happy path: forwards json/plain and returns the report on ok:true', async () => {
      let seen;
      const runCollisionsFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.print('2 collisions found\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'collisions', arguments: { json: true } } }],
        { configDir, runCollisionsFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('2 collisions found'));
      assert.deepEqual(seen, ['--json']);
    });

    it('omits both flags when neither json nor plain is given', async () => {
      let seen;
      const runCollisionsFn = async (cmdArgs, opts) => { seen = cmdArgs; opts.print('none\n'); return { ok: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'collisions', arguments: {} } }],
        { configDir, runCollisionsFn },
      );
      assert.deepEqual(seen, []);
    });

    it('regression guard: a print-only failure (403/401/network error, never warn) still maps to isError via the returned {ok}, not the print-received-content heuristic used by other tools', async () => {
      const runCollisionsFn = async (cmdArgs, opts) => {
        opts.print('  ✗ collisions requires a Team license.\n');
        return { ok: false, status: 403 };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'collisions', arguments: {} } }],
        { configDir, runCollisionsFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /requires a Team license/);
    });
  });

  describe('tools/call recall_add', () => {
    it('happy path: writes a note and returns a non-error result without touching real stdout', async () => {
      let written;
      const runNoteAddFn = async (cmdArgs, opts) => {
        written = { cmdArgs, opts };
        opts.stream.write('  Saved note "x" (fake-id.md)\n');
        return { written: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'A gotcha', ticket: 'PROJ-1', tags: ['a', 'b'], body: 'Body text.' } } }],
        { configDir, runNoteAddFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Saved note'));
      assert.ok(written.cmdArgs.includes('--title=A gotcha'));
      assert.ok(written.cmdArgs.includes('--ticket=PROJ-1'));
      assert.ok(written.cmdArgs.includes('--tags=a,b'));
    });

    it('unlicensed account: returns a JSON-RPC error result, not a thrown exception or success shape', async () => {
      const runNoteAddFn = async (cmdArgs, opts) => {
        opts.stream.write('Run `ticketlens activate` to unlock note add.\n');
        return { written: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'x', body: 'y' } } }],
        { configDir, runNoteAddFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.equal(messages[0].error, undefined, 'must be a tool-result error (isError), not a transport-level JSON-RPC error');
    });

    it('missing title returns a JSON-RPC tool error instead of saving a note titled the literal string "undefined"', async () => {
      let calledRealFn = false;
      const runNoteAddFn = async () => { calledRealFn = true; return { written: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { body: 'y' } } }],
        { configDir, runNoteAddFn },
      );
      assert.equal(calledRealFn, false, 'must reject before ever calling runNoteAdd — no "--title=undefined" may reach it');
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /title/i);
    });

    it('never falls through to defaultReadStdin — body comes from the tool call arguments only', async () => {
      let readStdinFnSeen;
      const runNoteAddFn = async (cmdArgs, opts) => {
        readStdinFnSeen = opts.readStdin;
        const body = await opts.readStdin();
        opts.stream.write(`got:${body}\n`);
        return { written: true };
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'x', body: 'exact body' } } }],
        { configDir, runNoteAddFn },
      );
      assert.equal(typeof readStdinFnSeen, 'function');
      assert.equal(await readStdinFnSeen(), 'exact body');
    });

    it('flag-shaped text in title cannot forge a second flag (--ticket=EVIL-999 stays literal)', async () => {
      let seenArgs;
      const runNoteAddFn = async (cmdArgs) => { seenArgs = cmdArgs; return { written: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: '--ticket=EVIL-999', body: 'y' } } }],
        { configDir, runNoteAddFn },
      );
      assert.equal(seenArgs.length, 1, 'the forged flag must not become a second array element');
      assert.equal(seenArgs[0], '--title=--ticket=EVIL-999');
    });

    it('backlog #16: forwards attachments as a comma-joined --attach flag, same as ticket_comment', async () => {
      let seenArgs;
      const runNoteAddFn = async (cmdArgs) => { seenArgs = cmdArgs; return { written: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'x', body: 'y', attachments: ['/a/shot.png', '/b/log.txt'] } } }],
        { configDir, runNoteAddFn },
      );
      assert.ok(seenArgs.includes('--attach=/a/shot.png,/b/log.txt'));
    });

    it('LOCK: omitting attachments produces no --attach flag at all', async () => {
      let seenArgs;
      const runNoteAddFn = async (cmdArgs) => { seenArgs = cmdArgs; return { written: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'x', body: 'y' } } }],
        { configDir, runNoteAddFn },
      );
      assert.equal(seenArgs.some(a => a.startsWith('--attach=')), false);
    });

    it('an empty attachments array produces no --attach flag', async () => {
      let seenArgs;
      const runNoteAddFn = async (cmdArgs) => { seenArgs = cmdArgs; return { written: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'x', body: 'y', attachments: [] } } }],
        { configDir, runNoteAddFn },
      );
      assert.equal(seenArgs.some(a => a.startsWith('--attach=')), false);
    });
  });

  describe('tools/call recall_update', () => {
    it('happy path: forwards id/ticket/expectMtime and returns a non-error result without touching real stdout', async () => {
      let seenArgs;
      let seenBody;
      const runNotePatchFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        seenBody = await opts.readStdin();
        opts.stream.write('  Updated note (fake-id.md)\n');
        return { patched: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', ticket: 'PROJ-1', expectMtime: 12345, body: 'Better draft.' } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Updated note'));
      assert.deepEqual(seenArgs, ['--id=fake-id.md', '--ticket=PROJ-1', '--expect-mtime=12345']);
      assert.equal(seenBody, 'Better draft.');
    });

    it('omits ticket/expectMtime when not given', async () => {
      let seenArgs;
      const runNotePatchFn = async (cmdArgs) => { seenArgs = cmdArgs; return { patched: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'x' } } }],
        { configDir, runNotePatchFn },
      );
      assert.deepEqual(seenArgs, ['--id=fake-id.md']);
    });

    it('missing id returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runNotePatchFn = async () => { called = true; return { patched: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { body: 'x' } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /id/i);
    });

    it('missing body returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runNotePatchFn = async () => { called = true; return { patched: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md' } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /body/i);
    });

    it('patched:false (unlicensed, or not found/stale) returns a JSON-RPC error result, not a thrown exception or success shape', async () => {
      const runNotePatchFn = async (cmdArgs, opts) => {
        opts.stream.write('  Note not updated — (fake-id.md) not found or already changed.\n');
        return { patched: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'x' } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.equal(messages[0].error, undefined, 'must be a tool-result error (isError), not a transport-level JSON-RPC error');
    });

    it('never falls through to defaultReadStdin — body comes from the tool call arguments only', async () => {
      let readStdinFnSeen;
      const runNotePatchFn = async (cmdArgs, opts) => {
        readStdinFnSeen = opts.readStdin;
        return { patched: true };
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'exact body' } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(typeof readStdinFnSeen, 'function');
      assert.equal(await readStdinFnSeen(), 'exact body');
    });

    it('flag-shaped text in id cannot forge a second flag (--ticket=EVIL-999 stays literal)', async () => {
      let seenArgs;
      const runNotePatchFn = async (cmdArgs) => { seenArgs = cmdArgs; return { patched: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: '--ticket=EVIL-999', body: 'x' } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(seenArgs.length, 1, 'the forged flag must not become a second array element');
      assert.equal(seenArgs[0], '--id=--ticket=EVIL-999');
    });

    it('backlog #21: forwards attachments as a comma-joined --attach flag, same as recall_add', async () => {
      let seenArgs;
      const runNotePatchFn = async (cmdArgs) => { seenArgs = cmdArgs; return { patched: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'x', attachments: ['/a/shot.png', '/b/log.txt'] } } }],
        { configDir, runNotePatchFn },
      );
      assert.ok(seenArgs.includes('--attach=/a/shot.png,/b/log.txt'));
    });

    it('LOCK: omitting attachments produces no --attach flag at all', async () => {
      let seenArgs;
      const runNotePatchFn = async (cmdArgs) => { seenArgs = cmdArgs; return { patched: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'x' } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(seenArgs.some(a => a.startsWith('--attach=')), false);
    });

    it('an empty attachments array produces no --attach flag', async () => {
      let seenArgs;
      const runNotePatchFn = async (cmdArgs) => { seenArgs = cmdArgs; return { patched: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'x', attachments: [] } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(seenArgs.some(a => a.startsWith('--attach=')), false);
    });

    it('red-team: a non-string attachments[] element never crashes the server or forges a second flag', async () => {
      let seenArgs;
      const runNotePatchFn = async (cmdArgs) => { seenArgs = cmdArgs; return { patched: true }; };
      // A function property (e.g. a crafted toString) can't survive the real JSON-RPC
      // transport — drive() round-trips every request through JSON.stringify/parse,
      // same as a real client, so this arrives server-side as a plain {} with no
      // custom toString. Worst case is the harmless literal string below, never a
      // forged flag or a crash.
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'x', attachments: [{ toString: () => '--ticket=EVIL-999' }] } } }],
        { configDir, runNotePatchFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      // The coerced string lands inside the single --attach= array element, never as a new element.
      assert.equal(seenArgs.length, 2);
      assert.equal(seenArgs[1], '--attach=[object Object]');
    });
  });

  describe('tools/call recall_delete', () => {
    it('happy path: confirm:true translates to id + --yes and returns a non-error result', async () => {
      let seenArgs;
      const runNoteDeleteFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  Deleted note (fake-id.md) — local vault only; see help for team-synced notes.\n');
        return { deleted: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { id: 'fake-id.md', ticket: 'PROJ-1', confirm: true } } }],
        { configDir, runNoteDeleteFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Deleted note'));
      assert.deepEqual(seenArgs, ['--id=fake-id.md', '--ticket=PROJ-1', '--yes']);
    });

    it('omits ticket when not given', async () => {
      let seenArgs;
      const runNoteDeleteFn = async (cmdArgs) => { seenArgs = cmdArgs; return { deleted: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { id: 'fake-id.md', confirm: true } } }],
        { configDir, runNoteDeleteFn },
      );
      assert.deepEqual(seenArgs, ['--id=fake-id.md', '--yes']);
    });

    it('missing id returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runNoteDeleteFn = async () => { called = true; return { deleted: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { confirm: true } } }],
        { configDir, runNoteDeleteFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /id/i);
    });

    it('confirm not true (omitted) rejects before ever calling the real function — no real TTY exists under MCP to fall back on for an interactive prompt', async () => {
      let called = false;
      const runNoteDeleteFn = async () => { called = true; return { deleted: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { id: 'fake-id.md' } } }],
        { configDir, runNoteDeleteFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /confirm/i);
    });

    it('confirm:false explicitly rejects before ever calling the real function', async () => {
      let called = false;
      const runNoteDeleteFn = async () => { called = true; return { deleted: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { id: 'fake-id.md', confirm: false } } }],
        { configDir, runNoteDeleteFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
    });

    it('deleted:false (unlicensed, or not found) returns a JSON-RPC error result, not a thrown exception or success shape', async () => {
      const runNoteDeleteFn = async (cmdArgs, opts) => {
        opts.stream.write('  Note not deleted — (fake-id.md) not found.\n');
        return { deleted: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { id: 'fake-id.md', confirm: true } } }],
        { configDir, runNoteDeleteFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.equal(messages[0].error, undefined, 'must be a tool-result error (isError), not a transport-level JSON-RPC error');
    });

    it('flag-shaped text in id cannot forge a second flag (--ticket=EVIL-999 stays literal)', async () => {
      let seenArgs;
      const runNoteDeleteFn = async (cmdArgs) => { seenArgs = cmdArgs; return { deleted: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { id: '--ticket=EVIL-999', confirm: true } } }],
        { configDir, runNoteDeleteFn },
      );
      assert.equal(seenArgs[0], '--id=--ticket=EVIL-999');
      assert.equal(seenArgs.length, 2, 'the forged flag must not become a third array element');
    });
  });

  describe('tools/call doctor', () => {
    it('always requests JSON internally and returns the parsed report as text content', async () => {
      const runDoctorFn = async (args, opts) => {
        assert.ok(args.includes('--format=json'));
        opts.stream.write(JSON.stringify({ schemaVersion: 1, ok: true, checks: [], fixed: [], skipped: [] }));
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doctor', arguments: {} } }],
        { configDir, runDoctorFn },
      );
      const result = messages[0].result;
      assert.equal(result.isError, undefined);
      const parsed = JSON.parse(result.content[0].text);
      assert.equal(parsed.ok, true);
    });

    it('passes fix:true through as --fix', async () => {
      let capturedArgs;
      const runDoctorFn = async (args, opts) => {
        capturedArgs = args;
        opts.stream.write('{}');
        return { ok: true };
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doctor', arguments: { fix: true } } }],
        { configDir, runDoctorFn },
      );
      assert.ok(capturedArgs.includes('--fix'));
    });

    it('passes profile through as --profile=NAME', async () => {
      let capturedArgs;
      const runDoctorFn = async (args, opts) => {
        capturedArgs = args;
        opts.stream.write('{}');
        return { ok: true };
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doctor', arguments: { profile: 'acme' } } }],
        { configDir, runDoctorFn },
      );
      assert.ok(capturedArgs.includes('--profile=acme'));
    });

    it('returns isError:false even when the report itself has ok:false — a diagnostic report is not a tool-call failure', async () => {
      const runDoctorFn = async (args, opts) => {
        opts.stream.write(JSON.stringify({ schemaVersion: 1, ok: false, checks: [], fixed: [], skipped: [] }));
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doctor', arguments: {} } }],
        { configDir, runDoctorFn },
      );
      assert.equal(messages[0].result.isError, undefined);
    });

    it('with the REAL runDoctor (no stub), the report is fully captured as tool text content — nothing leaks past the capture and corrupts the JSON-RPC stdout channel', async () => {
      // runDoctor writes its final report to an `out` dependency (defaulting to
      // process.stdout) separately from `stream` (defaulting to process.stderr,
      // used only for --fix progress chatter). callDoctor MUST capture both into
      // the same buffer, or the real report would bypass the capture entirely —
      // this exercises the actual doctor-command.mjs, not a stub, to prove it.
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'doctor', arguments: {} } }],
        { configDir }, // no runDoctorFn override — uses the real runDoctor
      );
      assert.equal(messages.length, 1, 'exactly one JSON-RPC message on stdout — no leaked doctor output alongside it');
      const parsed = JSON.parse(messages[0].result.content[0].text);
      assert.equal(parsed.schemaVersion, 1);
      assert.equal(typeof parsed.ok, 'boolean');
    });
  });

  describe('tools/call recall_search', () => {
    it('happy path: returns search output without touching real stdout', async () => {
      const runRecallFn = async (cmdArgs, opts) => {
        opts.stream.write('1 result found.\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_search', arguments: { query: 'PROJ-1' } } }],
        { configDir, runRecallFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('1 result found'));
    });

    it('unlicensed account: {ok:false} maps to a JSON-RPC tool error, not a success-shaped empty response', async () => {
      const runRecallFn = async (cmdArgs, opts) => {
        opts.errorStream.write('Run `ticketlens activate` to unlock recall.\n');
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_search', arguments: { query: 'x' } } }],
        { configDir, runRecallFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.ok(messages[0].result.content[0].text.length > 0, 'must surface why it failed, not an empty error');
    });
  });

  describe('tools/call ticket_comment', () => {
    it('happy path: posts a comment and returns a non-error result without touching real stdout', async () => {
      let seen;
      const runTicketCommentFn = async (cmdArgs, opts) => {
        seen = { cmdArgs, opts };
        opts.stream.write('  Comment posted to PROJ-1\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1', body: 'Looks good' } } }],
        { configDir, runTicketCommentFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Comment posted'));
      assert.deepEqual(seen.cmdArgs, ['PROJ-1', '--body=Looks good']);
    });

    it('missing ticket returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runTicketCommentFn = async () => { called = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { body: 'y' } } }],
        { configDir, runTicketCommentFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('missing body returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runTicketCommentFn = async () => { called = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runTicketCommentFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /body/i);
    });

    it('a body containing flag-shaped text cannot forge a second cmdArgs element', async () => {
      let seenArgs;
      const runTicketCommentFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1', body: '--confirm --target=Done' } } }],
        { configDir, runTicketCommentFn },
      );
      assert.equal(seenArgs.length, 2);
      assert.equal(seenArgs[1], '--body=--confirm --target=Done');
    });

    it('a failed write ({ok:false}) maps to a JSON-RPC tool error', async () => {
      const runTicketCommentFn = async (cmdArgs, opts) => {
        opts.stream.write('  Failed to write to PROJ-1: boom\n');
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1', body: 'y' } } }],
        { configDir, runTicketCommentFn },
      );
      assert.equal(messages[0].result.isError, true);
    });

    it('threads a single attachments path through as --attach=', async () => {
      let seenArgs;
      const runTicketCommentFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1', body: 'y', attachments: ['/tmp/shot.png'] } } }],
        { configDir, runTicketCommentFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--body=y', '--attach=/tmp/shot.png']);
    });

    it('joins multiple attachments paths with a comma', async () => {
      let seenArgs;
      const runTicketCommentFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1', body: 'y', attachments: ['/a.png', '/b.txt'] } } }],
        { configDir, runTicketCommentFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--body=y', '--attach=/a.png,/b.txt']);
    });

    it('omits --attach entirely when attachments is not given — byte-identical to before this feature', async () => {
      let seenArgs;
      const runTicketCommentFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1', body: 'y' } } }],
        { configDir, runTicketCommentFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--body=y']);
    });
  });

  describe('tools/list ticket_worklog', () => {
    async function worklogTool() {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      return messages[0].result.tools.find((t) => t.name === 'ticket_worklog');
    }

    it('description states Jira-only, self-only, destructive/no-delete, and the confirm preview behavior', async () => {
      const { description } = await worklogTool();
      assert.match(description, /Jira only/i);
      assert.match(description, /as you|yourself/i);
      assert.match(description, /destructive/i);
      assert.match(description, /no delete/i);
      assert.match(description, /confirm: true/);
    });

    it('declares entries as a bounded array of {ticket, time, started?, comment?} with confirm alongside it', async () => {
      const { inputSchema } = await worklogTool();
      assert.deepEqual(inputSchema.required, ['entries']);
      assert.equal(inputSchema.properties.entries.type, 'array');
      assert.equal(inputSchema.properties.entries.minItems, 1);
      assert.equal(inputSchema.properties.entries.maxItems, 20);
      assert.deepEqual(inputSchema.properties.entries.items.required, ['ticket', 'time']);
      assert.deepEqual(Object.keys(inputSchema.properties.entries.items.properties).sort(), ['comment', 'started', 'ticket', 'time']);
      assert.equal(inputSchema.properties.confirm.type, 'boolean');
    });
  });

  describe('tools/call ticket_worklog', () => {
    const call = (args) => [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_worklog', arguments: args } }];
    const ENTRIES = [{ ticket: 'PROJ-1', time: '1h30m', comment: 'Fixed login' }, { ticket: 'PROJ-2', time: '45m', started: '2026-09-18T10:00:00-07:00' }];

    it('happy path: hands the structured entries and confirm to the runner, returns a non-error result', async () => {
      let seen;
      const runTicketWorklogFn = async (entries, opts) => { seen = { entries, opts }; opts.stream.write('  Logged 2 of 2 worklogs.\n'); return { ok: true, results: [] }; };
      const { messages } = await drive(call({ entries: ENTRIES, confirm: true }), { configDir, runTicketWorklogFn });
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /Logged 2 of 2/);
      assert.deepEqual(seen.entries, ENTRIES);
      assert.equal(seen.opts.confirm, true);
      assert.equal(seen.opts.cliHints, false, 'MCP callers must see confirm: true wording, never --confirm');
      assert.equal(seen.opts.configDir, configDir);
    });

    it('confirm defaults to false when absent', async () => {
      let seen;
      const runTicketWorklogFn = async (entries, opts) => { seen = opts; return { ok: false, reason: 'confirm-required', results: [] }; };
      await drive(call({ entries: ENTRIES }), { configDir, runTicketWorklogFn });
      assert.equal(seen.confirm, false);
    });

    for (const bad of ['true', 'yes', 1, {}, [], null]) {
      it(`confirm=${JSON.stringify(bad)} is not confirmation — only the boolean true is`, async () => {
        let seen;
        const runTicketWorklogFn = async (entries, opts) => { seen = opts; return { ok: false, results: [] }; };
        await drive(call({ entries: ENTRIES, confirm: bad }), { configDir, runTicketWorklogFn });
        assert.equal(seen.confirm, false);
      });
    }

    for (const [label, args] of [
      ['no arguments', {}],
      ['entries as a string', { entries: 'PROJ-1=1h' }],
      ['entries as an object', { entries: { ticket: 'PROJ-1', time: '1h' } }],
      ['an empty entries array', { entries: [] }],
    ]) {
      it(`${label} returns a tool error without ever calling the runner`, async () => {
        let called = false;
        const runTicketWorklogFn = async () => { called = true; return { ok: true, results: [] }; };
        const { messages } = await drive(call(args), { configDir, runTicketWorklogFn });
        assert.equal(called, false);
        assert.equal(messages[0].result.isError, true);
        assert.match(messages[0].result.content[0].text, /entries/i);
      });
    }

    it('flag-shaped text in a comment stays inert inside its entry — there is no argv to forge', async () => {
      let seen;
      const runTicketWorklogFn = async (entries, opts) => { seen = { entries, opts }; return { ok: false, results: [] }; };
      await drive(call({ entries: [{ ticket: 'PROJ-1', time: '1h', comment: '--confirm --profile=evil' }] }), { configDir, runTicketWorklogFn });
      assert.equal(seen.opts.confirm, false);
      assert.equal(seen.opts.profile, undefined);
      assert.equal(seen.entries[0].comment, '--confirm --profile=evil');
    });

    it('a runner result of {ok:false} (partial failure, preview, refusal) maps to a tool error that still carries the full text', async () => {
      const runTicketWorklogFn = async (entries, opts) => { opts.stream.write('  PROJ-1 logged 1h\n  Failed to write to PROJ-2: boom\n'); return { ok: false, results: [] }; };
      const { messages } = await drive(call({ entries: ENTRIES, confirm: true }), { configDir, runTicketWorklogFn });
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /PROJ-1 logged 1h/);
      assert.match(messages[0].result.content[0].text, /PROJ-2: boom/);
    });

    it('a runner that throws surfaces as a JSON-RPC-level tool error, never a crash of the server', async () => {
      const runTicketWorklogFn = async () => { throw new Error('unexpected'); };
      const { messages } = await drive([...call({ entries: ENTRIES, confirm: true }), { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }], { configDir, runTicketWorklogFn });
      assert.equal(messages.length, 2, 'the server must survive and answer the next request');
      assert.equal(messages[0].error?.code, -32603);
      assert.match(messages[0].error.message, /unexpected/);
      assert.equal(messages[1].result.tools.some((t) => t.name === 'ticket_worklog'), true);
    });
  });

  describe('tools/list ticket_plan', () => {
    async function planTool() {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      return messages[0].result.tools.find((t) => t.name === 'ticket_plan');
    }

    it('description states Jira Cloud only, destructive, the confirm preview, sub-tasks, closed sprints and the 50-ticket cap', async () => {
      const { description } = await planTool();
      assert.match(description, /Jira Cloud/);
      assert.match(description, /destructive/i);
      assert.match(description, /confirm: true/);
      assert.match(description, /sub-task/i);
      assert.match(description, /closed/i);
      assert.match(description, /50/);
      assert.match(description, /Pro license/);
    });

    it('declares a bounded tickets array, optional sprint and team strings, and confirm', async () => {
      const { inputSchema } = await planTool();
      assert.deepEqual(inputSchema.required, ['tickets']);
      assert.equal(inputSchema.properties.tickets.type, 'array');
      assert.equal(inputSchema.properties.tickets.minItems, 1);
      assert.equal(inputSchema.properties.tickets.maxItems, 50);
      assert.equal(inputSchema.properties.tickets.items.type, 'string');
      assert.equal(inputSchema.properties.sprint.type, 'string');
      assert.equal(inputSchema.properties.team.type, 'string');
      assert.equal(inputSchema.properties.confirm.type, 'boolean');
    });

    it('lock — ticket_parent and ticket_update schemas are unchanged', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      const byName = Object.fromEntries(messages[0].result.tools.map((t) => [t.name, t]));
      assert.deepEqual(Object.keys(byName.ticket_parent.inputSchema.properties), ['parent', 'children', 'confirm']);
      assert.deepEqual(Object.keys(byName.ticket_update.inputSchema.properties), ['ticket', 'title', 'description', 'addLabels', 'removeLabels', 'priority', 'epicName']);
    });
  });

  describe('tools/call ticket_plan', () => {
    const call = (args) => [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_plan', arguments: args } }];
    const TICKETS = ['PROJ-1', 'PROJ-2'];

    it('happy path: hands the tickets, sprint, team and confirm to the runner, returns a non-error result', async () => {
      let seen;
      const runTicketPlanFn = async (tickets, spec, opts) => { seen = { tickets, spec, opts }; opts.stream.write('  Updated 2 of 2 tickets.\n'); return { ok: true, results: [] }; };
      const { messages } = await drive(call({ tickets: TICKETS, sprint: 'Sprint 5', team: 'none', confirm: true }), { configDir, runTicketPlanFn });
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /Updated 2 of 2/);
      assert.deepEqual(seen.tickets, TICKETS);
      assert.deepEqual(seen.spec, { sprint: 'Sprint 5', team: 'none' });
      assert.equal(seen.opts.confirm, true);
      assert.equal(seen.opts.cliHints, false, 'MCP callers must see confirm: true wording, never --confirm');
      assert.equal(seen.opts.configDir, configDir);
    });

    it('confirm defaults to false when absent', async () => {
      let seen;
      const runTicketPlanFn = async (tickets, spec, opts) => { seen = opts; return { ok: false, reason: 'confirm-required', results: [] }; };
      await drive(call({ tickets: TICKETS, sprint: '5' }), { configDir, runTicketPlanFn });
      assert.equal(seen.confirm, false);
    });

    for (const bad of ['true', 'yes', 1, {}, [], null]) {
      it(`confirm=${JSON.stringify(bad)} is not confirmation — only the boolean true is`, async () => {
        let seen;
        const runTicketPlanFn = async (tickets, spec, opts) => { seen = opts; return { ok: false, results: [] }; };
        await drive(call({ tickets: TICKETS, sprint: '5', confirm: bad }), { configDir, runTicketPlanFn });
        assert.equal(seen.confirm, false);
      });
    }

    it('accepts a whole-number sprint id and passes it through', async () => {
      let seen;
      const runTicketPlanFn = async (tickets, spec) => { seen = spec; return { ok: true, results: [] }; };
      await drive(call({ tickets: TICKETS, sprint: 5 }), { configDir, runTicketPlanFn });
      assert.deepEqual(seen, { sprint: 5, team: undefined });
    });

    for (const [label, args, pattern] of [
      ['no arguments', {}, /tickets/i],
      ['a missing tickets array', { sprint: '5' }, /tickets/i],
      ['tickets as a string', { tickets: 'PROJ-1', sprint: '5' }, /tickets/i],
      ['an empty tickets array', { tickets: [], sprint: '5' }, /tickets/i],
      ['a non-string team', { tickets: TICKETS, team: 7 }, /sprint and team/i],
      ['an object sprint', { tickets: TICKETS, sprint: {} }, /sprint and team/i],
      ['a null sprint', { tickets: TICKETS, sprint: null }, /sprint and team/i],
    ]) {
      it(`${label} returns a tool error without ever calling the runner`, async () => {
        let called = false;
        const runTicketPlanFn = async () => { called = true; return { ok: true, results: [] }; };
        const { messages } = await drive(call(args), { configDir, runTicketPlanFn });
        assert.equal(called, false);
        assert.equal(messages[0].result.isError, true);
        assert.match(messages[0].result.content[0].text, pattern);
      });
    }

    it('flag-shaped text in a ticket or sprint stays inert — there is no argv to forge', async () => {
      let seen;
      const runTicketPlanFn = async (tickets, spec, opts) => { seen = { tickets, spec, opts }; return { ok: false, results: [] }; };
      await drive(call({ tickets: ['--confirm', '--profile=evil'], sprint: '--confirm' }), { configDir, runTicketPlanFn });
      assert.equal(seen.opts.confirm, false);
      assert.equal(seen.opts.profile, undefined);
      assert.deepEqual(seen.tickets, ['--confirm', '--profile=evil']);
      assert.equal(seen.spec.sprint, '--confirm');
    });

    it('a runner result of {ok:false} (preview, refusal, partial failure) maps to a tool error that keeps the full text', async () => {
      const runTicketPlanFn = async (tickets, spec, opts) => { opts.stream.write('  PROJ-1 sprint "S5"\n  Failed to write to PROJ-2: boom\n'); return { ok: false, results: [] }; };
      const { messages } = await drive(call({ tickets: TICKETS, sprint: '5', confirm: true }), { configDir, runTicketPlanFn });
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /PROJ-1 sprint "S5"/);
      assert.match(messages[0].result.content[0].text, /PROJ-2: boom/);
    });

    it('a runner that throws surfaces as a JSON-RPC-level error, never a crash of the server', async () => {
      const runTicketPlanFn = async () => { throw new Error('unexpected'); };
      const { messages } = await drive([...call({ tickets: TICKETS, sprint: '5', confirm: true }), { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }], { configDir, runTicketPlanFn });
      assert.equal(messages.length, 2, 'the server must survive and answer the next request');
      assert.equal(messages[0].error?.code, -32603);
      assert.equal(messages[1].result.tools.some((t) => t.name === 'ticket_plan'), true);
    });
  });

  describe('tools/list ticket_parent', () => {
    async function parentTool() {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir });
      return messages[0].result.tools.find((t) => t.name === 'ticket_parent');
    }

    it('description states Jira/Linear, destructive, the confirm preview, and the sub-task and 50-child rules', async () => {
      const { description } = await parentTool();
      assert.match(description, /Jira/);
      assert.match(description, /Linear/);
      assert.match(description, /destructive/i);
      assert.match(description, /confirm: true/);
      assert.match(description, /sub-task/i);
      assert.match(description, /50/);
      assert.match(description, /Pro license/);
    });

    it('declares parent and a bounded children array, with confirm alongside them', async () => {
      const { inputSchema } = await parentTool();
      assert.deepEqual(inputSchema.required, ['parent', 'children']);
      assert.equal(inputSchema.properties.parent.type, 'string');
      assert.equal(inputSchema.properties.children.type, 'array');
      assert.equal(inputSchema.properties.children.minItems, 1);
      assert.equal(inputSchema.properties.children.maxItems, 50);
      assert.equal(inputSchema.properties.children.items.type, 'string');
      assert.equal(inputSchema.properties.confirm.type, 'boolean');
    });
  });

  describe('tools/call ticket_parent', () => {
    const call = (args) => [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_parent', arguments: args } }];
    const CHILDREN = ['PROJ-2', 'PROJ-3'];

    it('happy path: hands the epic, children and confirm to the runner, returns a non-error result', async () => {
      let seen;
      const runTicketParentFn = async (epic, children, opts) => { seen = { epic, children, opts }; opts.stream.write('  Set the parent on 2 of 2 tickets.\n'); return { ok: true, results: [] }; };
      const { messages } = await drive(call({ parent: 'PROJ-1', children: CHILDREN, confirm: true }), { configDir, runTicketParentFn });
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /Set the parent on 2 of 2/);
      assert.equal(seen.epic, 'PROJ-1');
      assert.deepEqual(seen.children, CHILDREN);
      assert.equal(seen.opts.confirm, true);
      assert.equal(seen.opts.cliHints, false, 'MCP callers must see confirm: true wording, never --confirm');
      assert.equal(seen.opts.configDir, configDir);
    });

    it('confirm defaults to false when absent', async () => {
      let seen;
      const runTicketParentFn = async (epic, children, opts) => { seen = opts; return { ok: false, reason: 'confirm-required', results: [] }; };
      await drive(call({ parent: 'PROJ-1', children: CHILDREN }), { configDir, runTicketParentFn });
      assert.equal(seen.confirm, false);
    });

    for (const bad of ['true', 'yes', 1, {}, [], null]) {
      it(`confirm=${JSON.stringify(bad)} is not confirmation — only the boolean true is`, async () => {
        let seen;
        const runTicketParentFn = async (epic, children, opts) => { seen = opts; return { ok: false, results: [] }; };
        await drive(call({ parent: 'PROJ-1', children: CHILDREN, confirm: bad }), { configDir, runTicketParentFn });
        assert.equal(seen.confirm, false);
      });
    }

    for (const [label, args, pattern] of [
      ['no arguments', {}, /parent/i],
      ['a missing parent', { children: CHILDREN }, /parent/i],
      ['a non-string parent', { parent: 7, children: CHILDREN }, /parent/i],
      ['a missing children array', { parent: 'PROJ-1' }, /children/i],
      ['children as a string', { parent: 'PROJ-1', children: 'PROJ-2' }, /children/i],
      ['an empty children array', { parent: 'PROJ-1', children: [] }, /children/i],
    ]) {
      it(`${label} returns a tool error without ever calling the runner`, async () => {
        let called = false;
        const runTicketParentFn = async () => { called = true; return { ok: true, results: [] }; };
        const { messages } = await drive(call(args), { configDir, runTicketParentFn });
        assert.equal(called, false);
        assert.equal(messages[0].result.isError, true);
        assert.match(messages[0].result.content[0].text, pattern);
      });
    }

    it('flag-shaped text in a child stays inert — there is no argv to forge', async () => {
      let seen;
      const runTicketParentFn = async (epic, children, opts) => { seen = { children, opts }; return { ok: false, results: [] }; };
      await drive(call({ parent: 'PROJ-1', children: ['--confirm', '--profile=evil'] }), { configDir, runTicketParentFn });
      assert.equal(seen.opts.confirm, false);
      assert.equal(seen.opts.profile, undefined);
      assert.deepEqual(seen.children, ['--confirm', '--profile=evil']);
    });

    it('a runner result of {ok:false} (preview, refusal, partial failure) maps to a tool error that keeps the full text', async () => {
      const runTicketParentFn = async (epic, children, opts) => { opts.stream.write('  PROJ-2 now under PROJ-1\n  Failed to write to PROJ-3: boom\n'); return { ok: false, results: [] }; };
      const { messages } = await drive(call({ parent: 'PROJ-1', children: CHILDREN, confirm: true }), { configDir, runTicketParentFn });
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /PROJ-2 now under PROJ-1/);
      assert.match(messages[0].result.content[0].text, /PROJ-3: boom/);
    });

    it('a runner that throws surfaces as a JSON-RPC-level error, never a crash of the server', async () => {
      const runTicketParentFn = async () => { throw new Error('unexpected'); };
      const { messages } = await drive([...call({ parent: 'PROJ-1', children: CHILDREN, confirm: true }), { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }], { configDir, runTicketParentFn });
      assert.equal(messages.length, 2, 'the server must survive and answer the next request');
      assert.equal(messages[0].error?.code, -32603);
      assert.equal(messages[1].result.tools.some((t) => t.name === 'ticket_parent'), true);
    });
  });

  describe('tools/call ticket_transition', () => {
    it('no target dispatches to the read-only list function, never the executing one', async () => {
      let listCalled = false, executeCalled = false;
      const runTicketTransitionListFn = async (cmdArgs, opts) => {
        listCalled = true;
        opts.stream.write('  Valid transitions for PROJ-1:\n    - Done\n');
        return { ok: true, options: [{ id: '1', name: 'Done', to: 'Done' }] };
      };
      const runTicketTransitionFn = async () => { executeCalled = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runTicketTransitionListFn, runTicketTransitionFn },
      );
      assert.equal(listCalled, true);
      assert.equal(executeCalled, false);
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Done'));
    });

    it('target + confirm:true dispatches to the executing function with --confirm included', async () => {
      let seenArgs;
      const runTicketTransitionFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  PROJ-1 transitioned to "Done".\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { ticket: 'PROJ-1', target: 'Done', confirm: true } } }],
        { configDir, runTicketTransitionFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--target=Done', '--confirm']);
      assert.equal(messages[0].result.isError, undefined);
    });

    it('target without confirm:true still dispatches to the executing function, which itself refuses (no pre-empting at the MCP layer)', async () => {
      let seenArgs;
      const runTicketTransitionFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  Refusing to transition PROJ-1 to "Done" without --confirm.\n');
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { ticket: 'PROJ-1', target: 'Done' } } }],
        { configDir, runTicketTransitionFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--target=Done']);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /confirm/i);
    });

    it('missing ticket returns a JSON-RPC tool error without calling either function', async () => {
      let listCalled = false, executeCalled = false;
      const runTicketTransitionListFn = async () => { listCalled = true; return { ok: true }; };
      const runTicketTransitionFn = async () => { executeCalled = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { target: 'Done', confirm: true } } }],
        { configDir, runTicketTransitionListFn, runTicketTransitionFn },
      );
      assert.equal(listCalled, false);
      assert.equal(executeCalled, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('confirm:false (falsy, not strictly true) is not forwarded as --confirm', async () => {
      let seenArgs;
      const runTicketTransitionFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: false }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { ticket: 'PROJ-1', target: 'Done', confirm: false } } }],
        { configDir, runTicketTransitionFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--target=Done']);
    });

    it('list mode passes cliHints:false so the underlying function prints MCP-shaped hints, not CLI flags', async () => {
      let seenOpts;
      const runTicketTransitionListFn = async (cmdArgs, opts) => { seenOpts = opts; return { ok: true, options: [] }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runTicketTransitionListFn },
      );
      assert.equal(seenOpts.cliHints, false);
    });

    it('execute mode passes cliHints:false so a refusal is worded for the MCP caller, not a CLI user', async () => {
      let seenOpts;
      const runTicketTransitionFn = async (cmdArgs, opts) => { seenOpts = opts; return { ok: false }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { ticket: 'PROJ-1', target: 'Done' } } }],
        { configDir, runTicketTransitionFn },
      );
      assert.equal(seenOpts.cliHints, false);
    });
  });

  describe('tools/call ticket_assign', () => {
    it('happy path: assigns and returns a non-error result without touching real stdout', async () => {
      let seen;
      const runTicketAssignFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.stream.write('  PROJ-1 assigned to Ralph Moran.\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1', to: 'me' } } }],
        { configDir, runTicketAssignFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('assigned to Ralph Moran'));
      assert.deepEqual(seen, ['PROJ-1', '--to=me']);
    });

    it('missing ticket returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runTicketAssignFn = async () => { called = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { to: 'me' } } }],
        { configDir, runTicketAssignFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('missing to returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runTicketAssignFn = async () => { called = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runTicketAssignFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /to/i);
    });

    it('a failed assign ({ok:false}) maps to a JSON-RPC tool error', async () => {
      const runTicketAssignFn = async (cmdArgs, opts) => {
        opts.stream.write('  Failed to write to PROJ-1: boom\n');
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1', to: 'me' } } }],
        { configDir, runTicketAssignFn },
      );
      assert.equal(messages[0].result.isError, true);
    });

    it('to another developer + confirm:true forwards --confirm (ROADMAP 61)', async () => {
      let seenArgs;
      const runTicketAssignFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  PROJ-1 assigned to Jane Dev.\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1', to: 'jane', confirm: true } } }],
        { configDir, runTicketAssignFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--to=jane', '--confirm']);
      assert.equal(messages[0].result.isError, undefined);
    });

    it('to another developer without confirm does not forward --confirm — the underlying function lists candidates instead', async () => {
      let seenArgs;
      const runTicketAssignFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  Match: Jane Dev\n');
        return { ok: false };
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1', to: 'jane' } } }],
        { configDir, runTicketAssignFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--to=jane']);
    });

    it('confirm:false (falsy, not strictly true) is not forwarded as --confirm', async () => {
      let seenArgs;
      const runTicketAssignFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: false }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1', to: 'jane', confirm: false } } }],
        { configDir, runTicketAssignFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--to=jane']);
    });

    it('always passes cliHints:false so a refusal is worded for the MCP caller, not a CLI user', async () => {
      let seenOpts;
      const runTicketAssignFn = async (cmdArgs, opts) => { seenOpts = opts; return { ok: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1', to: 'me' } } }],
        { configDir, runTicketAssignFn },
      );
      assert.equal(seenOpts.cliHints, false);
    });
  });

  describe('tools/call ticket_search', () => {
    const call = (args) => [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_search', arguments: args } }];

    it('forwards jql, terms, projects and profile as structured data, not argv', async () => {
      let seen;
      const runTicketSearchFn = async (query, opts) => {
        seen = query;
        opts.stream.write('  PROJ-9  [Open]  Login broken\n');
        return { ok: true, results: [{ key: 'PROJ-9' }] };
      };
      const { messages } = await drive(
        call({ terms: ['--jql=x'], projects: ['PROJ'], profile: 'main' }),
        { configDir, runTicketSearchFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('PROJ-9'));
      assert.deepEqual(seen, { jql: undefined, terms: ['--jql=x'], projects: ['PROJ'], profile: 'main' });
    });

    it('passes a raw jql string through untouched', async () => {
      let seen;
      const runTicketSearchFn = async (query) => { seen = query; return { ok: true, results: [] }; };
      const jql = 'project = PROJ AND (text ~ "a" OR text ~ "b") ORDER BY created DESC';
      await drive(call({ jql }), { configDir, runTicketSearchFn });
      assert.equal(seen.jql, jql);
    });

    it('rejects a call with neither jql nor terms without running a search', async () => {
      let called = false;
      const runTicketSearchFn = async () => { called = true; return { ok: true, results: [] }; };
      const { messages } = await drive(call({}), { configDir, runTicketSearchFn });
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
    });

    it('rejects terms that are not an array of strings', async () => {
      const runTicketSearchFn = async () => ({ ok: true, results: [] });
      const { messages } = await drive(call({ terms: 'xss' }), { configDir, runTicketSearchFn });
      assert.equal(messages[0].result.isError, true);
    });

    it('maps a failed search to a tool error', async () => {
      const runTicketSearchFn = async (query, opts) => { opts.stream.write('  Jira rejected the search (400): bad\n'); return { ok: false }; };
      const { messages } = await drive(call({ jql: 'bogus' }), { configDir, runTicketSearchFn });
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /rejected/);
    });

    it('the schema documents jql and carries no required argument', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], { configDir });
      const tool = messages[0].result.tools.find((t) => t.name === 'ticket_search');
      assert.ok(tool.inputSchema.properties.jql);
      assert.equal(tool.inputSchema.required, undefined);
      assert.match(tool.description, /read-only/i);
    });
  });

  describe('tools/call ticket_worklogs', () => {
    const call = (args) => [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_worklogs', arguments: args } }];

    it('forwards tickets, from, to and profile as structured data, never as argv', async () => {
      let seen;
      const runTicketWorklogsFn = async (query, opts) => {
        seen = query;
        opts.stream.write('  PROJ-1  Fix login\n    1 entry, 1h\n');
        return { ok: true, results: [{ ticket: 'PROJ-1', status: 'ok' }] };
      };
      const { messages } = await drive(
        call({ tickets: ['PROJ-1', '--confirm'], from: '2026-12-01', to: '2026-12-07', profile: 'main' }),
        { configDir, runTicketWorklogsFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /PROJ-1/);
      assert.deepEqual(seen, { tickets: ['PROJ-1', '--confirm'], from: '2026-12-01', to: '2026-12-07', profile: 'main' });
    });

    it('rejects a call with no tickets without reading anything', async () => {
      let called = false;
      const runTicketWorklogsFn = async () => { called = true; return { ok: true, results: [] }; };
      for (const args of [{}, { tickets: [] }]) {
        const { messages } = await drive(call(args), { configDir, runTicketWorklogsFn });
        assert.equal(messages[0].result.isError, true);
      }
      assert.equal(called, false);
    });

    it('rejects arguments of the wrong type', async () => {
      const runTicketWorklogsFn = async () => ({ ok: true, results: [] });
      for (const args of [{ tickets: 'PROJ-1' }, { tickets: [1] }, { tickets: ['PROJ-1'], from: 5 }, { tickets: ['PROJ-1'], to: {} }, { tickets: ['PROJ-1'], profile: [] }]) {
        const { messages } = await drive(call(args), { configDir, runTicketWorklogsFn });
        assert.equal(messages[0].result.isError, true, JSON.stringify(args));
      }
    });

    it('maps a failed read to a tool error that keeps the text', async () => {
      const runTicketWorklogsFn = async (query, opts) => { opts.stream.write('  PROJ-1  Not found, or not visible to you (404).\n'); return { ok: false, results: [] }; };
      const { messages } = await drive(call({ tickets: ['PROJ-1'] }), { configDir, runTicketWorklogsFn });
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /404/);
    });

    it('the schema says read-only, Free and Jira only, and requires tickets', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], { configDir });
      const tool = messages[0].result.tools.find((t) => t.name === 'ticket_worklogs');
      assert.match(tool.description, /read-only/i);
      assert.match(tool.description, /Free/);
      assert.match(tool.description, /Jira only/i);
      assert.deepEqual(tool.inputSchema.required, ['tickets']);
      assert.equal(tool.inputSchema.properties.tickets.type, 'array');
    });

    it('needs no license: the read runs on a machine with none', async () => {
      const runTicketWorklogsFn = async () => ({ ok: true, results: [] });
      const { messages } = await drive(call({ tickets: ['PROJ-1'] }), { configDir, runTicketWorklogsFn });
      assert.equal(messages[0].result.isError, undefined);
    });
  });

  describe('tools/call ticket_timesheet', () => {
    const call = (args) => [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_timesheet', arguments: args } }];

    it('forwards from, to, user and profile as structured data, never as argv', async () => {
      let seen;
      const runTicketTimesheetFn = async (query, opts) => {
        seen = query;
        opts.stream.write('  Timesheet — Bo Lee — 2026-12-01 to 2026-12-07\n');
        return { ok: true, days: [] };
      };
      const { messages } = await drive(
        call({ from: '2026-12-01', to: '2026-12-07', user: '--confirm', profile: 'main' }),
        { configDir, runTicketTimesheetFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.match(messages[0].result.content[0].text, /Timesheet/);
      assert.deepEqual(seen, { from: '2026-12-01', to: '2026-12-07', user: '--confirm', profile: 'main' });
    });

    it('accepts no arguments at all: this week, yours', async () => {
      let seen;
      const runTicketTimesheetFn = async (query) => { seen = query; return { ok: true, days: [] }; };
      const { messages } = await drive(call({}), { configDir, runTicketTimesheetFn });
      assert.equal(messages[0].result.isError, undefined);
      assert.deepEqual(seen, { from: undefined, to: undefined, user: undefined, profile: undefined });
    });

    it('rejects arguments of the wrong type without running', async () => {
      let called = false;
      const runTicketTimesheetFn = async () => { called = true; return { ok: true, days: [] }; };
      for (const args of [{ from: 5 }, { to: [] }, { user: {} }, { profile: true }]) {
        const { messages } = await drive(call(args), { configDir, runTicketTimesheetFn });
        assert.equal(messages[0].result.isError, true, JSON.stringify(args));
      }
      assert.equal(called, false);
    });

    it('maps a refusal (for example the Team gate) to a tool error that keeps the text', async () => {
      const runTicketTimesheetFn = async (query, opts) => { opts.stream.write('  --user requires Team\n'); return { ok: false }; };
      const { messages } = await drive(call({ user: 'Bo Lee' }), { configDir, runTicketTimesheetFn });
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /Team/);
    });

    it('the schema says read-only, Jira only, and that user needs Team; nothing is required', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], { configDir });
      const tool = messages[0].result.tools.find((t) => t.name === 'ticket_timesheet');
      assert.match(tool.description, /read-only/i);
      assert.match(tool.description, /Jira only/i);
      assert.match(tool.inputSchema.properties.user.description, /Team/);
      assert.equal(tool.inputSchema.required, undefined);
    });
  });

  describe('tools/call ticket_duplicates', () => {
    it('happy path: returns a non-error result with the threshold forwarded, without touching real stdout', async () => {
      let seen;
      const runTicketDuplicatesFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.stream.write('  Possible duplicates of PROJ-1:\n    PROJ-9 (80% match) — Login broken\n');
        return { ok: true, results: [{ key: 'PROJ-9', summary: 'Login broken', score: 0.8 }] };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_duplicates', arguments: { ticket: 'PROJ-1', threshold: 0.5 } } }],
        { configDir, runTicketDuplicatesFn },
      );
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('PROJ-9'));
      assert.deepEqual(seen, ['PROJ-1', '--threshold=0.5']);
    });

    it('omits --threshold when not given', async () => {
      let seen;
      const runTicketDuplicatesFn = async (cmdArgs, opts) => {
        seen = cmdArgs;
        opts.stream.write('  No likely duplicates found for PROJ-1.\n');
        return { ok: true, results: [] };
      };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_duplicates', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runTicketDuplicatesFn },
      );
      assert.deepEqual(seen, ['PROJ-1']);
    });

    it('missing ticket returns a JSON-RPC tool error without ever calling the real function', async () => {
      let called = false;
      const runTicketDuplicatesFn = async () => { called = true; return { ok: true, results: [] }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_duplicates', arguments: {} } }],
        { configDir, runTicketDuplicatesFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('a failed search ({ok:false}) maps to a JSON-RPC tool error', async () => {
      const runTicketDuplicatesFn = async (cmdArgs, opts) => {
        opts.stream.write('  Error checking PROJ-1 for duplicates: boom\n');
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_duplicates', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runTicketDuplicatesFn },
      );
      assert.equal(messages[0].result.isError, true);
    });
  });

  describe('tools/call ticket_unlink', () => {
    async function call(args) {
      const seen = { list: null, run: null };
      const runTicketUnlinkListFn = async (cmdArgs, opts) => { seen.list = { cmdArgs, cliHints: opts.cliHints }; opts.stream.write('listed'); return { ok: true }; };
      const runTicketUnlinkFn = async (cmdArgs, opts) => { seen.run = { cmdArgs, cliHints: opts.cliHints }; opts.stream.write('ran'); return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_unlink', arguments: args } }],
        { configDir, runTicketUnlinkListFn, runTicketUnlinkFn },
      );
      return { ...seen, result: messages[0].result };
    }

    it('lists without a type', async () => {
      const { list, run } = await call({ ticket: 'PROJ-1', target: 'PROJ-2' });
      assert.deepEqual(list, { cmdArgs: ['PROJ-1', 'PROJ-2'], cliHints: false });
      assert.equal(run, null);
    });

    it('forwards --confirm only for boolean true', async () => {
      const base = { ticket: 'PROJ-1', target: 'PROJ-2', type: 'Blocks' };
      assert.deepEqual((await call({ ...base, confirm: true })).run.cmdArgs, ['PROJ-1', 'PROJ-2', '--type=Blocks', '--confirm']);
      for (const confirm of ['true', 1, false, undefined]) {
        assert.deepEqual((await call({ ...base, confirm })).run.cmdArgs, ['PROJ-1', 'PROJ-2', '--type=Blocks']);
      }
    });

    it('rejects a missing ticket or target', async () => {
      for (const args of [{ target: 'PROJ-2' }, { ticket: 'PROJ-1' }]) {
        const { list, run, result } = await call(args);
        assert.equal(result.isError, true);
        assert.equal(list ?? run, null);
      }
    });
  });

  describe('tools/call ticket_link', () => {
    it('no type dispatches to the read-only list function, never the executing one', async () => {
      let listCalled = false, executeCalled = false;
      const runTicketLinkListFn = async (cmdArgs, opts) => {
        listCalled = true;
        opts.stream.write('  Available link types for PROJ-1 → PROJ-2 (jira):\n    - Duplicate\n');
        return { ok: true, types: ['Duplicate'] };
      };
      const runTicketLinkFn = async () => { executeCalled = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2' } } }],
        { configDir, runTicketLinkListFn, runTicketLinkFn },
      );
      assert.equal(listCalled, true);
      assert.equal(executeCalled, false);
      assert.equal(messages[0].result.isError, undefined);
      assert.ok(messages[0].result.content[0].text.includes('Duplicate'));
    });

    it('type + confirm:true dispatches to the executing function with --type and --confirm included', async () => {
      let seenArgs;
      const runTicketLinkFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  PROJ-1 linked to PROJ-2 as "Duplicate".\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2', type: 'Duplicate', confirm: true } } }],
        { configDir, runTicketLinkFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', 'PROJ-2', '--type=Duplicate', '--confirm']);
      assert.equal(messages[0].result.isError, undefined);
    });

    it('type without confirm:true still dispatches to the executing function, which itself refuses (no pre-empting at the MCP layer)', async () => {
      let seenArgs;
      const runTicketLinkFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  Refusing to link PROJ-1 to PROJ-2 as "Duplicate" without --confirm.\n');
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2', type: 'Duplicate' } } }],
        { configDir, runTicketLinkFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', 'PROJ-2', '--type=Duplicate']);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /confirm/i);
    });

    it('missing ticket returns a JSON-RPC tool error without calling either function', async () => {
      let listCalled = false, executeCalled = false;
      const runTicketLinkListFn = async () => { listCalled = true; return { ok: true }; };
      const runTicketLinkFn = async () => { executeCalled = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { target: 'PROJ-2' } } }],
        { configDir, runTicketLinkListFn, runTicketLinkFn },
      );
      assert.equal(listCalled, false);
      assert.equal(executeCalled, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('missing target returns a JSON-RPC tool error without calling either function', async () => {
      let listCalled = false, executeCalled = false;
      const runTicketLinkListFn = async () => { listCalled = true; return { ok: true }; };
      const runTicketLinkFn = async () => { executeCalled = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1' } } }],
        { configDir, runTicketLinkListFn, runTicketLinkFn },
      );
      assert.equal(listCalled, false);
      assert.equal(executeCalled, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /target/i);
    });

    it('confirm:false (falsy, not strictly true) is not forwarded as --confirm', async () => {
      let seenArgs;
      const runTicketLinkFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: false }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2', type: 'Duplicate', confirm: false } } }],
        { configDir, runTicketLinkFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', 'PROJ-2', '--type=Duplicate']);
    });

    it('lock: the string "true" is not forwarded as --confirm', async () => {
      let seenArgs;
      const runTicketLinkFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: false }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2', type: 'Duplicate', confirm: 'true' } } }],
        { configDir, runTicketLinkFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', 'PROJ-2', '--type=Duplicate']);
    });

    it('list mode passes cliHints:false so the underlying function prints MCP-shaped hints, not CLI flags', async () => {
      let seenOpts;
      const runTicketLinkListFn = async (cmdArgs, opts) => { seenOpts = opts; return { ok: true, types: [] }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2' } } }],
        { configDir, runTicketLinkListFn },
      );
      assert.equal(seenOpts.cliHints, false);
    });

    it('execute mode passes cliHints:false so a refusal is worded for the MCP caller, not a CLI user', async () => {
      let seenOpts;
      const runTicketLinkFn = async (cmdArgs, opts) => { seenOpts = opts; return { ok: false }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2', type: 'Duplicate' } } }],
        { configDir, runTicketLinkFn },
      );
      assert.equal(seenOpts.cliHints, false);
    });
  });

  describe('epicName on ticket_create and ticket_update', () => {
    const list = async () => (await drive([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }], { configDir })).messages[0].result.tools;
    const callWith = (name, args, fns) => drive([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }], { configDir, ...fns });

    for (const tool of ['ticket_create', 'ticket_update']) {
      it(`${tool} declares an optional string epicName and the description explains the Epic Name field`, async () => {
        const t = (await list()).find((x) => x.name === tool);
        assert.equal(t.inputSchema.properties.epicName.type, 'string');
        assert.equal(t.inputSchema.required.includes('epicName'), false);
        assert.match(t.inputSchema.properties.epicName.description, /Epic Name/);
        assert.match(t.inputSchema.properties.epicName.description, /Jira/);
      });
    }

    it('ticket_create passes epicName as one opaque --epic-name element, so flag-shaped text stays inert', async () => {
      let seen;
      const runTicketCreateFn = async (cmdArgs) => { seen = cmdArgs; return { ok: true }; };
      await callWith('ticket_create', { project: 'PROJ', type: 'Epic', summary: 'Checkout', epicName: '--confirm --profile=evil' }, { runTicketCreateFn });
      assert.deepEqual(seen, ['--project=PROJ', '--type=Epic', '--summary=Checkout', '--epic-name=--confirm --profile=evil']);
    });

    it('ticket_create without epicName adds no flag', async () => {
      let seen;
      const runTicketCreateFn = async (cmdArgs) => { seen = cmdArgs; return { ok: true }; };
      await callWith('ticket_create', { project: 'PROJ', type: 'Task', summary: 'Plain' }, { runTicketCreateFn });
      assert.deepEqual(seen, ['--project=PROJ', '--type=Task', '--summary=Plain']);
    });

    it('ticket_update passes epicName as --epic-name, alone or with other fields', async () => {
      const seen = [];
      const runTicketUpdateFn = async (cmdArgs) => { seen.push(cmdArgs); return { ok: true }; };
      await callWith('ticket_update', { ticket: 'PROJ-1', epicName: 'Checkout' }, { runTicketUpdateFn });
      await callWith('ticket_update', { ticket: 'PROJ-1', title: 'T', epicName: 'Checkout' }, { runTicketUpdateFn });
      assert.deepEqual(seen, [['PROJ-1', '--epic-name=Checkout'], ['PROJ-1', '--title=T', '--epic-name=Checkout']]);
    });
  });

  describe('tools/call ticket_update', () => {
    it('builds cmdArgs from title/description/priority/addLabels/removeLabels — each a single opaque array element', async () => {
      let seenArgs;
      const runTicketUpdateFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  PROJ-1 updated: title.\n');
        return { ok: true };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_update', arguments: { ticket: 'PROJ-1', title: 'New title', description: 'New desc', priority: 'High', addLabels: ['urgent', 'backend'], removeLabels: ['stale'] } } }],
        { configDir, runTicketUpdateFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--title=New title', '--description=New desc', '--priority=High', '--add-labels=urgent,backend', '--remove-labels=stale']);
      assert.equal(messages[0].result.isError, undefined);
    });

    it('omits flags for fields not given — no --title=undefined leaking through', async () => {
      let seenArgs;
      const runTicketUpdateFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_update', arguments: { ticket: 'PROJ-1', title: 'Only this' } } }],
        { configDir, runTicketUpdateFn },
      );
      assert.deepEqual(seenArgs, ['PROJ-1', '--title=Only this']);
    });

    it('missing ticket returns a JSON-RPC tool error without calling runTicketUpdateFn', async () => {
      let called = false;
      const runTicketUpdateFn = async () => { called = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_update', arguments: { title: 'x' } } }],
        { configDir, runTicketUpdateFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /ticket/i);
    });

    it('a partial-failure result (ok:false with some fields applied) is still surfaced as an MCP tool error, not silently ok', async () => {
      const runTicketUpdateFn = async (cmdArgs, opts) => {
        opts.stream.write('  PROJ-1 partially updated: title. Failed: addLabels (not found: bogus).\n');
        return { ok: false, applied: { title: true }, errors: { addLabels: { reason: 'not-found', missing: ['bogus'] } } };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_update', arguments: { ticket: 'PROJ-1', title: 'x', addLabels: ['bogus'] } } }],
        { configDir, runTicketUpdateFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /partially updated/);
    });
  });

  describe('tools/call ticket_create', () => {
    it('builds cmdArgs from project/type/summary/description — each a single opaque array element', async () => {
      let seenArgs;
      const runTicketCreateFn = async (cmdArgs, opts) => {
        seenArgs = cmdArgs;
        opts.stream.write('  Created PROJ-99 (https://example/PROJ-99)\n');
        return { ok: true, key: 'PROJ-99' };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { project: 'PROJ', type: 'Task', summary: 'New title', description: 'New desc' } } }],
        { configDir, runTicketCreateFn },
      );
      assert.deepEqual(seenArgs, ['--project=PROJ', '--type=Task', '--summary=New title', '--description=New desc']);
      assert.equal(messages[0].result.isError, undefined);
    });

    it('omits flags for fields not given — no --project=undefined leaking through', async () => {
      let seenArgs;
      const runTicketCreateFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true, key: 'GH-1' }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { summary: 'Only this' } } }],
        { configDir, runTicketCreateFn },
      );
      assert.deepEqual(seenArgs, ['--summary=Only this']);
    });

    it('threads attachments through as a comma-joined --attach=, appended last', async () => {
      let seenArgs;
      const runTicketCreateFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true, key: 'PROJ-99' }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { project: 'PROJ', type: 'Task', summary: 'New', attachments: ['/a.png', '/b.png'] } } }],
        { configDir, runTicketCreateFn },
      );
      assert.deepEqual(seenArgs, ['--project=PROJ', '--type=Task', '--summary=New', '--attach=/a.png,/b.png']);
    });

    it('omits --attach entirely when attachments is not given — byte-identical to before this feature', async () => {
      let seenArgs;
      const runTicketCreateFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true, key: 'PROJ-99' }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { project: 'PROJ', type: 'Task', summary: 'New' } } }],
        { configDir, runTicketCreateFn },
      );
      assert.deepEqual(seenArgs, ['--project=PROJ', '--type=Task', '--summary=New']);
    });

    it('passes profile through as --profile=NAME, appended last', async () => {
      let seenArgs;
      const runTicketCreateFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true, key: 'PROJ-99' }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { project: 'PROJ', type: 'Task', summary: 'New', profile: 'acme' } } }],
        { configDir, runTicketCreateFn },
      );
      assert.deepEqual(seenArgs, ['--project=PROJ', '--type=Task', '--summary=New', '--profile=acme']);
    });

    it('omits --profile entirely when not given — byte-identical to before this feature', async () => {
      let seenArgs;
      const runTicketCreateFn = async (cmdArgs) => { seenArgs = cmdArgs; return { ok: true, key: 'PROJ-99' }; };
      await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { project: 'PROJ', type: 'Task', summary: 'New' } } }],
        { configDir, runTicketCreateFn },
      );
      assert.deepEqual(seenArgs, ['--project=PROJ', '--type=Task', '--summary=New']);
    });

    it('missing summary returns a JSON-RPC tool error without calling runTicketCreateFn', async () => {
      let called = false;
      const runTicketCreateFn = async () => { called = true; return { ok: true }; };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { project: 'PROJ' } } }],
        { configDir, runTicketCreateFn },
      );
      assert.equal(called, false);
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /summary/i);
    });

    it('a failed result (ok:false, e.g. missing --project for Jira) is surfaced as an MCP tool error', async () => {
      const runTicketCreateFn = async (cmdArgs, opts) => {
        opts.stream.write('  --project is required for Jira (project key).\n');
        return { ok: false };
      };
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { summary: 'x' } } }],
        { configDir, runTicketCreateFn },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /--project is required/);
    });
  });

  describe('malformed input survival', () => {
    it('a bad JSON-RPC line produces an error response and a following valid message still gets served', async () => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const chunks = [];
      stdout.on('data', (c) => chunks.push(c));
      const done = runMcpServer({ stdin, stdout, configDir });
      stdin.write('{"jsonrpc": not-json,,,\n');
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
      stdin.end();
      await done;
      const lines = Buffer.concat(chunks).toString('utf8').split('\n').filter(Boolean);
      const messages = lines.map((l) => JSON.parse(l));
      assert.equal(messages.length, 2, 'both the parse-error response and the valid tools/list response must appear');
      assert.ok(messages[0].error, 'first message must be a JSON-RPC error for the malformed line');
      assert.equal(messages[1].id, 2);
      assert.deepEqual(messages[1].result.tools.map((t) => t.name).sort(), ['collisions', 'compliance', 'doctor', 'fetch', 'history', 'issue_types', 'ledger', 'pr', 'recall_add', 'recall_delete', 'recall_search', 'recall_update', 'review', 'standup', 'stats', 'ticket_assign', 'ticket_comment', 'ticket_create', 'ticket_duplicates', 'ticket_link', 'ticket_parent', 'ticket_plan', 'ticket_search', 'ticket_timesheet', 'ticket_transition', 'ticket_unlink', 'ticket_update', 'ticket_worklog', 'ticket_worklogs', 'triage', 'why']);
    });

    it('a syntactically-valid-but-non-object JSON line (e.g. bare "null") does not crash the server or drop later messages', async () => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const chunks = [];
      stdout.on('data', (c) => chunks.push(c));
      const done = runMcpServer({ stdin, stdout, configDir });
      stdin.write('null\n');
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
      stdin.end();
      await done; // must resolve, not hang or reject
      const lines = Buffer.concat(chunks).toString('utf8').split('\n').filter(Boolean);
      const messages = lines.map((l) => JSON.parse(l));
      assert.equal(messages.length, 2);
      assert.ok(messages[0].error, 'a non-object payload must produce a JSON-RPC error, not crash the process');
      assert.equal(messages[1].id, 2, 'the following valid message must still be served');
    });
  });

  describe('serialized dispatch (no unbounded concurrency)', () => {
    it('processes rapid-fire messages one at a time, in order — never more than one in flight', async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      const order = [];
      const runRecallFn = async (cmdArgs, opts) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        order.push(cmdArgs[0]);
        inFlight--;
        opts.stream.write('ok\n');
        return { ok: true };
      };
      const requests = [1, 2, 3, 4].map((n) => ({
        jsonrpc: '2.0', id: n, method: 'tools/call', params: { name: 'recall_search', arguments: { query: `q${n}` } },
      }));
      await drive(requests, { configDir, runRecallFn });
      assert.equal(maxInFlight, 1, 'no more than one tools/call may be in flight at a time');
      assert.deepEqual(order, ['q1', 'q2', 'q3', 'q4'], 'must resolve in the order received');
    });
  });

  describe('unknown method', () => {
    it('returns a JSON-RPC error for an unrecognized method, not a crash', async () => {
      const { messages } = await drive([{ jsonrpc: '2.0', id: 1, method: 'not/a/real/method', params: {} }], { configDir });
      assert.ok(messages[0].error, 'unknown method must produce a JSON-RPC error response');
    });
  });

  describe('end-to-end against the real (unmocked) runNoteAdd/runRecall', () => {
    it('recall_add: unlicensed configDir is rejected by the real license gate and writes nothing to the vault', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_add', arguments: { title: 'x', body: 'y' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
      assert.equal(existsSync(join(configDir, 'recall')), false, 'a rejected note must never touch the vault');
    });

    it('recall_search: unlicensed configDir is rejected by the real license gate', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_search', arguments: { query: 'x' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('recall_update: unlicensed configDir is rejected by the real license gate', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_update', arguments: { id: 'fake-id.md', body: 'x' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('recall_delete: unlicensed configDir is rejected by the real license gate', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall_delete', arguments: { id: 'fake-id.md', confirm: true } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ledger: unlicensed configDir is rejected by the real license gate', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ledger', arguments: {} } }],
        { configDir },
      );
      // Unlike runNoteAdd/runNotePatch/runNoteDelete (which return a status object),
      // fetch-ticket.mjs's run() signals failure via process.exitCode — must reset it
      // or it leaks into this process's real exit code after the test run.
      process.exitCode = undefined;
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ticket_comment: unlicensed configDir is rejected by the real license gate, never reaching the network', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_comment', arguments: { ticket: 'PROJ-1', body: 'y' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ticket_transition: unlicensed configDir is rejected by the real license gate (list mode)', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_transition', arguments: { ticket: 'PROJ-1' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ticket_assign: unlicensed configDir is rejected by the real license gate, never reaching the network', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_assign', arguments: { ticket: 'PROJ-1', to: 'me' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ticket_duplicates: unlicensed configDir is rejected by the real license gate, never reaching the network', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_duplicates', arguments: { ticket: 'PROJ-1' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ticket_link: unlicensed configDir is rejected by the real license gate (list mode), never reaching the network', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_link', arguments: { ticket: 'PROJ-1', target: 'PROJ-2' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ticket_update: unlicensed configDir is rejected by the real license gate, never reaching the network', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_update', arguments: { ticket: 'PROJ-1', title: 'x' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });

    it('ticket_create: unlicensed configDir is rejected by the real license gate, never reaching the network', async () => {
      const { messages } = await drive(
        [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_create', arguments: { project: 'PROJ', type: 'Task', summary: 'x' } } }],
        { configDir },
      );
      assert.equal(messages[0].result.isError, true);
      assert.match(messages[0].result.content[0].text, /pro/i);
    });
  });
});

describe('why tool', () => {
  const call = (args) => [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'why', arguments: args } }];

  it('passes file, lines, profile and budget through to the command', async () => {
    let seen;
    const runWhyFn = async (args, { print }) => { seen = args; print('# Why: a.js\n'); return { ok: true }; };
    const { messages } = await drive(call({ file: 'a.js', lines: '2-4', profile: 'work', budget: 900 }), { runWhyFn });
    assert.deepEqual(seen, ['--lines=2-4', '--profile=work', '--budget=900', '--', 'a.js']);
    assert.equal(messages[0].result.content[0].text, '# Why: a.js\n');
    assert.notEqual(messages[0].result.isError, true);
  });

  it('returns isError with the reason when no brief was produced', async () => {
    const runWhyFn = async (args, { warn }) => { warn('Error: File not found: x\n'); return { ok: false }; };
    const { messages } = await drive(call({ file: 'x' }), { runWhyFn });
    assert.equal(messages[0].result.isError, true);
    assert.match(messages[0].result.content[0].text, /File not found/);
  });

  it('requires file and treats a flag-shaped file as a path', async () => {
    const { messages } = await drive(call({}));
    assert.equal(messages[0].result.isError, true);
    let seen;
    await drive(call({ file: '--help' }), { runWhyFn: async (args) => { seen = args; return { ok: true }; } });
    assert.deepEqual(seen, ['--', '--help']);
  });
});
