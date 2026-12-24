/**
 * CLI command parser for ticketlens.
 * Routes arguments to the appropriate subcommand.
 */

export const TICKET_KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/;

/**
 * Jira/Linear project and team keys are always created uppercase, so any
 * lowercase input is a typo, never a distinct real key — safe to correct
 * silently before TICKET_KEY_PATTERN ever sees it.
 */
export function normalizeTicketKey(ticketKey, { stream } = {}) {
  if (!ticketKey) return ticketKey;
  const upper = ticketKey.toUpperCase();
  if (upper !== ticketKey && stream) {
    stream.write(`  Note: normalized "${ticketKey}" to "${upper}"\n`);
  }
  return upper;
}

export function parseCommand(args) {
  const first = args[0];

  if (args.length === 0 || first === '--help' || first === '-h' || first === '--no-input') {
    return { command: 'help', args: [] };
  }

  if (args.includes('--version') || args.includes('-v')) {
    return { command: 'version', args: [] };
  }

  if (first === 'triage') {
    return { command: 'triage', args: args.slice(1) };
  }

  if (first === 'init') {
    return { command: 'init', args: args.slice(1) };
  }

  if (first === 'switch') {
    return { command: 'switch', args: args.slice(1) };
  }

  if (first === 'config') {
    return { command: 'config', args: args.slice(1) };
  }

  if (first === 'activate') {
    return { command: 'activate', args: args.slice(1) };
  }

  if (first === 'license') {
    return { command: 'license', args: args.slice(1) };
  }

  if (first === 'cache') {
    return { command: 'cache', args: args.slice(1) };
  }

  if (first === 'delete') {
    return { command: 'delete', args: args.slice(1) };
  }

  if (first === 'profiles' || first === 'ls') {
    return { command: 'profiles', args: args.slice(1) };
  }

  // "get PROJ-123" — alias for the fetch command
  if (first === 'get') {
    return { command: 'fetch', args: args.slice(1) };
  }

  // "clear" — shorthand for "cache clear"
  if (first === 'clear') {
    return { command: 'cache', args: ['clear', ...args.slice(1)] };
  }

  if (first === 'schedule') {
    return { command: 'schedule', args: args.slice(1) };
  }

  if (first === 'ledger') {
    return { command: 'ledger', args: args.slice(1) };
  }

  if (first === 'why') {
    return { command: 'why', args: args.slice(1) };
  }

  if (first === 'install-hooks') {
    return { command: 'install-hooks', args: args.slice(1) };
  }

  if (first === 'pr') {
    return { command: 'pr', args: args.slice(1) };
  }

  if (first === 'compliance') {
    return { command: 'compliance', args: args.slice(1) };
  }

  if (first === 'review') {
    return { command: 'review', args: args.slice(1) };
  }

  if (first === 'standup') {
    return { command: 'standup', args: args.slice(1) };
  }

  if (first === 'login') {
    return { command: 'login', args: args.slice(1) };
  }

  if (first === 'logout') {
    return { command: 'logout', args: args.slice(1) };
  }

  if (first === 'sync') {
    return { command: 'sync', args: args.slice(1) };
  }

  if (first === 'update-skill') {
    return { command: 'update-skill', args: args.slice(1) };
  }

  if (first === 'collisions') {
    return { command: 'collisions', args: args.slice(1) };
  }

  if (first === 'history') {
    return { command: 'history', args: args.slice(1) };
  }

  if (first === 'stats') {
    return { command: 'stats', args: args.slice(1) };
  }

  if (first === 'issue-types') {
    return { command: 'issue-types', args: args.slice(1) };
  }

  if (first === 'doctor') {
    return { command: 'doctor', args: args.slice(1) };
  }

  if (first === 'note') {
    return { command: 'note', args: args.slice(1) };
  }

  if (first === 'recall') {
    return { command: 'recall', args: args.slice(1) };
  }

  if (first === 'mcp') {
    return { command: 'mcp', args: args.slice(1) };
  }

  if (first === 'cloud-keys') {
    return { command: 'cloud-keys', args: args.slice(1) };
  }

  if (first === 'comment') {
    return { command: 'comment', args: args.slice(1) };
  }

  if (first === 'transition') {
    return { command: 'transition', args: args.slice(1) };
  }

  if (first === 'assign') {
    return { command: 'assign', args: args.slice(1) };
  }

  if (first === 'worklog') {
    return { command: 'worklog', args: args.slice(1) };
  }

  if (first === 'worklogs') {
    return { command: 'worklogs', args: args.slice(1) };
  }

  if (first === 'timesheet') {
    return { command: 'timesheet', args: args.slice(1) };
  }

  if (first === 'parent') {
    return { command: 'parent', args: args.slice(1) };
  }

  if (first === 'plan') {
    return { command: 'plan', args: args.slice(1) };
  }

  if (first === 'search') {
    return { command: 'search', args: args.slice(1) };
  }

  if (first === 'duplicates') {
    return { command: 'duplicates', args: args.slice(1) };
  }

  if (first === 'link') {
    return { command: 'link', args: args.slice(1) };
  }

  if (first === 'unlink') {
    return { command: 'unlink', args: args.slice(1) };
  }

  if (first === 'update') {
    return { command: 'update', args: args.slice(1) };
  }

  if (first === 'create') {
    return { command: 'create', args: args.slice(1) };
  }

  // Anything that looks like a ticket key or any non-flag arg → fetch
  return { command: 'fetch', args };
}
