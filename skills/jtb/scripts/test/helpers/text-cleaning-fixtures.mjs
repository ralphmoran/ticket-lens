import { PassThrough } from 'node:stream';
import { runMcpServer } from '../../lib/mcp-server.mjs';

export const jsonFetch = (body, ok = true, status = 200) => async () => ({ ok, status, json: async () => body });

export function commandDeps(adapter, overrides = {}) {
  const lines = [];
  return {
    configDir: '/fake/config',
    stream: { write: (s) => lines.push(s) },
    output: () => lines.join(''),
    isLicensedFn: () => true,
    resolveConnectionFn: () => ({ baseUrl: 'https://jira.example.com' }),
    resolveAdapterFn: () => ({ type: 'jira', ...adapter }),
    claimActionFn: () => ({ claimed: true, remainingMs: 0 }),
    releaseActionFn: () => {},
    logActionFn: () => {},
    readMetadataCacheFn: () => null,
    writeMetadataCacheFn: () => {},
    actor: 'tester',
    ...overrides,
  };
}

/** runIssueTypes options whose tracker calls fail with `message`. */
export function issueTypeOpts(message) {
  const lines = [];
  const fail = async () => { throw new Error(message); };
  return {
    warned: () => lines.join(''),
    opts: {
      print: () => {},
      warn: (s) => lines.push(s),
      configDir: '/fake/config',
      resolveConnectionFn: () => ({ baseUrl: 'https://acme.atlassian.net', profileName: 'default' }),
      resolveAdapterFn: () => ({ type: 'jira', listCreatableProjects: fail, listIssueTypes: fail }),
      readMetadataCacheFn: () => null,
      writeMetadataCacheFn: () => {},
    },
  };
}

/** One tools/call round trip through the stdio server; returns the parsed reply. */
export async function mcpCall(name, deps, args = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let raw = '';
  stdout.on('data', (chunk) => { raw += chunk.toString('utf8'); });
  const done = runMcpServer({ stdin, stdout, configDir: '/fake/config', ...deps });
  stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
  await done;
  return JSON.parse(raw.trim());
}
