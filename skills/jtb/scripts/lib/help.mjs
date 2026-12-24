/**
 * Styled help output for TicketLens CLI.
 */

import { createStyler } from './ansi.mjs';
import { renderWordmark } from './wordmark.mjs';

export function printHelp({ stream = process.stdout } = {}) {
  const isTTY = stream.isTTY;
  const s = createStyler({ isTTY });

  // Column targets (visible chars):
  //   USAGE: command portion = 36, so descriptions always start at the same column
  //   OPTIONS: flag portion = 19, so descriptions always start at the same column
  //
  // Spaces after each item are computed as: target - visibleWidth(item)
  // ANSI codes (s.cyan, s.dim) add invisible bytes — they do NOT affect visible width.

  const lines = [
    '',
    `  ${s.bold('USAGE')}`,
    '',
    `    ${s.brand('tl')} ${s.dim('<anything>')}                       Shorthand for ${s.brand('ticketlens')}`,
    '',
    // Alignment targets (visible chars before description):
    //   Groups 1–2 (auth/setup):          column 40  (command portion ≤ 24)
    //   Group 3 (daily use):              column 42  (longest: "review [--branch=BRANCH]" = 39)
    //   Group 4 (account/maintenance):    column 43  (longest: "schedule [--stop|--status]" = 41)
    //   cloud-keys [add|remove|list|test] is an outlier at column 50 — kept with 2-space minimum.
    `    ${s.brand('ticketlens')} login                    Connect CLI to your TicketLens account`,
    `    ${s.brand('ticketlens')} logout                   Remove stored credentials`,
    `    ${s.brand('ticketlens')} sync                     Pull tracker profiles from the console`,
    '',
    `    ${s.brand('ticketlens')} init                     Configure connections locally`,
    `    ${s.brand('ticketlens')} switch                   Switch active profile`,
    `    ${s.brand('ticketlens')} config ${s.dim('[--profile=NAME]')}  Edit profile settings`,
    `    ${s.brand('ticketlens')} profiles                 List all configured profiles  ${s.dim('(alias: ls)')}`,
    '',
    `    ${s.brand('ticketlens')} ${s.dim('<TICKET-KEY>')} ${s.dim('[options]')}     Fetch a ticket brief`,
    `    ${s.brand('ticketlens')} get ${s.dim('<TICKET-KEY>')}           Same as above ${s.dim('(explicit alias)')}`,
    `    ${s.brand('ticketlens')} triage ${s.dim('[options]')}           Scan your assigned tickets`,
    `    ${s.brand('ticketlens')} collisions ${s.dim('[--json]')}        Show branch collisions with teammates  ${s.dim('[Team]')}`,
    `    ${s.brand('ticketlens')} review ${s.dim('[--branch=BRANCH]')}   Code-review context brief from current branch`,
    `    ${s.brand('ticketlens')} standup ${s.dim('[--since=N]')}        Standup summary from git log  ${s.dim('(last 24h by default)')}`,
    `    ${s.brand('ticketlens')} compliance ${s.dim('<TICKET-KEY>')}    Check requirements coverage  ${s.dim('[Pro/Free 3/mo]')}`,
    `    ${s.brand('ticketlens')} install-hooks ${s.dim('[--uninstall]')}  Git pre-push compliance gate`,
    `    ${s.brand('ticketlens')} pr ${s.dim('<TICKET-KEY>')}             Assemble a PR description from ticket context`,
    `    ${s.brand('ticketlens')} ledger ${s.dim('[--format=json|csv]')}  Export your signed compliance ledger  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} history ${s.dim('<TICKET-KEY>')}       Urgency timeline for a ticket  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} why ${s.dim('<file[:lines]>')}        The tickets behind a piece of code  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} stats ${s.dim('[options]')}            Personal response-time metrics from local history`,
    `    ${s.brand('ticketlens')} doctor ${s.dim('[--fix] [options]')}      Diagnose profile/license/connectivity/cache/queue problems`,
    `    ${s.brand('ticketlens')} note add ${s.dim('--title=... [--ticket=KEY] [--attach=a,b]')}  Save a Recall note  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} note delete ${s.dim('--id=... [--ticket=KEY]')}  Remove a note from your local vault  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} recall ${s.dim('<query|TICKET-KEY>')}   Search your saved Recall notes  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} recall sync                 Retry any notes stuck in the local queue  ${s.dim('[Team+]')}`,
    `    ${s.brand('ticketlens')} recall settings             Show effective retry-queue settings + capture strictness, fetched live  ${s.dim('[Team+]')}`,
    `    ${s.brand('ticketlens')} mcp                         Start the MCP stdio server (all CLI actions; each tool enforces its own tier)`,
    `    ${s.brand('ticketlens')} comment ${s.dim('<TICKET-KEY> --body=... [--attach=...]')}  Post a comment to the tracker  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} transition ${s.dim('<TICKET-KEY> [--target=... --confirm]')}  Move ticket status  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} assign ${s.dim('<TICKET-KEY> --to=me')}      Assign a ticket to yourself or (Jira) another dev  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} worklog ${s.dim('<KEY=DURATION ...> [--comment=... --started=...] --confirm')}  Log time on Jira tickets  ${s.dim('[Pro] [Jira only]')}`,
    `    ${s.brand('ticketlens')} worklogs ${s.dim('<KEY ...> [--from=YYYY-MM-DD --to=YYYY-MM-DD]')}  Read time logged, who and when, versus the estimate  ${s.dim('[Jira only]')}`,
    `    ${s.brand('ticketlens')} timesheet ${s.dim('[--from=YYYY-MM-DD --to=YYYY-MM-DD] [--user=NAME]')}  Your logged time by day and ticket; ${s.dim('--user')} is Team  ${s.dim('[Jira only]')}`,
    `    ${s.brand('ticketlens')} parent ${s.dim('<EPIC-KEY> <CHILD-KEY ...> [--confirm]')}  Put many tickets under one epic  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} plan ${s.dim('<KEY ...> [--sprint=ID|NAME|none] [--team=UUID|URL|none] [--confirm]')}  Set sprint and team on many tickets  ${s.dim('[Pro] [Jira Cloud]')}`,
    `    ${s.brand('ticketlens')} search ${s.dim('<TERM ...> [--project=KEY] | --jql="..."')}  Search Jira tickets, plain terms or raw JQL  ${s.dim('[Jira only]')}`,
    `    ${s.brand('ticketlens')} duplicates ${s.dim('<TICKET-KEY> [--threshold=N]')}  Find likely duplicate tickets  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} link ${s.dim('<SOURCE> <TARGET> [--type=... --confirm]')}  Link two tickets  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} unlink ${s.dim('<SOURCE> <TARGET> [--type=... --confirm]')}  Remove a link  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} update ${s.dim('<TICKET-KEY> [--title=... --description=... --priority=... --add-labels=... --remove-labels=... --epic-name=...]')}  Update fields  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} create ${s.dim('--project=... [--type=...] --summary=... [--description=...] [--epic-name=...] [--attach=...]')}  Create a new ticket  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} issue-types ${s.dim('[--profile=NAME] [--project=KEY] [--refresh]')}   Pre-fetch valid Jira issue types  ${s.dim('[Jira only]')}`,
    '',
    `    ${s.brand('ticketlens')} delete ${s.dim('<PROFILE-NAME>')}       Remove a profile`,
    `    ${s.brand('ticketlens')} activate ${s.dim('<KEY>')}              Activate a license key`,
    `    ${s.brand('ticketlens')} license                     Show license status`,
    `    ${s.brand('ticketlens')} cache ${s.dim('[size|clear]')}          Manage attachment cache  ${s.dim('(try cache --help)')}`,
    `    ${s.brand('ticketlens')} schedule ${s.dim('[--stop|--status|--local]')}  Manage digest schedule  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} cloud-keys ${s.dim('[add|remove|list|test]')}  Manage your encrypted AI provider keys  ${s.dim('[Pro]')}`,
    `    ${s.brand('ticketlens')} update-skill ${s.dim('[--dry-run]')}    Update /jtb skill in Claude Code and other AI assistants`,
    '',
    `  ${s.bold('GLOBAL OPTIONS')}`,
    '',
    `    ${s.brand('--no-input')}          Force non-interactive behavior even in a terminal`,
    `    ${s.brand('-v')}, ${s.brand('--version')}       Show version and exit ${s.dim('(same as ticketlens version)')}`,
    `    ${s.brand('clear')}               Alias for ${s.brand('cache clear')}`,
    '',
    `  ${s.bold('FETCH OPTIONS')}`,
    '',
    // visible widths: "--profile=NAME"=14, "--depth=N"=9, "--plain"=7, "--styled"=8,
    // "--no-attachments"=16, "--no-cache"=10  →  target=19
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Use a specific Jira profile`,
    `    ${s.brand('--depth')}=${s.dim('N')}          Traversal depth ${s.dim('(0=ticket only, 1=+linked, 2=deep)')}`,
    `    ${s.brand('--plain')}            Plain markdown output ${s.dim('(for piping / LLM)')}`,
    `    ${s.brand('--styled')}           Force ANSI-styled output`,
    `    ${s.brand('--no-attachments')}   Skip downloading attachments`,
    `    ${s.brand('--no-cache')}         Re-download attachments even if cached`,
    `    ${s.brand('--check')}            Append VCS diff + review instructions for Claude Code`,
    `    ${s.brand('--compliance')}       Check ticket requirements against local diff  ${s.dim('[Pro/Free 3/mo]')}`,
    `    ${s.brand('--summarize')}        Generate AI summary ${s.dim('(BYOK or --cloud) [Pro]')}`,
    `    ${s.brand('--handoff')}          AI handoff brief from comment thread ${s.dim('(BYOK or --cloud) [Pro]')}`,
    `    ${s.brand('--cloud')}            Route AI request through TicketLens API ${s.dim('[Pro]')}`,
    `    ${s.brand('--provider')}=${s.dim('NAME')}    Force AI provider ${s.dim('(anthropic|openai|groq)')}`,
    `    ${s.brand('--template')}=${s.dim('SLUG')}    Apply a brief template ${s.dim('(full|quick|code-review, or custom [Team])')}`,
    `    ${s.brand('--budget')}=${s.dim('N')}         Trim brief to fit a token budget  ${s.dim('[Pro]')}`,
    '',
    `  ${s.bold('TRIAGE OPTIONS')}`,
    '',
    // visible widths: "--profile=NAME"=14, "--stale=N"=9, "--status=X,Y"=12,
    // "--assignee=NAME"=15, "--sprint=NAME"=13, "--static"=8, "--plain"=7  →  target=19
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Use a specific Jira profile`,
    `    ${s.brand('--stale')}=${s.dim('N')}          Aging threshold in days ${s.dim('(default: 5)')}`,
    `    ${s.brand('--sort')}=${s.dim('ORDER')}       Sort order ${s.dim('(priority|urgency, default: urgency)')}`,
    `    ${s.brand('--status')}=${s.dim('X,Y')}       Override statuses to scan`,
    `    ${s.brand('--assignee')}=${s.dim('NAME')}    Triage another dev's tickets  ${s.dim('[Team]')}`,
    `    ${s.brand('--sprint')}=${s.dim('NAME')}      Filter by sprint name  ${s.dim('[Team]')}`,
    `    ${s.brand('--project')}=${s.dim('PROJ')}     Filter by Jira project key  ${s.dim('[Team]')}`,
    `    ${s.brand('--label')}=${s.dim('X,Y')}        Filter by label(s)  ${s.dim('[Team]')}`,
    `    ${s.brand('--priority')}=${s.dim('LEVEL')}   Filter by priority  ${s.dim('(e.g. High, Blocker) [Team]')}`,
    `    ${s.brand('--export')}=${s.dim('FORMAT')}    Export results to file  ${s.dim('(csv|json) [Team]')}`,
    `    ${s.brand('--push')}             Push snapshot (with labels) to Console queue  ${s.dim('[Team]')}`,
    `    ${s.brand('--share')}            Generate a 24h share URL  ${s.dim('(recipients need no login) [Team]')}`,
    `    ${s.brand('--all')}              Triage all configured profiles at once  ${s.dim('[Pro]')}`,
    `    ${s.brand('--save')}=${s.dim('FILE')}        Save ANSI-stripped output to file  ${s.dim('[Pro]')}`,
    `    ${s.brand('--digest')}           POST scored results to digest endpoint  ${s.dim('[Pro]')}`,
    `    ${s.brand('--static')}           Static table output ${s.dim('(skip interactive mode)')}`,
    `    ${s.brand('--plain')}            Plain markdown output ${s.dim('(for piping / LLM)')}`,
    `    ${s.brand('--styled')}           Force ANSI-styled table output`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens login                   ${s.dim('# first-time setup')}`,
    `    ${s.dim('$')} ticketlens sync                    ${s.dim('# pull connections from console')}`,
    `    ${s.dim('$')} ticketlens PROJ-123`,
    `    ${s.dim('$')} ticketlens get PROJ-123 --depth=0 --profile=myteam`,
    `    ${s.dim('$')} ticketlens triage`,
    `    ${s.dim('$')} ticketlens triage --profile=acme --stale=3`,
    `    ${s.dim('$')} ticketlens triage --sort=priority`,
    `    ${s.dim('$')} ticketlens triage --static`,
    '',
    `  ${s.bold('CONFIGURATION')}`,
    '',
    `    ${s.dim('CLI token:')}    ~/.ticketlens/cli-token  ${s.dim('(written by ticketlens login)')}`,
    `    ${s.dim('Profiles:')}     ~/.ticketlens/profiles.json`,
    `    ${s.dim('Credentials:')}  ~/.ticketlens/credentials.json`,
    `    ${s.dim('License:')}      ~/.ticketlens/license.json`,
    '',
    `    ${s.dim('Or use env vars:')} JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN`,
    `    ${s.dim('               ')} TICKETLENS_API_URL  ${s.dim('(override API host for local dev)')}`,
    '',
    `    ${s.dim('BYOK AI keys')}  ${s.dim('(stored encrypted on your account):')}`,
    `    ${s.dim('               ')} ticketlens cloud-keys add groq ${s.dim('<key>')}`,
    `    ${s.dim('               ')} ticketlens cloud-keys add anthropic ${s.dim('<key>')}`,
    `    ${s.dim('               ')} ticketlens cloud-keys add openai ${s.dim('<key>')}`,
    `    ${s.dim('               ')} ${s.dim('Set default:')} ticketlens config set aiProvider ${s.dim('<anthropic|openai|groq>')}`,
    `    ${s.dim('               ')} ${s.dim('Or manage keys at:')} ${s.dim('Console → Admin → AI Settings')}`,
    '',
    '',
  ];

  stream.write(renderWordmark({ stream }) + lines.join('\n') + '\n');
}

export function printFetchHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('<TICKET-KEY>')} ${s.dim('[options]')}`,
    '',
    `  Fetch a Jira ticket's full context: description, comments, labels,`,
    `  linked issues (each with its relation), and code references.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Use a specific Jira profile`,
    // visible widths: "--profile=NAME"=14, "--depth=N"=9, "--plain"=7, "--styled"=8,
    // "--no-attachments"=16, "--no-cache"=10, "-h, --help"=10  →  target=19
    `    ${s.brand('--depth')}=${s.dim('N')}          Traversal depth ${s.dim('(default: 1)')}`,
    `                       ${s.dim('0 = target ticket only')}`,
    `                       ${s.dim('1 = + linked ticket details')}`,
    `                       ${s.dim('2 = + linked-of-linked')}`,
    `    ${s.brand('--plain')}            Plain markdown output`,
    `    ${s.brand('--styled')}           Force ANSI-styled output`,
    `    ${s.brand('--no-attachments')}   Skip downloading attachments`,
    `    ${s.brand('--no-cache')}         Re-download attachments even if cached`,
    `    ${s.brand('--check')}            Append VCS diff + review instructions for Claude Code`,
    `    ${s.brand('--compliance')}       Check ticket requirements against local diff  ${s.dim('[Pro/Free 3/mo]')}`,
    `    ${s.brand('--summarize')}        Generate AI summary ${s.dim('(BYOK or --cloud) [Pro]')}`,
    `    ${s.brand('--handoff')}          AI handoff brief from comment thread ${s.dim('(BYOK or --cloud) [Pro]')}`,
    `    ${s.brand('--cloud')}            Route AI request through TicketLens API ${s.dim('[Pro]')}`,
    `    ${s.brand('--provider')}=${s.dim('NAME')}    Force AI provider ${s.dim('(anthropic|openai|groq)')}`,
    `    ${s.brand('--template')}=${s.dim('SLUG')}    Apply a brief template ${s.dim('(full|quick|code-review, or custom [Team])')}`,
    `    ${s.brand('--budget')}=${s.dim('N')}         Trim brief to fit a token budget  ${s.dim('[Pro]')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}         Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens PROJ-123`,
    `    ${s.dim('$')} ticketlens PROJ-123 --depth=0`,
    `    ${s.dim('$')} ticketlens PROJ-123 --profile=acme --depth=2`,
    `    ${s.dim('$')} ticketlens PROJ-123 --handoff`,
    `    ${s.dim('$')} ticketlens PROJ-123 --handoff --cloud`,
    `    ${s.dim('$')} ticketlens PROJ-123 --summarize --provider=groq`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printHistoryHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('history')} ${s.dim('TICKET-KEY')}  ${s.dim('[Pro]')}`,
    '',
    `  Show this ticket's urgency timeline from your local triage history — ${s.dim('[Pro]')}`,
    `  every prior triage scan that surfaced it, with the urgency level and reason`,
    `  computed at that point in time. Read-only, entirely local — no network call.`,
    '',
    `  ${s.bold('ARGUMENTS')}`,
    '',
    `    ${s.brand('TICKET-KEY')}   The ticket to show history for ${s.dim('(required)')}`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens history PROJ-123`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printWhyHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('why')} ${s.dim('<file[:lines]> [options]')}  ${s.dim('[Pro]')}`,
    '',
    `  Show why code exists: git blame, then the ticket behind each commit, then`,
    `  its context and your Recall notes. Keys come from commit messages and branch`,
    `  names (Jira, Linear, GitHub). Blamed source lines are never printed.`,
    `  Lists up to 10 commits and fetches up to 3 tickets; says what it left out.`,
    '',
    `  ${s.bold('ARGUMENTS')}`,
    '',
    `    ${s.brand('file[:lines]')}       A tracked file, optionally ${s.dim('file:12')} or ${s.dim('file:12-40')}`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--lines=N-M')}        Line range, instead of the ${s.dim(':N-M')} suffix`,
    `    ${s.brand('--profile=NAME')}     Use this connection profile`,
    `    ${s.brand('--budget=N')}         Token budget for the output (default 4000, minimum 500)`,
    `    ${s.brand('--no-cache')}         Fetch tickets again instead of using a cached brief`,
    `    ${s.brand('-h')}, ${s.brand('--help')}         Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens why src/billing.js`,
    `    ${s.dim('$')} ticketlens why src/billing.js:40-72 --budget=1500`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

const ANSI_RE_HELP = /\x1b\[[0-9;]*m/g;
function padRightVis(str, len) {
  const vis = str.replace(ANSI_RE_HELP, '').length;
  return str + ' '.repeat(Math.max(0, len - vis));
}

export function printProfiles({ stream = process.stdout, config, plain = false } = {}) {
  const isTTY = !plain && stream.isTTY;
  const s = createStyler({ isTTY });
  const profiles = config?.profiles || {};
  const names = Object.keys(profiles);

  if (names.length === 0) {
    stream.write(`\n  No profiles configured.\n  Run ${s.cyan('ticketlens init')} to set one up.\n\n`);
    return;
  }

  // Active = explicitly set default, else first profile in file
  const active = config?.default || names[0];
  const defaultIsExplicit = !!config?.default;

  const getData = (name) => {
    const p = profiles[name];
    return {
      prefixes: (p.ticketPrefixes || []).join(', ') || '—',
      statuses: (p.triageStatuses || []).join(', ') || '—',
      url: p.baseUrl || '',
    };
  };

  if (plain) {
    for (const name of names) {
      const { url, prefixes, statuses } = getData(name);
      stream.write(`${name}\t${name === active ? 'active' : 'inactive'}\t${url}\t${prefixes}\t${statuses}\n`);
    }
    return;
  }

  const MAX_STATUS_W = 45;
  const nameW = Math.max('Profile'.length, ...names.map(n => n.length));
  const urlW = Math.max('URL'.length, ...names.map(n => getData(n).url.length));
  const prefW = Math.max('Prefixes'.length, ...names.map(n => getData(n).prefixes.length));

  // Header + separator (4 chars before name = 2 leading + indicator + space)
  const hdr = `    ${padRightVis('Profile', nameW + 2)}${padRightVis('URL', urlW + 2)}${padRightVis('Prefixes', prefW + 2)}Statuses`;
  const sep = `    ${'─'.repeat(nameW).padEnd(nameW + 2)}${'─'.repeat(urlW).padEnd(urlW + 2)}${'─'.repeat(prefW).padEnd(prefW + 2)}${'─'.repeat('Statuses'.length)}`;

  const lines = ['', s.dim(hdr), s.dim(sep)];

  for (const name of names) {
    const { url, prefixes, statuses } = getData(name);
    const isActive = name === active;
    const indicator = isActive ? s.green('●') : s.dim('○');
    const nameStyled = isActive ? s.bold(s.cyan(name)) : name;
    const statusDisplay = statuses.length > MAX_STATUS_W
      ? statuses.slice(0, MAX_STATUS_W - 1) + '…'
      : statuses;
    lines.push(
      `  ${indicator} ` +
      padRightVis(nameStyled, nameW + 2) +
      url.padEnd(urlW + 2) +
      prefixes.padEnd(prefW + 2) +
      statusDisplay
    );
  }
  lines.push('');

  const activeNote = defaultIsExplicit
    ? `${s.dim('Active:')} ${s.cyan(active)}`
    : `${s.dim('Active:')} ${s.cyan(active)} ${s.dim('(first — run ticketlens switch to set default)')}`;
  lines.push(`  ${activeNote}  ${s.dim('·  ticketlens switch  ·  ticketlens config --profile=NAME')}`);
  lines.push('');

  stream.write(lines.join('\n') + '\n');
}

export function printLoginHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('login')} ${s.dim('[--manual]')}`,
    '',
    `  Connect the CLI to your TicketLens account.`,
    `  Opens a browser window to authorize — no copy-pasting required.`,
    '',
    `  ${s.bold('HOW IT WORKS')}`,
    '',
    `    1. Run ${s.cyan('ticketlens login')} — your browser opens the authorize page`,
    `    2. Click ${s.bold('Authorize TicketLens CLI')} while logged in to the Console`,
    `    3. The terminal confirms login automatically`,
    `    4. Run ${s.cyan('ticketlens sync')} to pull your tracker connections`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--manual')}            Paste a token instead of using the browser`,
    `                       ${s.dim('Useful for CI, SSH sessions, or headless environments.')}`,
    `                       ${s.dim(`Generate a token at ${s.cyan('<console-url>/console/account')}`)}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}         Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens login             ${s.dim('# opens browser (default)')}`,
    `    ${s.dim('$')} ticketlens login --manual     ${s.dim('# paste token (CI / headless)')}`,
    `    ${s.dim('$')} ticketlens sync               ${s.dim('# after login, pull connections')}`,
    '',
    `  ${s.bold('FILES')}`,
    '',
    `    ${s.dim('Token saved to:')}  ~/.ticketlens/cli-token  ${s.dim('(written by ticketlens login)')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printLogoutHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('logout')}`,
    '',
    `  Remove the stored CLI token, disconnecting this machine from your`,
    `  TicketLens account. Local profiles and credentials are kept intact.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens logout`,
    `    ${s.dim('$')} ticketlens login   ${s.dim('# re-authenticate')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printSyncHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('sync')}`,
    '',
    `  Pull tracker connections from the TicketLens console and write them`,
    `  to ${s.dim('~/.ticketlens/profiles.json')}. Requires ${s.cyan('ticketlens login')} first.`,
    '',
    `  Profiles that need credentials will be listed with a reminder to`,
    `  run ${s.cyan('ticketlens config --profile=NAME')} to add them.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens login`,
    `    ${s.dim('$')} ticketlens sync`,
    `    ${s.dim('$')} ticketlens profiles   ${s.dim('# verify pulled connections')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printActivateHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('activate')} ${s.dim('<LICENSE-KEY>')}`,
    '',
    `  Activate a Pro or Team license key to unlock paid features.`,
    `  Validates the key online and writes the result to ${s.dim('~/.ticketlens/license.json')}.`,
    '',
    `  ${s.bold('ARGUMENTS')}`,
    '',
    `    ${s.brand('<LICENSE-KEY>')}   Your LemonSqueezy license key`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}      Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens activate tl_abc123xxxx`,
    `    ${s.dim('$')} ticketlens license             ${s.dim('# verify activation')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printLicenseHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('license')}`,
    '',
    `  Show current license status: tier, email, and last validation date.`,
    `  License is re-validated automatically in the background every 7 days.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens license`,
    `    ${s.dim('$')} ticketlens activate ${s.dim('<KEY>')}   ${s.dim('# activate or renew')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printDeleteHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('delete')} ${s.dim('<PROFILE-NAME>')}`,
    '',
    `  Permanently remove a locally configured profile. In TTY mode, prompts`,
    `  for confirmation before deleting. Pass ${s.cyan('--yes')} to skip the prompt.`,
    '',
    `  ${s.bold('ARGUMENTS')}`,
    '',
    `    ${s.brand('<PROFILE-NAME>')}   Name of the profile to remove`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--yes')}, ${s.brand('-y')}     Skip confirmation prompt`,
    `    ${s.brand('-h')}, ${s.brand('--help')}    Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens delete myprofile`,
    `    ${s.dim('$')} ticketlens delete myprofile --yes`,
    `    ${s.dim('$')} ticketlens profiles                ${s.dim('# list remaining profiles')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printProfilesHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('profiles')} ${s.dim('[--plain]')}`,
    '',
    `  List all locally configured Jira profiles and their active status.`,
    `  Also available as ${s.cyan('ticketlens ls')}.`,
    '',
    `  ${s.bold('SUBCOMMANDS')}`,
    '',
    `    ${s.brand('set-team')} ${s.dim('<profile> [team name]')}`,
    `        Route this profile's Recall notes to a specific Console team —`,
    `        for accounts that belong to more than one team. Omit the team name`,
    `        to pick one interactively from your synced teams. Stored by id,`,
    `        refreshed by ${s.cyan('ticketlens login')}/${s.cyan('ticketlens sync')}.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--plain')}          Tab-separated output ${s.dim('(for scripting)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}     Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens profiles`,
    `    ${s.dim('$')} ticketlens ls`,
    `    ${s.dim('$')} ticketlens profiles --plain`,
    `    ${s.dim('$')} ticketlens profiles set-team work "Team Manager's Team"`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printScheduleHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('schedule')} ${s.dim('[--stop|--status|--local]')}  ${s.dim('[Pro]')}`,
    '',
    `  Set up a recurring digest email with your triage results. ${s.dim('[Pro]')}`,
    `  Runs an interactive wizard to configure day, time, and timezone.`,
    `  Without Console login, falls back to local-only scheduling automatically —`,
    `  no interactive wizard, no digest email, just a cron/LaunchAgent entry that`,
    `  writes triage output to a file.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--stop')}        Cancel the active digest schedule`,
    `    ${s.brand('--status')}      Show current schedule configuration`,
    `    ${s.brand('--time')}=${s.dim('HH:MM')}  Pre-fill delivery/run time ${s.dim('(skips the interactive prompt)')}`,
    `    ${s.brand('--email')}=${s.dim('ADDR')}  Pre-fill delivery email ${s.dim('(Console-backed wizard only)')}`,
    `    ${s.brand('--timezone')}=${s.dim('TZ')}  Pre-fill timezone ${s.dim('(Console-backed wizard only)')}`,
    `    ${s.brand('--local')}       Local-only cron/LaunchAgent, no Console auth ${s.dim('(auto-detected when logged out)')}`,
    `    ${s.brand('--save')}=${s.dim('FILE')}   Output file for local mode ${s.dim('(required with --local)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens schedule`,
    `    ${s.dim('$')} ticketlens schedule --status`,
    `    ${s.dim('$')} ticketlens schedule --stop`,
    `    ${s.dim('$')} ticketlens schedule --local --time=07:00 --save=./triage.txt`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printInitHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('init')}`,
    '',
    `  Configure a new Jira connection locally using an interactive wizard.`,
    `  Supports Jira Cloud ${s.dim('(Basic auth)')} and Jira Server/DC ${s.dim('(Bearer PAT or Basic)')}`,
    '',
    `  After setup, run ${s.cyan('ticketlens PROJ-123')} to fetch your first ticket.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens init`,
    `    ${s.dim('$')} ticketlens profiles   ${s.dim('# verify the new profile')}`,
    '',
    `  ${s.dim('Tip: use')} ${s.cyan('ticketlens sync')} ${s.dim('instead to pull connections from the console.')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printNoteHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('note add')} ${s.dim('--title="..." [--ticket=KEY] [--tags=a,b] [--attach=a,b]')}  ${s.dim('[Pro]')}`,
    '',
    `  Save a short note about a ticket to your local Recall vault. ${s.dim('[Pro]')}`,
    `  Notes are saved at ${s.cyan('~/.ticketlens/recall/')} and matched into future ticket briefs.`,
    `  The note body is read from stdin.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--title')}=${s.dim('TEXT')}        Note title ${s.dim('(required)')}`,
    `    ${s.brand('--ticket')}=${s.dim('KEY')}        Ticket this note is about ${s.dim('(optional — omit for a general note)')}`,
    `    ${s.brand('--tags')}=${s.dim('a,b')}          Comma-separated tags`,
    `    ${s.brand('--include-attachments')}  Seed the note with text from this ticket's cached attachments`,
    `    ${s.brand('--attach')}=${s.dim('a,b')}          Comma-separated local files to save with the note ${s.dim('(10 on Free, 50 on Pro+)')}`,
    `    ${s.brand('--plain')}       Plain confirmation, no color (default when piped)`,
    `    ${s.brand('-h')}, ${s.brand('--help')}        Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} echo "Retry needs exponential backoff" | ticketlens note add --title="Retry gotcha" --ticket=PROD-123 --tags=bug`,
    '',
    `  ${s.bold('ticketlens note patch')} ${s.dim('--id="..." [--ticket=KEY] [--expect-mtime=MS] [--attach=a,b]')}  ${s.dim('[Pro]')}`,
    '',
    `  Overwrites an existing note's body with a better draft, read from stdin.`,
    `  Internal mechanism used by the jtb skill's note quality loop inside a Claude`,
    `  Code session — not typically invoked by hand. Every note it writes gets the`,
    `  same structural and secret-scan checks ${s.brand('note add')} applies to user input.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--id')}=${s.dim('ID')}             Note id to patch ${s.dim('(required)')}`,
    `    ${s.brand('--ticket')}=${s.dim('KEY')}         Ticket this note is about ${s.dim('(optional)')}`,
    `    ${s.brand('--expect-mtime')}=${s.dim('MS')}    File mtime (ms) the caller last observed ${s.dim('(optional)')} — a no-op,`,
    `                          not an overwrite, if the file changed since then`,
    `    ${s.brand('--attach')}=${s.dim('a,b')}         Append local files to the note, never replacing existing ones ${s.dim('(optional)')}`,
    '',
    `  ${s.bold('ticketlens note delete')} ${s.dim('--id="..." [--ticket=KEY] [--yes]')}  ${s.dim('[Pro]')}`,
    '',
    `  Removes a note from your local vault. Local only — if this note was already`,
    `  pushed to a team, teammates who pulled it keep their copy; deleting it there`,
    `  too is a manager action from the Console (Admin > Recall). In TTY mode,`,
    `  prompts for confirmation before deleting. Pass ${s.cyan('--yes')} (or ${s.cyan('-y')}) to skip the prompt.`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printRecallHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('recall')} ${s.dim('<query|TICKET-KEY>')}  ${s.dim('[Pro]')}`,
    '',
    `  Search your saved Recall notes. ${s.dim('[Pro]')}`,
    `  Works fully offline if you have no team. Logged in with team sync enabled,`,
    `  pulls the team's notes fresh before every search.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--plain')}       Plain output, no color (default when piped)`,
    `    ${s.brand('--full')}        Print each matching note's full body content`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('COMMANDS')}`,
    '',
    `    ${s.brand('sync')}          Manually retry any team-synced notes stuck in the local retry queue ${s.dim('[Team+, requires login]')}`,
    `    ${s.brand('settings')}      Show effective retry-queue settings (cooldown, timeout, queue limits) ${s.dim('[Team+]')}`,
    '',
    `  ${s.dim('Team+ = included on Team/Enterprise; available on Pro as a separate Recall add-on.')}`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens recall PROD-123`,
    `    ${s.dim('$')} ticketlens recall "retry backoff"`,
    `    ${s.dim('$')} ticketlens recall PROD-123 --plain`,
    `    ${s.dim('$')} ticketlens recall PROD-123 --full`,
    `    ${s.dim('$')} ticketlens recall sync`,
    `    ${s.dim('$')} ticketlens recall settings`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printMcpHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('mcp')}`,
    '',
    `  Start an MCP (Model Context Protocol) stdio server exposing CLI actions as`,
    `  native tools — ${s.cyan('fetch')}, ${s.cyan('triage')}, ${s.cyan('compliance')}, ${s.cyan('review')}, ${s.cyan('standup')}, ${s.cyan('pr')}, ${s.cyan('stats')}, ${s.cyan('history')},`,
    `  ${s.cyan('collisions')}, ${s.cyan('ledger')}, ${s.cyan('doctor')}, ${s.cyan('issue_types')}, ${s.cyan('recall_add')}, ${s.cyan('recall_update')}, ${s.cyan('recall_delete')},`,
    `  ${s.cyan('recall_search')}, ${s.cyan('ticket_comment')}, ${s.cyan('ticket_transition')}, ${s.cyan('ticket_assign')},`,
    `  ${s.cyan('ticket_duplicates')}, ${s.cyan('ticket_search')}, ${s.cyan('ticket_link')}, ${s.cyan('ticket_unlink')}, ${s.cyan('ticket_update')}, ${s.cyan('ticket_create')}, ${s.cyan('ticket_worklog')}, ${s.cyan('ticket_worklogs')}, ${s.cyan('ticket_timesheet')}, ${s.cyan('ticket_parent')}, ${s.cyan('ticket_plan')}, ${s.cyan('why')} — every CLI action`,
    `  now has an MCP tool, for any MCP-compatible AI harness, not just Claude Code.`,
    `  Thin adapter over the same code as ${s.cyan('TICKET-KEY')}/${s.cyan('doctor')}/${s.cyan('triage')}/${s.cyan('compliance')}/${s.cyan('review')}/`,
    `  ${s.cyan('standup')}/${s.cyan('pr')}/${s.cyan('stats')}/${s.cyan('history')}/${s.cyan('collisions')}/${s.cyan('ledger')}/${s.cyan('issue-types')}/${s.cyan('note add')}/${s.cyan('note patch')}/`,
    `  ${s.cyan('note delete')}/${s.cyan('recall')}/${s.cyan('comment')}/${s.cyan('transition')}/${s.cyan('assign')}/${s.cyan('duplicates')}/${s.cyan('link')}/${s.cyan('unlink')}/`,
    `  ${s.cyan('update')}/${s.cyan('create')}/${s.cyan('worklog')}/${s.cyan('worklogs')}/${s.cyan('timesheet')}/${s.cyan('parent')}/${s.cyan('plan')}/${s.cyan('search')}/${s.cyan('why')} above.`,
    `  ${s.cyan('fetch')}, ${s.cyan('doctor')}, and ${s.cyan('standup')} are Free; ${s.cyan('triage')} is Free with some Pro/Team-gated`,
    `  options (see ${s.cyan('ticketlens triage --help')}); ${s.cyan('compliance')} and ${s.cyan('pr')} are Free, sharing a`,
    `  3-checks/month cap on their requirements-coverage section, Pro unlimited; ${s.cyan('pr')}'s`,
    `  \`open: true\` (Pro) opens a real GitHub PR compare page instead of just printing the`,
    `  description — GitHub only, current branch must already be pushed to origin;`,
    `  ${s.cyan('compliance')}'s \`consensus: true\` (Pro) runs a multi-agent review server-side against`,
    `  a "consensus" role configured at Console > Admin > AI Roles, and always implies`,
    `  \`--yes\` under MCP, since there is no TTY for the cost-confirmation prompt;`,
    `  ${s.cyan('review')} is Free for branch/files/ticket context — its coverage/focus section`,
    `  requires Pro as a plain license check, not a draw on that same counter;`,
    `  ${s.cyan('stats')} is Free with a 7-day lookback, Pro extends it to 30 days, same split`,
    `  as ${s.cyan('ticketlens stats --help')}; ${s.cyan('history')} is entirely local and requires Pro;`,
    `  ${s.cyan('why')} (tickets behind a file or line range) requires Pro;`,
    `  ${s.cyan('collisions')} requires ${s.cyan('ticketlens login')} (Console access) plus a Team license;`,
    `  ${s.cyan('issue_types')} is Free and Jira-only — Linear/GitHub profiles get a clear`,
    `  "not available" instead of an empty result — every other tool needs Pro.`,
    `  ${s.cyan('ticket_transition')} is destructive when called with`,
    `  \`target\`+\`confirm: true\`; ${s.cyan('ticket_assign')}'s \`to: "me"\` self-assigns immediately,`,
    `  no confirm needed — assigning to another developer (Jira only) resolves`,
    `  \`to\` first and needs \`confirm: true\` once it matches exactly one candidate;`,
    `  ${s.cyan('ticket_worklog')} is Jira-only, logs as you only, and writes nothing without`,
    `  \`confirm: true\` (it previews instead) — a worklog cannot be deleted through TicketLens;`,
    `  ${s.cyan('ticket_worklogs')} is read-only and Free, Jira only: it reads the time logged on up to 20 tickets;`,
    `  ${s.cyan('ticket_timesheet')} is read-only, Jira only: your own logged time by day is Free, its \`user\` needs a Team license;`,
    `  ${s.cyan('ticket_parent')} sets one epic on up to 50 tickets (Jira/Linear), refuses sub-tasks, and`,
    `  writes nothing without \`confirm: true\` (it previews instead);`,
    `  ${s.cyan('ticket_plan')} sets a sprint and/or team on up to 50 tickets (Jira Cloud only), refuses sub-tasks,`,
    `  and writes nothing without \`confirm: true\` (it previews instead);`,
    `  ${s.cyan('ticket_search')} is read-only, Jira only: pass \`jql\` to run your own JQL as written;`,
    `  ${s.cyan('ticket_duplicates')} is read-only; ${s.cyan('ticket_link')} on GitHub closes the source issue as a`,
    `  duplicate — different semantics than Jira/Linear's relationship-only add; on Jira it`,
    `  also echoes the stored link read back from Jira;`,
    `  ${s.cyan('ticket_unlink')} removes one link; on GitHub it reopens an issue closed as that duplicate;`,
    `  ${s.cyan('ticket_update')} has no priority field on GitHub and can partially succeed;`,
    `  ${s.cyan('ticket_create')}/${s.cyan('ticket_update')} take \`epicName\` on Jira to name an epic (company-managed/Server/DC only);`,
    `  ${s.cyan('ticket_create')} has no ticket key to target — --profile/the default profile picks the`,
    `  tracker, and it fabricates a real item, the highest blast radius of this family.`,
    `  ${s.cyan('ledger')} exports the local, signed compliance audit trail — entirely local, no`,
    `  network call. ${s.cyan('recall_update')} overwrites an existing Recall note's body — internal`,
    `  plumbing for the note quality loop, not typically called directly.`,
    `  ${s.cyan('recall_delete')} is destructive and local-vault-only — requires \`confirm: true\`,`,
    `  alongside \`id\`, to actually execute; there is no interactive y/N prompt under`,
    `  MCP, so omitting it always fails rather than silently blocking.`,
    `  Long-running — exits when the client closes stdin.`,
    '',
    `  ${s.dim('If a tool call rejects a parameter you expect right after upgrading ticketlens,')}`,
    `  ${s.dim('this client session is still using the tool list it cached before the upgrade —')}`,
    `  ${s.dim('restart or reconnect the MCP client to pick up the new schema. The running')}`,
    `  ${s.dim('server is always current; only the client-side copy goes stale.')}`,
    '',
    `  ${s.dim('Starting the server itself is ungated, same as `mcp install`; each tool still')}`,
    `  ${s.dim('enforces its own license check at call time.')}`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('COMMANDS')}`,
    '',
    `    ${s.brand('install')}       Register "ticketlens mcp" into the current project's .mcp.json`,
    '',
    `  ${s.dim('install is ungated — writes the registration for anyone; the tools it')}`,
    `  ${s.dim('points at still require Pro at call time, same as note add/recall.')}`,
    '',
    `  ${s.bold('HARNESS CONFIG')}`,
    '',
    `    ${s.dim('{ "command": "ticketlens", "args": ["mcp"] }')}`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens mcp`,
    `    ${s.dim('$')} ticketlens mcp install`,
    `    ${s.dim('$')} ticketlens mcp install --dry-run`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printCommentHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('comment')} ${s.dim('TICKET-KEY --body="..." [--attach=path1,path2]')}  ${s.dim('[Pro]')}`,
    '',
    `  Post a comment directly to the ticket in its tracker (Jira/GitHub/Linear). ${s.dim('[Pro]')}`,
    `  Writes to the real tracker — this is not a local Recall note.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--body')}=${s.dim('TEXT')}      Comment body ${s.dim('(required)')}`,
    `    ${s.brand('--attach')}=${s.dim('PATHS')}   Comma-separated local file paths to attach ${s.dim('(optional, up to 50 files)')}`,
    `                    Images render as an inline thumbnail on Jira and Linear.`,
    `                    Not supported on GitHub — no attachment upload API exists there.`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}   Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}     Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens comment PROD-123 --body="Looks good, merging."`,
    `    ${s.dim('$')} ticketlens comment PROD-123 --body="See screenshot" --attach=./bug.png`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printTransitionHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('transition')} ${s.dim('TICKET-KEY [--target="..." --confirm]')}  ${s.dim('[Pro]')}`,
    '',
    `  Move a ticket to a new status in its tracker (Jira/GitHub/Linear). ${s.dim('[Pro]')}`,
    `  Called with just a ticket key, lists the tracker's current valid options`,
    `  without changing anything. Add ${s.brand('--target')} and ${s.brand('--confirm')} together to execute.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--target')}=${s.dim('NAME')}  Target status/transition name ${s.dim('(from the list, case-insensitive)')}`,
    `    ${s.brand('--confirm')}     Required alongside --target to actually execute`,
    `    ${s.brand('--profile')}=${s.dim('NAME')} Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens transition PROD-123`,
    `    ${s.dim('$')} ticketlens transition PROD-123 --target="Done" --confirm`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printAssignHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('assign')} ${s.dim('TICKET-KEY --to=me')}  ${s.dim('[Pro]')}`,
    '',
    `  Assign a ticket directly in its tracker (Jira/GitHub/Linear). ${s.dim('[Pro]')}`,
    `  ${s.brand('--to=me')} self-assigns immediately, no --confirm needed. Any other`,
    `  ${s.brand('--to')} (a name or email) assigns to another developer on Jira`,
    `  (Cloud and Server/DC). Resolves the name/email against real assignable users first:`,
    `  without --confirm it lists the match(es) instead of assigning; with`,
    `  --confirm it executes only if exactly one candidate matched. Results are`,
    `  cached locally per project for 3 days.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--to')}=${s.dim('me|"name or email"')}  Required`,
    `    ${s.brand('--confirm')}        Execute an assign-to-other match ${s.dim('(not needed for --to=me)')}`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}    Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}      Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens assign PROD-123 --to=me`,
    `    ${s.dim('$')} ticketlens assign PROD-123 --to="Jane Dev"`,
    `    ${s.dim('$')} ticketlens assign PROD-123 --to="Jane Dev" --confirm`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printWorklogHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('worklog')} ${s.dim('KEY=DURATION [KEY=DURATION ...] --confirm')}  ${s.dim('[Pro]')}`,
    '',
    `  Log time worked on one or more tickets. ${s.dim('[Pro]')}`,
    `  Jira only — GitHub and Linear have no worklog API. Always logs as you, the`,
    `  authenticated user; logging for someone else isn't supported.`,
    '',
    `  Every entry's format and tracker are checked before any is written, so a typo blocks the`,
    `  whole call. Jira-side failures (unknown ticket, no permission, time tracking off) are reported`,
    `  per ticket while writing, naming what already landed so a retry never repeats it.`,
    `  A worklog cannot be deleted through TicketLens, so nothing is written without`,
    `  ${s.brand('--confirm')} — without it you get a preview. Jira applies its own`,
    `  remaining-estimate and watcher-notification defaults.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('KEY=DURATION')}       One or more tickets, e.g. ${s.dim('PROJ-1=1h30m PROJ-2=45m')}. Hours and minutes`,
    `                       only (${s.dim('2h')}, ${s.dim('90m')}, ${s.dim('1h30m')}), up to 24h each. Days and weeks are`,
    `                       not accepted — Jira defines them per instance. Max 20 tickets, one`,
    `                       entry per ticket, 24h in total per call.`,
    `    ${s.brand('--comment')}=${s.dim('TEXT')}      Note attached to every worklog, up to 2000 characters ${s.dim('(optional; per-ticket notes need the MCP tool)')}`,
    `    ${s.brand('--started')}=${s.dim('ISO')}       When the work started, with a time, e.g. ${s.dim('2026-09-18T10:00:00-07:00')}.`,
    `                       Defaults to now; not in the future, not older than a year ${s.dim('(optional)')}`,
    `    ${s.brand('--confirm')}            Required to write anything`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}      Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}        Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens worklog PROJ-123=1h30m`,
    `    ${s.dim('$')} ticketlens worklog PROJ-123=1h30m --confirm`,
    `    ${s.dim('$')} ticketlens worklog PROJ-1=2h PROJ-2=45m --comment="Sprint work" --confirm`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printWorklogsHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('worklogs')} ${s.dim('KEY [KEY ...] [--from=YYYY-MM-DD] [--to=YYYY-MM-DD]')}  ${s.dim('[Jira only]')}`,
    '',
    `  Read the time logged on Jira tickets. Read-only, Free tier. Writes nothing.`,
    `  Jira only — GitHub and Linear have no worklog API, so those tickets are refused.`,
    `  Per ticket: Jira's own spent, estimate and remaining, then every entry (day, who, how long,`,
    `  note) oldest first, then the total, split by person when more than one worked on it.`,
    '',
    `  Totals add up the entries Jira shows you. An entry restricted to a group you are not in is`,
    `  not sent, so when Jira reports more time than the entries add up to, that is said.`,
    `  Days are your local calendar days. Shows the latest 100 entries per ticket.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('KEY')}                One or more tickets, e.g. ${s.dim('PROJ-1 PROJ-2')}. Max 20 per call.`,
    `    ${s.brand('--from')}=${s.dim('YYYY-MM-DD')}  Only entries started on or after this day ${s.dim('(optional)')}`,
    `    ${s.brand('--to')}=${s.dim('YYYY-MM-DD')}    Only entries started on or before this day ${s.dim('(optional)')}`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}       Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens worklogs PROJ-123`,
    `    ${s.dim('$')} ticketlens worklogs PROJ-1 PROJ-2 --from=2026-12-01 --to=2026-12-07`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printTimesheetHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('timesheet')} ${s.dim('[--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--user=NAME]')}  ${s.dim('[Jira only]')}`,
    '',
    `  Your logged time over a range of days, by day and ticket, with totals. Read-only, Free tier.`,
    `  Jira only — GitHub and Linear have no worklog API. Writes nothing.`,
    `  Default range: the Monday of this week through today. At most 31 days.`,
    `  Days are your local calendar days. Only the entries Jira shows you are counted.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--from')}=${s.dim('YYYY-MM-DD')}  First day ${s.dim('(optional; default Monday of this week)')}`,
    `    ${s.brand('--to')}=${s.dim('YYYY-MM-DD')}    Last day ${s.dim('(optional; default today)')}`,
    `    ${s.brand('--user')}=${s.dim('NAME')}       Someone else's time, by full display name or account id ${s.dim('[Team]')}`,
    `                       Jira does not report an unknown name as an error: if nothing shows, check the spelling.`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}       Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens timesheet`,
    `    ${s.dim('$')} ticketlens timesheet --from=2026-12-01 --to=2026-12-07`,
    `    ${s.dim('$')} ticketlens timesheet --user="Bo Lee" --from=2026-12-01`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printParentHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('parent')} ${s.dim('EPIC-KEY CHILD-KEY [CHILD-KEY ...] --confirm')}  ${s.dim('[Pro]')}`,
    '',
    `  Put many tickets under one epic. ${s.dim('[Pro]')}`,
    `  Jira and Linear. GitHub has no parent, so it is refused. Uses the epic's own connection`,
    `  for every child. On Jira Server/DC the epic is set through the Epic Link field.`,
    '',
    `  Every ticket is read before any is written: a sub-task, a missing ticket, or a bad key`,
    `  blocks the whole call. A child already under the epic is skipped, so a repeat is harmless.`,
    `  Writes go one ticket at a time; a failure is reported and the rest continue, a rate limit`,
    `  or 401 stops the batch. Each write is read back from the tracker.`,
    `  Nothing is written without ${s.brand('--confirm')} — without it you get a preview.`,
    `  A Jira epic with no Epic Name shows its children as "unlabelled-KEY": ${s.brand('parent')} warns and`,
    `  names the fix, ${s.brand('ticketlens update EPIC-KEY --epic-name="..."')}.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('EPIC-KEY')}           The epic (parent) ticket, e.g. ${s.dim('PROJ-1')}`,
    `    ${s.brand('CHILD-KEY')}          One or more tickets to put under it. Max 50, no repeats, not the epic itself.`,
    `    ${s.brand('--confirm')}          Required to write anything`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}      Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}        Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens parent PROJ-1 PROJ-2 PROJ-3`,
    `    ${s.dim('$')} ticketlens parent PROJ-1 PROJ-2 PROJ-3 --confirm`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printPlanHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('plan')} ${s.dim('KEY [KEY ...] [--sprint=ID|NAME|none] [--team=UUID|URL|none] --confirm')}  ${s.dim('[Pro]')}`,
    '',
    `  Put many tickets into a sprint, a team, or both. ${s.dim('[Pro]')}`,
    `  Jira Cloud only. Server/DC, GitHub and Linear are refused. Uses the first ticket's`,
    `  connection for every ticket. Give ${s.brand('--sprint')}, ${s.brand('--team')}, or both.`,
    '',
    `  Every ticket is read before any is written: a sub-task, a missing ticket, an unknown or`,
    `  closed sprint, or a bad key blocks the whole call. A ticket already in place is skipped,`,
    `  so a repeat is harmless. Writes go one ticket at a time; a failure is reported and the`,
    `  rest continue, a rate limit or 401 stops the batch. Each write is read back from Jira.`,
    `  Nothing is written without ${s.brand('--confirm')} — without it you get a preview.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('KEY')}                One or more tickets. Max 50, no repeats, no sub-tasks.`,
    `    ${s.brand('--sprint')}=${s.dim('VALUE')}     A sprint id, the exact name of an active or future sprint, or ${s.dim('none')}`,
    `                       to take the tickets out of their sprint. A closed sprint is refused;`,
    `                       two sprints with one name are listed, never guessed between.`,
    `                       A plain number is always read as an id, never as a name.`,
    `                       Planning into an active sprint is warned about in the preview.`,
    `    ${s.brand('--team')}=${s.dim('VALUE')}       A team id (UUID), a team profile URL, or ${s.dim('none')} to clear the team.`,
    `                       Team names are not looked up. The id is the last part of the team's`,
    `                       profile URL, after ${s.dim('/team/')}.`,
    `    ${s.brand('--confirm')}          Required to write anything`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}      Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}        Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens plan PROJ-1 PROJ-2 --sprint="Sprint 12"`,
    `    ${s.dim('$')} ticketlens plan PROJ-1 PROJ-2 --sprint=42 --team=36885b3c-1bf0-4f85-a357-c5b858c31de4 --confirm`,
    `    ${s.dim('$')} ticketlens plan PROJ-1 --sprint=none --team=none --confirm`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printDuplicatesHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('duplicates')} ${s.dim('TICKET-KEY [--threshold=0.35]')}  ${s.dim('[Pro]')}`,
    '',
    `  Find likely duplicate tickets in the same project (Jira/GitHub/Linear). ${s.dim('[Pro]')}`,
    `  Read-only — lists possible matches, never links or changes anything.`,
    `  On Jira, any ticket already linked as a "Duplicate" is always listed first —`,
    `  that's a confirmed relationship, not a guess. Everything else comes from a`,
    `  local title/description overlap score (no tracker scores similarity`,
    `  server-side) — not exact, treat those as a nudge to check.`,
    `  An empty result isn't a guarantee — this heuristic can miss real matches too.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--threshold')}=${s.dim('N')}   Minimum match score 0–1 to report ${s.dim('(default 0.35)')}`,
    `    ${s.brand('--profile')}=${s.dim('NAME')} Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens duplicates PROD-123`,
    `    ${s.dim('$')} ticketlens duplicates PROD-123 --threshold=0.5`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printSearchHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('search')} ${s.dim('<TERM ...> [--project=KEY[,KEY]] | --jql="..."')}  ${s.dim('[Jira only]')}`,
    '',
    `  Search Jira tickets. Read-only, Free tier. Jira only — GitHub and Linear are refused.`,
    `  Plain terms: every term must appear in the ticket text; newest updated first.`,
    `  Raw JQL: ${s.brand('--jql')} runs your query exactly as written — OR/AND groups, ORDER BY, anything Jira accepts.`,
    `  Wildcards: ${s.brand('*')} matches any characters, ${s.brand('?')} one character, e.g. ${s.dim('log*')} or ${s.dim('te?t')}. Jira does not allow one as the first character.`,
    `  Shows at most 25 tickets and says when more match. Jira's own error text is shown if it rejects a query.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--jql')}=${s.dim('"..."')}     Full JQL query, sent to Jira unchanged ${s.dim('(not with terms or --project)')}`,
    `    ${s.brand('--project')}=${s.dim('KEY,KEY')} Limit plain terms to these projects ${s.dim('(must share one profile)')}`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}   Jira site to search ${s.dim('(optional)')}`,
    `    ${s.brand('--')}            End of options: everything after it is a search term, even ${s.dim('-test')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}     Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens search xss --project=PROJ`,
    `    ${s.dim('$')} ticketlens search login acme`,
    `    ${s.dim('$')} ticketlens search 'log*' -- -test`,
    `    ${s.dim('$')} ticketlens search --jql='project = PROJ AND (text ~ "PROJ-101" OR (text ~ "login" AND text ~ "acme")) ORDER BY created DESC'`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printLinkHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('link')} ${s.dim('SOURCE-KEY TARGET-KEY [--type="..." --confirm]')}  ${s.dim('[Pro]')}`,
    '',
    `  Link two tickets in their tracker (Jira/GitHub/Linear). ${s.dim('[Pro]')}`,
    `  Called with just SOURCE and TARGET, lists the tracker's current valid`,
    `  link types without changing anything. Add ${s.brand('--type')} and ${s.brand('--confirm')} together to execute.`,
    '',
    `  ${s.bold('Direction matters')}: SOURCE "types" TARGET — e.g. \`link A B --type=Duplicate\` means`,
    `  A duplicates B, not the other way around. On Jira, success prints`,
    `  "Stored link:" as Jira saved it, so you can confirm the direction.`,
    '',
    `  ${s.bold('GitHub is different')}: it has no generic link relationship. Linking on a`,
    `  GitHub-tracked ticket CLOSES SOURCE as a duplicate of TARGET — a state`,
    `  change, not just a relationship add like Jira/Linear.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--type')}=${s.dim('NAME')}    Link type ${s.dim('(from the list, case-insensitive; GitHub only supports "duplicate")')}`,
    `    ${s.brand('--confirm')}     Required alongside --type to actually execute`,
    `    ${s.brand('--profile')}=${s.dim('NAME')} Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens link PROD-123 PROD-456`,
    `    ${s.dim('$')} ticketlens link PROD-123 PROD-456 --type="Duplicate" --confirm`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printUnlinkHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('unlink')} ${s.dim('SOURCE-KEY TARGET-KEY [--type="..." --confirm]')}  ${s.dim('[Pro]')}`,
    '',
    `  Remove one link between two tickets (Jira/GitHub/Linear). ${s.dim('[Pro]')}`,
    `  Called with just SOURCE and TARGET, lists the links between them without`,
    `  changing anything. Add ${s.brand('--type')} and ${s.brand('--confirm')} together to remove one.`,
    '',
    `  ${s.bold('Direction matters')}: as with \`link\`, \`unlink A B --type=Blocks\` removes`,
    `  "A blocks B" only. For "B blocks A", swap the keys. Other links stay.`,
    '',
    `  ${s.bold('GitHub')}: the only link is a duplicate mark. Removing it also reopens`,
    `  SOURCE if it was closed as a duplicate of TARGET.`,
    '',
    `  ${s.bold('Linear')} and ${s.bold('Jira Server/DC')} removal is not live-verified yet.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--type')}=${s.dim('NAME')}    Type of the link to remove ${s.dim('(from the list, case-insensitive)')}`,
    `    ${s.brand('--confirm')}     Required alongside --type to actually remove`,
    `    ${s.brand('--profile')}=${s.dim('NAME')} Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens unlink PROD-123 PROD-456`,
    `    ${s.dim('$')} ticketlens unlink PROD-123 PROD-456 --type="Blocks" --confirm`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printUpdateHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('update')} ${s.dim('TICKET-KEY [--title=...] [--description=...] [--add-labels=a,b] [--remove-labels=c] [--priority=...] [--epic-name=...]')}  ${s.dim('[Pro]')}`,
    '',
    `  Update a narrow, named field set on a ticket (Jira/GitHub/Linear). ${s.dim('[Pro]')}`,
    `  At least one field is required. Labels are add/remove, never a wholesale`,
    `  replace — an unnamed label is left alone, not dropped.`,
    '',
    `  ${s.bold('GitHub has no priority field')}: passing ${s.brand('--priority')} against a GitHub-tracked`,
    `  ticket is refused up front rather than silently ignored.`,
    '',
    `  ${s.bold('--epic-name is Jira-only')}: sets or fixes the Epic Name of an epic. Without one,`,
    `  Jira shows the epic's children as "unlabelled-KEY". Needs a company-managed or`,
    `  Server/DC project; a team-managed project has no such field and reports it.`,
    '',
    `  A write can partially succeed (e.g. title updates but a label doesn't`,
    `  resolve) — the result always reports exactly what landed.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--title')}=${s.dim('TEXT')}         New title/summary`,
    `    ${s.brand('--description')}=${s.dim('TEXT')}   New description`,
    `    ${s.brand('--add-labels')}=${s.dim('a,b')}      Labels to add ${s.dim('(comma-separated)')}`,
    `    ${s.brand('--remove-labels')}=${s.dim('c')}     Labels to remove ${s.dim('(comma-separated)')}`,
    `    ${s.brand('--priority')}=${s.dim('NAME')}       New priority ${s.dim('(not supported on GitHub)')}`,
    `    ${s.brand('--epic-name')}=${s.dim('TEXT')}     New Epic Name ${s.dim('(Jira only, at most 255 characters)')}`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}        Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}          Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens update PROD-123 --title="Fix login on mobile"`,
    `    ${s.dim('$')} ticketlens update PROD-123 --add-labels=urgent,backend --remove-labels=stale`,
    `    ${s.dim('$')} ticketlens update PROD-123 --priority="High"`,
    `    ${s.dim('$')} ticketlens update PROD-7 --epic-name="Checkout rework"`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printCreateHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('create')} ${s.dim('--project=... [--type=...] --summary=... [--description=...] [--epic-name=...]')}  ${s.dim('[Pro]')}`,
    '',
    `  Create a new ticket in a tracker (Jira/GitHub/Linear) with a fixed minimal`,
    `  field set — no arbitrary custom fields. ${s.dim('[Pro]')} Unlike every other ticket-write`,
    `  command, there is no existing ticket to operate on — the target tracker is`,
    `  picked by ${s.brand('--profile')} (or your default profile), not a ticket key.`,
    '',
    `  ${s.bold('--project is tracker-specific')}: the Jira project key or Linear team key.`,
    `  Required for Jira/Linear. GitHub ignores it — its target repo is already`,
    `  fixed by the profile.`,
    '',
    `  ${s.bold('--type is Jira-only')}: the issue type, e.g. "Task" or "Bug". Required for`,
    `  Jira. GitHub/Linear have no equivalent concept and ignore it if given.`,
    '',
    `  ${s.bold('--epic-name is Jira-only')}: the Epic Name of a new epic. On a company-managed or`,
    `  Server/DC project, an epic created with type "Epic" defaults to the summary`,
    `  (cut to 255 characters), so its children are never labelled "unlabelled-KEY".`,
    `  Pass it explicitly for a localized type name. Team-managed projects have no`,
    `  such field and ignore it.`,
    '',
    `  This is the highest-blast-radius command in the ticket-write family — a bad`,
    `  ${s.brand('--project')}/${s.brand('--type')} fabricates a real, hard-to-walk-back item in a live tracker.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--project')}=${s.dim('KEY')}     Project key (Jira) or team key (Linear) ${s.dim('(required, except GitHub)')}`,
    `    ${s.brand('--type')}=${s.dim('NAME')}       Issue type ${s.dim('(Jira only, required there)')}`,
    `    ${s.brand('--summary')}=${s.dim('TEXT')}    Ticket title/summary ${s.dim('(required)')}`,
    `    ${s.brand('--description')}=${s.dim('TEXT')}  Ticket description`,
    `    ${s.brand('--epic-name')}=${s.dim('TEXT')}  Epic Name for a new epic ${s.dim('(Jira only; defaults to the summary for type "Epic")')}`,
    `    ${s.brand('--attach')}=${s.dim('PATHS')}    Comma-separated local file paths to attach, uploaded after creation`,
    `                    ${s.dim('(optional, up to 50 files)')}. Not supported on GitHub — no attachment upload API exists there.`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Connection profile to use ${s.dim('(optional)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}       Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens create --project=PROD --type="Task" --summary="Fix login on mobile"`,
    `    ${s.dim('$')} ticketlens create --project=ENG --summary="New Linear issue" --profile=linear-team`,
    `    ${s.dim('$')} ticketlens create --project=PROD --type="Bug" --summary="Broken layout" --attach=./screenshot.png`,
    `    ${s.dim('$')} ticketlens create --project=PROD --type="Epic" --summary="Checkout rework" --epic-name="Checkout"`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printSwitchHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('switch')}`,
    '',
    `  Interactively select which profile is active by default.`,
    `  The chosen profile is used when no ${s.cyan('--profile')} flag is given.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens switch`,
    `    ${s.dim('$')} ticketlens profiles   ${s.dim('# confirm new active profile')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printConfigHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('config')} ${s.dim('[--profile=NAME]')}`,
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('config set aiProvider')} ${s.dim('<anthropic|openai|groq>')}`,
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('config set recallStrictness')} ${s.dim('<loose|balanced|strict>')}`,
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('config set errorReporting')} ${s.dim('<on|off>')}`,
    '',
    `  Edit settings for an existing profile using an interactive wizard.`,
    `  Without ${s.cyan('--profile')}, edits the currently active profile.`,
    '',
    `  Use ${s.cyan('config set aiProvider')} to set a persistent default AI provider`,
    `  for ${s.cyan('--summarize')} and ${s.cyan('--handoff')}. Overridden per-command with ${s.cyan('--provider=')}.`,
    '',
    `  ${s.bold('SUBCOMMANDS')}`,
    '',
    `    ${s.brand('set aiProvider')} ${s.dim('<PROVIDER>')}   Persist default AI provider`,
    `                            ${s.dim('anthropic')} = Claude Haiku ${s.dim('(paid)')}`,
    `                            ${s.dim('openai')}    = GPT-4o mini ${s.dim('(paid)')}`,
    `                            ${s.dim('groq')}      = Llama 3.1 ${s.dim('(free tier)')}`,
    '',
    `    ${s.brand('set recallStrictness')} ${s.dim('<LEVEL>')}   Tune Recall-capture strictness`,
    `                            ${s.dim('loose')}    = capture only strong, clear signals`,
    `                            ${s.dim('balanced')} = today's default behavior`,
    `                            ${s.dim('strict')}   = capture more liberally, when in doubt`,
    '',
    `    ${s.brand('set errorReporting')} ${s.dim('<on|off>')}   Opt in or out of anonymous error reports`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--profile')}=${s.dim('NAME')}   Profile to configure`,
    `    ${s.brand('-h')}, ${s.brand('--help')}      Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens config`,
    `    ${s.dim('$')} ticketlens config --profile=work`,
    `    ${s.dim('$')} ticketlens config set aiProvider groq`,
    `    ${s.dim('$')} ticketlens config set aiProvider anthropic`,
    `    ${s.dim('$')} ticketlens config set recallStrictness strict`,
    `    ${s.dim('$')} ticketlens config set errorReporting off`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printTriageHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('triage')} ${s.dim('[options]')}`,
    '',
    `  Scan your assigned Jira tickets and surface what needs attention.`,
    `  Opens an interactive navigator in TTY mode.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    // visible widths: "--profile=NAME"=14, "--stale=N"=9, "--status=X,Y"=12,
    // "--assignee=NAME"=15, "--sprint=NAME"=13, "--static"=8, "--plain"=7, "-h, --help"=10  →  target=19
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Use a specific Jira profile`,
    `    ${s.brand('--stale')}=${s.dim('N')}          Aging threshold in days ${s.dim('(default: 5)')}`,
    `    ${s.brand('--sort')}=${s.dim('ORDER')}       Sort order ${s.dim('(priority|urgency, default: urgency)')}`,
    `    ${s.brand('--status')}=${s.dim('X,Y')}       Override statuses to scan`,
    `    ${s.brand('--assignee')}=${s.dim('NAME')}    Triage another dev's tickets  ${s.dim('[Team]')}`,
    `    ${s.brand('--sprint')}=${s.dim('NAME')}      Filter by sprint name  ${s.dim('[Team]')}`,
    `    ${s.brand('--project')}=${s.dim('PROJ')}     Filter by Jira project key  ${s.dim('[Team]')}`,
    `    ${s.brand('--label')}=${s.dim('X,Y')}        Filter by label(s)  ${s.dim('[Team]')}`,
    `    ${s.brand('--priority')}=${s.dim('LEVEL')}   Filter by priority  ${s.dim('(e.g. High, Blocker) [Team]')}`,
    `    ${s.brand('--export')}=${s.dim('FORMAT')}    Export results to file  ${s.dim('(csv|json) [Team]')}`,
    `    ${s.brand('--push')}             Push snapshot (with labels) to Console queue  ${s.dim('[Team]')}`,
    `    ${s.brand('--share')}            Generate a 24h share URL  ${s.dim('(recipients need no login) [Team]')}`,
    `    ${s.brand('--all')}              Triage all configured profiles at once  ${s.dim('[Pro]')}`,
    `    ${s.brand('--save')}=${s.dim('FILE')}        Save ANSI-stripped output to file  ${s.dim('[Pro]')}`,
    `    ${s.brand('--digest')}           POST scored results to digest endpoint  ${s.dim('[Pro]')}`,
    `    ${s.brand('--static')}           Static table output ${s.dim('(skip interactive mode)')}`,
    `    ${s.brand('--plain')}            Plain markdown output`,
    `    ${s.brand('--styled')}           Force ANSI-styled output ${s.dim('(even when piped)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}         Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens triage`,
    `    ${s.dim('$')} ticketlens triage --profile=acme`,
    `    ${s.dim('$')} ticketlens triage --sort=priority`,
    `    ${s.dim('$')} ticketlens triage --stale=3 --status="Code Review,QA Testing"`,
    `    ${s.dim('$')} ticketlens triage --assignee="Jane Dev" --sprint="Sprint 12"`,
    `    ${s.dim('$')} ticketlens triage --project=MYPROJ --priority=High`,
    `    ${s.dim('$')} ticketlens triage --label=Bug,P1`,
    `    ${s.dim('$')} ticketlens triage --static`,
    '',
    `  ${s.bold('INTERACTIVE MODE')}`,
    '',
    `    ${s.dim('↑/↓')}    Navigate tickets`,
    `    ${s.dim('Enter')}  Open ticket in browser`,
    `    ${s.dim('p')}      Switch profile`,
    `    ${s.dim('q/Esc')}  Exit`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printReviewHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('review')} ${s.dim('[--branch=BRANCH] [--profile=NAME]')}`,
    '',
    `  Assemble a code-review context brief from your current branch.`,
    `  Extracts linked ticket keys from the branch name and commit messages,`,
    `  fetches each ticket, and outputs a markdown brief for AI-assisted review.`,
    '',
    `  Requirements coverage analysis against the diff is available on ${s.dim('[Pro]')}.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--branch')}=${s.dim('BRANCH')}   Compare against this branch ${s.dim('(default: auto-detect main/master/develop)')}`,
    `    ${s.brand('--base')}=${s.dim('BRANCH')}     Alias for ${s.dim('--branch')}`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}  Use a specific tracker profile for ticket fetching`,
    `    ${s.brand('-h')}, ${s.brand('--help')}       Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens review`,
    `    ${s.dim('$')} ticketlens review --branch=main`,
    `    ${s.dim('$')} ticketlens review --branch=main --profile=myteam`,
    `    ${s.dim('$')} ticketlens review --branch=main | pbcopy ${s.dim('# copy brief to clipboard')}`,
    '',
    `  ${s.bold('OUTPUT SECTIONS')}`,
    '',
    `    Branch, Changed files, Ticket context`,
    `    Requirements coverage ${s.dim('[Pro]')}, Review focus ${s.dim('[Pro]')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printComplianceHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('compliance')} ${s.dim('<TICKET-KEY> [--profile=NAME] [--consensus [-y]]')}  ${s.dim('[Pro/Free 3/mo]')}`,
    '',
    `  Check your current branch's diff against the ticket's requirements.`,
    `  Extracts candidate requirements from the ticket description and diffs`,
    `  them against what the local git diff actually covers, reporting a`,
    `  coverage percentage and a list of uncovered items.`,
    '',
    `  Used internally by the pre-push hook installed via ${s.brand('ticketlens install-hooks')}`,
    `  (reads the threshold from ${s.dim('.ticketlens-hooks.json')}, default 80%).`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--profile')}=${s.dim('NAME')}  Use a specific Jira profile`,
    `    ${s.brand('--consensus')}      Replace the local matcher with a multi-agent AI review ${s.dim('[Pro]')}`,
    `    ${s.dim('               ')}    — requires ${s.cyan('ticketlens login')} and a "consensus" role configured`,
    `    ${s.dim('               ')}    at Console > Admin > AI Roles (2+ providers from your team's`,
    `    ${s.dim('               ')}    shared pool, Console > Admin > AI Provider Pool). Runs server-side`,
    `    ${s.dim('               ')}    — the diff and requirements are sent to TicketLens's backend,`,
    `    ${s.dim('               ')}    scanned for secrets first, then to each provider. Reconciles`,
    `    ${s.dim('               ')}    disagreements with a refinement round, then a majority vote.`,
    `    ${s.dim('               ')}    Prompts for confirmation before spending your team's API credits.`,
    `    ${s.brand('-y')}, ${s.brand('--yes')}       Skip the --consensus cost confirmation prompt`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens compliance PROJ-123`,
    `    ${s.dim('$')} ticketlens compliance PROJ-123 --profile=myteam`,
    `    ${s.dim('$')} ticketlens compliance PROJ-123 --consensus`,
    `    ${s.dim('$')} ticketlens compliance PROJ-123 --consensus -y`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printLedgerHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('ledger')} ${s.dim('[--format=json|csv]')}  ${s.dim('[Pro]')}`,
    '',
    `  Export your local compliance ledger — a signed, tamper-evident record of`,
    `  every compliance check run (Pro). Verifiable offline via an`,
    `  HMAC-SHA256 signature over {records, exportedAt}, keyed at ledger-key.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--format')}=${s.dim('json')}   Full record export with signature ${s.dim('(default)')}`,
    `    ${s.brand('--format')}=${s.dim('csv')}    Flat CSV, no signature`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens ledger`,
    `    ${s.dim('$')} ticketlens ledger --format=csv`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printPrHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('pr')} ${s.dim('<TICKET-KEY> [--profile=NAME] [--open]')}`,
    '',
    `  Assemble a pull-request description from a ticket's context —`,
    `  summary, acceptance criteria, and linked issues (each with its relation), formatted as a`,
    `  ready-to-paste PR body.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--profile')}=${s.dim('NAME')}  Use a specific Jira profile`,
    `    ${s.brand('--open')}         Open a real GitHub PR compare page prefilled with this`,
    `                     description, instead of just printing it. TicketLens Pro`,
    `                     required. GitHub only — refuses cleanly on a non-GitHub`,
    `                     remote, detached HEAD, an unpushed branch, or when already`,
    `                     on the base branch.`,
    `    ${s.brand('-h')}, ${s.brand('--help')}   Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens pr PROJ-123`,
    `    ${s.dim('$')} ticketlens pr PROJ-123 --profile=myteam`,
    `    ${s.dim('$')} ticketlens pr PROJ-123 --open`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printInstallHooksHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('install-hooks')} ${s.dim('[--uninstall]')}`,
    '',
    `  Installs a git pre-push hook that blocks a push when this branch's`,
    `  compliance coverage (see ${s.brand('ticketlens compliance')}) is below 80%.`,
    `  Appends to an existing pre-push hook rather than overwriting it;`,
    `  calling it again is a no-op if already installed.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--uninstall')}   Remove the hook, restoring any pre-existing pre-push content`,
    `    ${s.brand('-h')}, ${s.brand('--help')}     Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens install-hooks`,
    `    ${s.dim('$')} ticketlens install-hooks --uninstall`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printUpdateSkillHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('update-skill')} ${s.dim('[--dry-run] [--path=DIR] [--quiet]')}`,
    '',
    `  Copy the latest /jtb SKILL.md into every detected AI assistant command directory.`,
    `  Runs automatically on ${s.dim('npm i -g ticketlens@beta')} for existing installs.`,
    '',
    `  ${s.bold('SUPPORTED ASSISTANTS')}`,
    '',
    `    Claude Code         ${s.dim('~/.claude/commands/jtb.md')}`,
    `    Claude Code (work)  ${s.dim('~/.claude-work/commands/jtb.md')}`,
    `    Gemini CLI          ${s.dim('~/.gemini/commands/jtb.md')}`,
    `    Copilot CLI         ${s.dim('~/.copilot-cli/commands/jtb.md')}`,
    '',
    `  Only targets where ${s.dim('jtb.md')} already exists are updated. Use ${s.dim('--path')} to install`,
    `  into a new location (the directory must exist).`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--dry-run')}          Show what would change without writing any files`,
    `    ${s.brand('--path')}=${s.dim('DIR')}       Write to a specific commands directory instead`,
    `    ${s.brand('--quiet')}            Suppress all output except errors`,
    `    ${s.brand('-h')}, ${s.brand('--help')}      Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens update-skill`,
    `    ${s.dim('$')} ticketlens update-skill --dry-run`,
    `    ${s.dim('$')} ticketlens update-skill --path=~/.config/my-ai/commands`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printCollisionsHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('collisions')} ${s.dim('[--json] [--plain]')}`,
    '',
    `  Show branches where your changed files overlap with a teammate's.`,
    `  Reads the most recent snapshot pushed by you and each teammate (within 7 days).`,
    `  Requires a ${s.bold('Team')} license and at least one teammate in your group.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--json')}     Output raw JSON array of collision objects`,
    `    ${s.brand('--plain')}    Plain text output ${s.dim('(no ANSI colour)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}  Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens collisions`,
    `    ${s.dim('$')} ticketlens collisions --json`,
    `    ${s.dim('$')} ticketlens collisions --plain`,
    '',
    `  ${s.bold('NOTES')}`,
    '',
    `    Branch data is captured automatically when you run ${s.brand('ticketlens triage --push')}.`,
    `    Snapshots older than 7 days are ignored.`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printDoctorHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('doctor')} ${s.dim('[--fix] [--format=plain|json] [--profile=NAME] [--mcp]')}`,
    '',
    `  Diagnose common TicketLens problems: profile configuration, license`,
    `  freshness, tracker connectivity, attachment cache health, MCP`,
    `  registration, and the Recall sync queue. Pass --mcp to also check the`,
    `  MCP server handshake. Free tier, fully unrestricted.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--fix')}              Attempt safe, non-destructive repairs for failing checks`,
    `                       ${s.dim('(rows show pre-fix status; see the Fixed: summary for what was repaired)')}`,
    `    ${s.brand('--format')}=${s.dim('plain')}    Human-readable output  ${s.dim('(default)')}`,
    `    ${s.brand('--format')}=${s.dim('json')}     JSON output for scripting/piping`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}    Scope profile/connectivity/cache checks to one profile`,
    `    ${s.brand('--mcp')}              Also run the MCP server handshake check (spawns a subprocess)`,
    `    ${s.brand('-h')}, ${s.brand('--help')}         Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens doctor`,
    `    ${s.dim('$')} ticketlens doctor --fix`,
    `    ${s.dim('$')} ticketlens doctor --profile=work`,
    `    ${s.dim('$')} ticketlens doctor --format=json`,
    `    ${s.dim('$')} ticketlens doctor --mcp`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printStatsHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('stats')} ${s.dim('[--days=N] [--format=plain|json] [--profile=NAME]')}`,
    '',
    `  Show response-time and triage-cadence metrics from your local triage history.`,
    `  Reads daily snapshots saved automatically by every ${s.brand('ticketlens triage')} run.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    // visible widths: "--days=N"=8, "--format=plain"=14, "--format=json"=13,
    // "--profile=NAME"=14, "-h, --help"=10  →  target col = 19
    `    ${s.brand('--days')}=${s.dim('N')}           Lookback window in days  ${s.dim('(default: 7, Free max: 7, Pro max: 30)')}`,
    `    ${s.brand('--format')}=${s.dim('plain')}     Human-readable table  ${s.dim('(default)')}`,
    `    ${s.brand('--format')}=${s.dim('json')}      JSON output for scripting/piping`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}     Use a specific tracker profile`,
    `    ${s.brand('-h')}, ${s.brand('--help')}         Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens stats`,
    `    ${s.dim('$')} ticketlens stats --days=14             ${s.dim('# Pro only')}`,
    `    ${s.dim('$')} ticketlens stats --format=json | jq .`,
    `    ${s.dim('$')} ticketlens stats --profile=myteam`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printIssueTypesHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('issue-types')} ${s.dim('[--profile=NAME] [--project=KEY] [--refresh] [--format=plain|json]')}`,
    '',
    `  Pre-fetch and cache a profile's real creatable projects and their valid`,
    `  Jira issue types, ahead of a ${s.brand('ticketlens create')} attempt — a ready lookup`,
    `  instead of only learning them from a failed create's error message.`,
    `  Jira only — Linear has no per-project issue-type concept and GitHub has`,
    `  neither, so both report a clear "not available" instead of an empty result.`,
    `  Shares its cache with ${s.brand('ticketlens create')}'s own failure-message enrichment`,
    `  (${s.dim('~/.ticketlens/cache/PROFILE/ticket-metadata.json')}).`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--profile')}=${s.dim('NAME')}   Use a specific tracker profile`,
    `    ${s.brand('--project')}=${s.dim('KEY')}     Only this project — skips the full scan, 3-day cache TTL`,
    `                        ${s.dim('(no --project: every project this connection sees, 7-day TTL)')}`,
    `    ${s.brand('--refresh')}         Force a live fetch even if a fresh cache entry exists`,
    `    ${s.brand('--format')}=${s.dim('plain')}    Human-readable table ${s.dim('(default)')}`,
    `    ${s.brand('--format')}=${s.dim('json')}     JSON output for scripting/piping`,
    `    ${s.brand('-h')}, ${s.brand('--help')}      Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens issue-types`,
    `    ${s.dim('$')} ticketlens issue-types --profile=myteam --refresh`,
    `    ${s.dim('$')} ticketlens issue-types --project=PROJ`,
    `    ${s.dim('$')} ticketlens issue-types --format=json | jq .`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printStandupHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('standup')} ${s.dim('[--since=N] [--format=standup|pr] [--profile=NAME] [--plain]')}`,
    '',
    `  Generate a standup summary or PR body from your recent git commits.`,
    `  Reads git log for the last 24 hours, groups commits by ticket key,`,
    `  and optionally enriches output with ticket summaries via a Jira profile.`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--since')}=${s.dim('N')}          Look back N hours  ${s.dim('(default: 24)')}`,
    `                       Also accepts git date strings: ${s.dim('--since=yesterday')}, ${s.dim('--since=2024-01-15')}`,
    `    ${s.brand('--format')}=${s.dim('standup')}   Bullet list grouped by ticket  ${s.dim('(default)')}`,
    `    ${s.brand('--format')}=${s.dim('pr')}        PR body: "What changed" + commit list`,
    `    ${s.brand('--profile')}=${s.dim('NAME')}  Use a specific tracker profile to fetch ticket summaries`,
    `    ${s.brand('--plain')}           Plain markdown output ${s.dim('(no ANSI colour)')}`,
    `    ${s.brand('-h')}, ${s.brand('--help')}      Show this help`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens standup`,
    `    ${s.dim('$')} ticketlens standup --since=48`,
    `    ${s.dim('$')} ticketlens standup --format=pr`,
    `    ${s.dim('$')} ticketlens standup --profile=myteam`,
    `    ${s.dim('$')} ticketlens standup --plain | pbcopy  ${s.dim('# copy standup to clipboard')}`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}

export function printCloudKeysHelp({ stream = process.stdout } = {}) {
  const s = createStyler({ isTTY: stream.isTTY });
  const lines = [
    '',
    `  ${s.bold(s.brand('ticketlens'))} ${s.bold('cloud-keys')} ${s.dim('<subcommand> [options]')}`,
    '',
    `  Manage per-account AI provider keys stored encrypted on the TicketLens backend.`,
    `  Requires ${s.bold('ticketlens login')}. Keys are scoped to your account and never shared.`,
    '',
    `  ${s.bold('SUBCOMMANDS')}`,
    '',
    `    ${s.brand('list')}                          List configured providers`,
    `    ${s.brand('add')} ${s.dim('<provider> <key>')}         Add or replace an API key`,
    `    ${s.brand('remove')} ${s.dim('<provider>')} ${s.dim('[--yes]')}   Remove a provider's key — prompts for confirmation`,
    `    ${s.brand('test')} ${s.dim('<provider>')}              Send a test request through the provider`,
    `    ${s.brand('priority')} ${s.dim('<provider> <N>')}      Set priority (lower = tried first)`,
    `    ${s.brand('timeout')} ${s.dim('<provider> <seconds>')} Set per-request timeout`,
    '',
    `  ${s.bold('OPTIONS')}`,
    '',
    `    ${s.brand('--timeout')}=${s.dim('N')}   Timeout in seconds when adding a key  ${s.dim('(default: 5)')}`,
    `    ${s.brand('--yes')}, ${s.brand('-y')}   Skip the confirmation prompt when removing a key`,
    `    ${s.brand('-h')}, ${s.brand('--help')}  Show this help`,
    '',
    `  ${s.bold('PROVIDERS')}`,
    '',
    `    groq        Llama 3.x — free tier at ${s.dim('console.groq.com')}`,
    `    anthropic   Claude — ${s.dim('console.anthropic.com')}`,
    `    openai      GPT-4o — ${s.dim('platform.openai.com')}`,
    '',
    `  ${s.bold('EXAMPLES')}`,
    '',
    `    ${s.dim('$')} ticketlens cloud-keys list`,
    `    ${s.dim('$')} ticketlens cloud-keys add groq gsk_xxxxxxxxxxxxxxxxxxxx`,
    `    ${s.dim('$')} ticketlens cloud-keys add groq gsk_xxx --timeout=10`,
    `    ${s.dim('$')} ticketlens cloud-keys test groq`,
    `    ${s.dim('$')} ticketlens cloud-keys remove groq`,
    `    ${s.dim('$')} ticketlens cloud-keys priority groq 1`,
    `    ${s.dim('$')} ticketlens cloud-keys timeout anthropic 15`,
    '',
  ];
  stream.write(lines.join('\n') + '\n');
}
