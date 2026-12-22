/**
 * `ticketlens why <file[:lines]>`: the tickets behind a file or line range.
 * CLI and MCP both enter here, so the Pro gate and the caps apply to both.
 */

import { spawnSync } from 'node:child_process';
import { printWhyHelp } from './help.mjs';
import { isLicensed as defaultIsLicensed, showUpgradePrompt } from './license.mjs';
import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { loadProfiles, resolveConnection } from './profile-resolver.mjs';
import { detectTrackerType, resolveAdapter } from './resolve-adapter.mjs';
import { detectRemoteUrl } from './git-exec.mjs';
import { readBriefCache, BRIEF_TTL_MS } from './brief-cache.mjs';
import { parseAge } from './cache-manager.mjs';
import { loadRecallNotes } from './recall-loader.mjs';
import { errorText, singleLine } from './ticket-brief-fields.mjs';
import { parseTarget, blameTarget, readMessages, mergeSubjects, unmergedBranchFinder, guard } from './why-git.mjs';
import { extractKeys, githubRepoMatches } from './why-keys.mjs';
import { assembleWhy } from './why-assembler.mjs';

const MAX_COMMITS = 10;
const MAX_TICKETS = 3;
const DEFAULT_BUDGET = 4000;
const MIN_BUDGET = 500;
const MAX_KEYS_NAMED = 10;
const VALUE_FLAG_RE = /^--(profile|budget|lines)=(.*)$/;

function parseArgs(args) {
  const flags = {};
  const files = [];
  let noCache = false;
  let optionsDone = false;
  for (const arg of args) {
    const value = !optionsDone && arg.match(VALUE_FLAG_RE);
    if (value) flags[value[1]] = value[2];
    else if (!optionsDone && arg === '--') optionsDone = true;
    else if (!optionsDone && arg === '--no-cache') noCache = true;
    else if (!optionsDone && arg.startsWith('-')) throw new Error(`Unknown flag: ${singleLine(arg, 60)}`);
    else files.push(arg);
  }
  if (files.length !== 1) throw new Error('Usage: ticketlens why <file[:lines]> [--profile=NAME] [--budget=N] [--no-cache]');
  const budget = flags.budget === undefined ? DEFAULT_BUDGET : Number(flags.budget);
  if (!Number.isInteger(budget) || budget < MIN_BUDGET) throw new Error(`--budget must be a whole number, ${MIN_BUDGET} or more.`);
  return { spec: files[0], lines: flags.lines, profileName: flags.profile, budget, noCache };
}

// Commit text decides how many keys there are, so a notice names only the first few.
const named = (keys) => (keys.length > MAX_KEYS_NAMED
  ? `${keys.slice(0, MAX_KEYS_NAMED).join(', ')} and ${keys.length - MAX_KEYS_NAMED} more`
  : keys.join(', '));

/** Which prefixes count as tickets here, and whether `#N` does. */
function keyRules({ profileName, configDir, root, env, execFn }, notices) {
  const profiles = loadProfiles(configDir)?.profiles ?? {};
  if (profileName && !profiles[profileName]) throw new Error(`Profile "${singleLine(profileName, 60)}" not found.`);

  const own = profiles[profileName]?.ticketPrefixes;
  const known = new Set(own?.length > 0 ? own : Object.values(profiles).flatMap(p => p.ticketPrefixes ?? []));

  const conn = resolveConnection(null, { env, configDir, profileName, cwd: root, onWarning: w => notices.add(singleLine(w)) });
  if (detectTrackerType(conn.baseUrl) !== 'github') return { known, github: null };
  try {
    if (githubRepoMatches(conn.baseUrl, detectRemoteUrl(guard(execFn), root))) {
      return { known, github: { prefix: conn.ticketPrefixes?.[0] ?? 'GH', conn } };
    }
    notices.add('`#N` references ignored: origin does not match the GitHub profile repository.');
  } catch (err) {
    notices.add(`\`#N\` references ignored: ${errorText(err)}`);
  }
  return { known, github: null };
}

/** The commit's own message first, then the branch that carried it. */
function commitKeys(sha, message, { root, rules, execFn, branchOf }) {
  const fromMessage = extractKeys(message, rules);
  if (fromMessage.keys.length > 0) return fromMessage;

  const carriers = function* () {
    yield* mergeSubjects(sha, root, { execFn });
    yield branchOf(sha);
  };
  for (const text of carriers()) {
    if (!text) continue;
    const found = extractKeys(text, { ...rules, branch: true });
    if (found.keys.length > 0) return { keys: found.keys, unknown: [...fromMessage.unknown, ...found.unknown] };
  }
  return fromMessage;
}

/** Attaches keys to each commit and totals the blamed lines behind each key. */
function linkTickets(shown, root, rules, execFn) {
  const messages = readMessages(shown.map(c => c.sha), root, { execFn });
  const lookup = { root, rules, execFn, branchOf: unmergedBranchFinder(root, { execFn }) };
  const unknown = new Set();
  const tickets = new Map();
  const commits = shown.map(commit => {
    const found = commitKeys(commit.sha, messages.get(commit.sha) ?? commit.summary ?? '', lookup);
    found.unknown.forEach(k => unknown.add(k));
    for (const ref of found.keys) {
      const entry = tickets.get(ref.key) ?? { ...ref, lines: 0 };
      entry.lines += commit.lines;
      tickets.set(ref.key, entry);
    }
    return { ...commit, keys: found.keys };
  });
  return { commits, ranked: [...tickets.values()].sort((a, b) => b.lines - a.lines), unknown: [...unknown] };
}

async function fetchTicket({ key, github }, ctx) {
  const { configDir, env, fetcher, profileName, root, rules, noCache, licensed, notices } = ctx;
  const conn = github
    ? rules.github.conn
    : resolveConnection(key, { env, configDir, profileName, cwd: root, onWarning: w => notices.add(singleLine(w)) });
  // GitHub would read the digits of any key as its own issue number.
  if (!github && detectTrackerType(conn.baseUrl) === 'github' && !conn.ticketPrefixes?.includes(key.split('-')[0])) {
    return { error: 'not a GitHub issue reference.' };
  }

  if (!noCache) {
    const cacheTtl = loadProfiles(configDir)?.profiles?.[conn.profileName]?.cacheTtl;
    const ttlMs = (cacheTtl && licensed('pro', configDir)) ? (parseAge(cacheTtl) ?? BRIEF_TTL_MS) : BRIEF_TTL_MS;
    // Read only: a cached `fetch` brief is richer than what is fetched here.
    const cached = readBriefCache(key, conn.profileName, 0, configDir, ttlMs);
    if (cached) return { ticket: cached.ticket };
  }
  if (!conn.baseUrl || !(conn.pat || (conn.email && conn.apiToken))) {
    return { error: 'no tracker credentials. Run `ticketlens init`.' };
  }
  try {
    return { ticket: await resolveAdapter(conn, { fetcher }).fetchTicket(key, { depth: 0 }) };
  } catch (err) {
    return { error: errorText(err) };
  }
}

async function ticketDetails(refs, ctx, opts) {
  // Reads only, so they run together: one slow tracker is waited for once, not per ticket.
  const fetched = await Promise.all(refs.map(async ref => ({ key: ref.key, ...await fetchTicket(ref, ctx) })));
  const details = [];
  // Notes stay sequential: each may refresh the same local vault.
  let recallOpts = opts;
  for (const { key, ticket, error } of fetched) {
    const recall = await loadRecallNotes(
      { key, summary: ticket?.summary, description: ticket?.description },
      ctx.configDir, ctx.licensed, recallOpts,
    );
    // One team refresh per run: offline, each attempt waits out its timeout.
    recallOpts = { ...opts, pullNotes: async () => {} };
    details.push({ key, ticket, error, recall });
  }
  return details;
}

async function buildBrief(args, ctx, opts) {
  const { configDir, cwd, env, execFn } = ctx;
  const { spec, lines, profileName, budget, noCache } = parseArgs(args);
  const target = parseTarget(spec, { cwd, lines });
  const blame = blameTarget(target, { execFn });
  const notices = new Set();
  if (blame.shallow) notices.add('Shallow clone: lines may be attributed to the wrong commit. Run `git fetch --unshallow`.');

  const rules = keyRules({ profileName, configDir, root: blame.root, env, execFn }, notices);
  const { commits, ranked, unknown } = linkTickets(blame.commits.slice(0, MAX_COMMITS), blame.root, rules, execFn);
  if (unknown.length > 0) notices.add(`Unknown prefix, not fetched: ${named(unknown)}.`);
  const skipped = ranked.slice(MAX_TICKETS);
  if (skipped.length > 0) {
    notices.add(`${skipped.length} more ticket${skipped.length === 1 ? '' : 's'} not fetched: ${named(skipped.map(t => t.key))}.`);
  }

  const tickets = await ticketDetails(ranked.slice(0, MAX_TICKETS), { ...ctx, profileName, root: blame.root, rules, noCache, notices }, opts);
  return assembleWhy({
    path: blame.path,
    start: target.start,
    end: target.end,
    commits,
    hiddenCommits: blame.commits.length - commits.length,
    uncommitted: blame.uncommitted,
    tickets,
    notices: [...notices],
  }, { budget });
}

/**
 * @returns {Promise<{ ok: boolean }>} ok:false when no brief could be produced
 */
export async function runWhy(args = [], opts = {}) {
  const {
    print = (s) => process.stdout.write(s),
    warn = (s) => process.stderr.write(s),
    configDir = DEFAULT_CONFIG_DIR,
    cwd = process.cwd(),
    env = process.env,
    fetcher = globalThis.fetch,
    execFn = spawnSync,
    isLicensed: licensed = defaultIsLicensed,
  } = opts;

  // After `--` every argument is a path, even one spelled like a flag.
  const end = args.indexOf('--');
  const options = end === -1 ? args : args.slice(0, end);
  if (options.includes('--help') || options.includes('-h')) {
    printWhyHelp({ stream: { write: print, isTTY: process.stdout.isTTY } });
    return { ok: true };
  }
  if (!licensed('pro', configDir)) {
    showUpgradePrompt('pro', 'ticketlens why', { stream: { write: warn, isTTY: process.stderr.isTTY } });
    return { ok: true };
  }

  try {
    print(await buildBrief(args, { configDir, cwd, env, fetcher, execFn, licensed }, opts));
    return { ok: true };
  } catch (err) {
    warn(`Error: ${errorText(err)}\n`);
    return { ok: false };
  }
}
