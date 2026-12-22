#!/usr/bin/env node

/**
 * CLI entry point: fetches a Jira ticket and outputs a TicketBrief to stdout.
 * Usage: node fetch-ticket.mjs TICKET-KEY [--depth=N] [--profile=NAME]
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractCodeReferences } from './lib/code-ref-parser.mjs';
import { assembleBrief } from './lib/brief-assembler.mjs';
import { styleBrief } from './lib/styled-assembler.mjs';
import { resolveConnection, loadProfiles, loadCredentials, saveProfile } from './lib/profile-resolver.mjs';
import { buildJiraEnv, DEFAULT_CONFIG_DIR } from './lib/config.mjs';
import { resolveAdapter } from './lib/resolve-adapter.mjs';
import { createSession } from './lib/banner.mjs';
import { classifyError } from './lib/error-classifier.mjs';
import { promptProfileSelect, promptProfileMismatch, promptSwitchProfile, promptMultipleMatches } from './lib/profile-picker.mjs';
import { promptSelect } from './lib/select-prompt.mjs';
import { printFetchHelp } from './lib/help.mjs';
import { readTextAttachments } from './lib/handoff-assembler.mjs';
import { handleUnknownFlags } from './lib/arg-validator.mjs';
import { TICKET_KEY_PATTERN, normalizeTicketKey } from './lib/cli.mjs';
import { downloadAttachments } from './lib/attachment-downloader.mjs';
import { attachmentCapFor, attachmentLimitNotice } from './lib/attachment-caps.mjs';
import { readBriefCache, writeBriefCache, readSummaryCache, writeSummaryCache, briefCacheAge, BRIEF_TTL_MS } from './lib/brief-cache.mjs';
import { recordTokensSaved } from './lib/activity-counter.mjs';
import { readCliToken } from './lib/cli-auth.mjs';
import { resolveTemplate } from './lib/template-resolver.mjs';
import { parseAge } from './lib/cache-manager.mjs';
import { createStyler } from './lib/ansi.mjs';
import { errorText } from './lib/ticket-brief-fields.mjs';
import { apiBase } from './lib/api-utils.mjs';
import { isLicensed, showUpgradePrompt, readLicense } from './lib/license.mjs';
import { SUMMARIZE_TIP } from './lib/upsell-tips.mjs';
import { detectVcs } from './lib/vcs-detector.mjs';
import { runComplianceCheck } from './lib/compliance-checker.mjs';
import { runConsensusCheck } from './lib/consensus-checker.mjs';
import { fetchRemoteLinks, buildAuthHeader } from './lib/jira-client.mjs';
import { fetchConfluencePage } from './lib/confluence-client.mjs';

/**
 * Get the local diff using spawn with explicit arg arrays (never shell interpolation).
 * @param {string} [cwd]
 * @returns {string|null}
 */
function getDiff(cwd = process.cwd()) {
  const vcsResult = detectVcs(cwd);
  const vcs = typeof vcsResult === 'string' ? vcsResult : vcsResult.type;
  if (vcs === 'none') return null;

  const commands = {
    git: ['git', ['diff', 'HEAD']],
    svn: ['svn', ['diff']],
    hg:  ['hg',  ['diff']],
  };
  const entry = commands[vcs];
  if (!entry) return null;
  const [cmd, args] = entry;

  const which = spawnSync('which', [cmd], { encoding: 'utf8' });
  if (which.status !== 0 || !which.stdout.trim()) return null;

  const result = spawnSync(which.stdout.trim(), args, { cwd, encoding: 'utf8', timeout: 10_000 });
  return result.status === 0 ? (result.stdout || null) : null;
}

/**
 * Append --check section (diff + instructions) to a brief string.
 * @param {string} brief
 * @param {object} opts  — may contain detectVcs and getDiff overrides
 * @returns {string}
 */
function applyCheck(brief, opts) {
  const vcsDetector = opts.detectVcs ?? ((cwd) => { const r = detectVcs(cwd); return typeof r === 'string' ? r : r.type; });
  const diffRunner  = opts.getDiff   ?? getDiff;
  const vcs = vcsDetector(process.cwd());

  if (vcs === 'none') {
    brief += '\n\n⚠  No VCS detected in this directory.\n   Claude Code will evaluate coverage using this session\'s context.\n';
    brief += '\n--- CHECK INSTRUCTIONS ---\n';
    brief += 'No diff available. Use session context, claude-mem, context7, or fs.stat() fallback to evaluate coverage.\n';
    return brief;
  }

  const diff = diffRunner(process.cwd());
  if (diff) brief += '\n\n--- DIFF ---\n' + diff;
  brief += '\n--- CHECK INSTRUCTIONS ---\n';
  brief += 'Identify acceptance criteria from the ticket above. Evaluate whether the diff covers each one.\n';
  brief += 'Report: ✔ FOUND (with file:line reference) or ✗ NOT FOUND. Show coverage percentage.\n';
  return brief;
}

function hasCloudConsent(configDir, profileName) {
  try {
    const data = JSON.parse(readFileSync(`${configDir}/profiles.json`, 'utf8'));
    return data.profiles?.[profileName]?.cloudSummarizeConsent === true;
  } catch { return false; }
}

function saveCloudConsent(configDir, profileName) {
  try {
    const config = loadProfiles(configDir);
    if (!config?.profiles[profileName]) return;
    saveProfile(profileName, { ...config.profiles[profileName], cloudSummarizeConsent: true }, null, configDir);
  } catch { /* non-fatal */ }
}

function resolveAiProvider(args, credentials) {
  const flagArg = args.find(a => a.startsWith('--provider='));
  if (flagArg) return flagArg.split('=')[1];
  return credentials?.aiProvider ?? undefined;
}

/**
 * Append text-readable attachment content to a brief for AI consumption only.
 * The returned string is only sent to the AI — the displayed brief is unchanged.
 */
function augmentBriefForAi(brief, localAttachments) {
  const textFiles = readTextAttachments(localAttachments);
  if (textFiles.length === 0) return brief;
  const sections = textFiles.map(({ filename, content }) => `=== Attachment: ${filename} ===\n${content}`);
  return brief + `\n\n--- Attached Documents (${textFiles.length} text-readable) ---\n\n${sections.join('\n\n')}`;
}

const PROVIDER_LABELS = { groq: 'Groq', anthropic: 'Anthropic', openai: 'OpenAI' };

async function fetchPrimaryCloudProvider(cliToken, apiUrl) {
  try {
    const res = await fetch(`${apiUrl}/v1/ai-providers`, {
      headers: { 'Authorization': `Bearer ${cliToken}`, 'Accept': 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const { providers = [] } = await res.json();
    const primary = providers.filter(p => p.enabled).sort((a, b) => a.priority - b.priority)[0];
    return primary?.provider ?? null;
  } catch {
    return null;
  }
}

/**
 * Apply --summarize to a brief string.
 * Returns the modified brief, or null if the caller should exit (license gate / consent refused).
 */
async function applySummarize(brief, args, opts, configDir, conn, licensedFn, upgradeFn, ticket) {
  if (!licensedFn('pro', configDir)) {
    upgradeFn('pro', '--summarize');
    process.exitCode = 1;
    return null;
  }

  const mode = args.includes('--cloud') ? 'cloud' : 'byok';
  const profileName = conn.profileName ?? 'default';
  const ticketKey = ticket?.key ?? null;
  const noCache = args.includes('--no-cache');

  // Return cached summary if available (skips consent check and AI call).
  // Bypassed when opts.summarizer is injected (test mode) or --no-cache is set.
  if (!noCache && !opts.summarizer && ticketKey) {
    const cachedSummary = readSummaryCache(ticketKey, profileName, configDir);
    if (cachedSummary) {
      const divider = '─'.repeat(60);
      return brief + `\n\n${divider}\n─── AI Summary ${'─'.repeat(45)}\n${cachedSummary}\n${divider}\n`;
    }
  }

  // Cloud consent check (skipped when summarizer is injected, e.g. tests)
  if (mode === 'cloud' && !opts.summarizer && !hasCloudConsent(configDir, profileName)) {
    const cliTokenForConsent = opts.cliToken ?? readCliToken(configDir);
    const apiUrl = apiBase();

    let consentGiven = !process.stdin.isTTY;
    if (!consentGiven && process.stdout.isTTY) {
      const providerKey = cliTokenForConsent
        ? await fetchPrimaryCloudProvider(cliTokenForConsent, apiUrl)
        : null;
      const providerLabel = PROVIDER_LABELS[providerKey] ?? 'your configured AI service';

      const s = createStyler({ isTTY: true });
      const sep = s.dim('  ' + '─'.repeat(55));
      const promptText =
        `\n${sep}\n` +
        `  ${s.bold('Cloud Summary')}  — consent required once per profile\n` +
        `${sep}\n` +
        `  ${s.dim('Destination')}   ${s.cyan(apiUrl)}\n` +
        `  ${s.dim('Processed by')}  ${s.yellow(providerLabel)}\n` +
        `  ${s.dim('Retention')}     No data stored after this request\n` +
        `${sep}\n\n` +
        `  Allow cloud summarization for "${profileName}" profile? [Y/n] `;

      const rl = (await import('node:readline')).createInterface({ input: process.stdin, output: process.stdout });
      consentGiven = await new Promise(resolve => rl.question(
        promptText,
        ans => { rl.close(); const a = ans.trim().toLowerCase(); resolve(a === '' || a === 'y'); }
      ));
    }
    if (!consentGiven) { process.exitCode = 1; return null; }
    saveCloudConsent(configDir, profileName);
  }

  try {
    const summarizerFn = opts.summarizer ?? (async (sumOpts) => {
      const { summarize } = await import('./lib/summarizer.mjs');
      return summarize(sumOpts);
    });
    const credentials = opts.credentials ?? loadCredentials(configDir);
    const cliToken  = opts.cliToken ?? readCliToken(configDir);
    const provider = opts.provider ?? resolveAiProvider(args, credentials);
    const aiInput = augmentBriefForAi(brief, ticket?.localAttachments);
    const summary = await summarizerFn({ brief: aiInput, mode, credentials, cliToken, provider, ticketKey });
    if (ticketKey && !opts.summarizer) writeSummaryCache(ticketKey, profileName, summary, configDir);
    const divider = '─'.repeat(60);
    return brief + `\n\n${divider}\n─── AI Summary ${'─'.repeat(45)}\n${summary}\n${divider}\n`;
  } catch (err) {
    const onErrorFn = opts.onError ?? ((msg) => process.stderr.write(msg + '\n'));
    onErrorFn(`Could not generate summary: ${errorText(err)}`);
    return brief;
  }
}

/**
 * Apply --handoff: generate a structured handoff brief from the ticket's comment thread.
 * Returns the handoff brief string, or null if the caller should exit (license gate / error).
 */
async function applyHandoff(ticket, args, opts, configDir, licensedFn, upgradeFn) {
  if (!licensedFn('pro', configDir)) {
    upgradeFn('pro', '--handoff');
    process.exitCode = 1;
    return null;
  }

  const mode = args.includes('--cloud') ? 'cloud' : 'byok';

  try {
    const { buildHandoffInput, HANDOFF_PROMPT } = await import('./lib/handoff-assembler.mjs');
    const summarizerFn = opts.summarizer ?? (async (sumOpts) => {
      const { summarize } = await import('./lib/summarizer.mjs');
      return summarize(sumOpts);
    });
    const credentials = opts.credentials ?? loadCredentials(configDir);
    const cliToken  = opts.cliToken ?? readCliToken(configDir);
    const provider = opts.provider ?? resolveAiProvider(args, credentials);
    const input = buildHandoffInput(ticket);
    const body = await summarizerFn({ brief: input, mode, credentials, cliToken, prompt: HANDOFF_PROMPT, maxTokens: 512, provider, ticketKey: ticket?.key ?? null });
    return `## Handoff Brief — ${ticket.key}\n\n${body}\n`;
  } catch (err) {
    const onErrorFn = opts.onError ?? ((msg) => process.stderr.write(msg + '\n'));
    onErrorFn(`Could not generate handoff brief: ${errorText(err)}`);
    process.exitCode = 1;
    return null;
  }
}

// A brief injects at most this many notes in full — beyond it, a note is
// still "relevant" but the brief just points at `ticketlens recall <key>`
// instead of dumping every match inline. Keeps the brief from growing
// unbounded as notes accumulate over time; `recall` itself has no such cap.
const MAX_INJECTED_RECALL_NOTES = 3;

// Brief-fetch is a passive path that must feel instant — never the full
// request timeout `tl recall` (a command the user explicitly waits on) can
// afford. A slow/unreachable team pull here degrades to "use what's already
// local," it must never make every ticket fetch feel slow.
const BRIEF_FETCH_RECALL_PULL_TIMEOUT_MS = 2_000;

/**
 * Loads Recall notes matching this ticket, if the user is licensed. This is
 * the ONLY place recallNotes ever gets populated — a lapsed-Pro user never
 * sees their own saved notes injected into a brief, regardless of what's on
 * disk, because this function returns null before touching the vault at all.
 *
 * When logged in, best-effort refreshes the local mirror from the team
 * backend first (short-timeout, TTL-gated inside pullNotes itself — a stale
 * or unreachable pull silently falls back to whatever is already on disk;
 * it must never delay or fail the brief).
 *
 * @returns {Promise<{ notes: object[], moreCount: number }|null>}
 */
async function loadRecallNotes(ticket, configDir, licensedFn, opts) {
  if (!licensedFn('pro', configDir)) return null;
  const vault = opts.recallVault ?? (await import('./lib/recall-vault.mjs'));
  const matcher = opts.recallMatcher ?? (await import('./lib/recall-matcher.mjs'));

  const readCliTokenFn = opts.readCliToken ?? readCliToken;
  const pullNotesFn = opts.pullNotes ?? (await import('./lib/recall-sync.mjs')).pullNotes;
  const cliToken = readCliTokenFn(configDir);
  if (cliToken) {
    try {
      await pullNotesFn({ cliToken, configDir, timeoutMs: BRIEF_FETCH_RECALL_PULL_TIMEOUT_MS });
    } catch {
      // Best-effort — a failed/rejected pull must never block the brief.
    }
  }

  const notes = vault.listNotes({ ticketKey: ticket.key }, { configDir });
  const matches = matcher.matchNotes(ticket, notes);
  if (matches.length === 0) return null;
  return {
    notes: matches.slice(0, MAX_INJECTED_RECALL_NOTES).map(m => m.note),
    moreCount: Math.max(0, matches.length - MAX_INJECTED_RECALL_NOTES),
  };
}

/**
 * Computes ephemeral cross-ticket gaps for this ticket, if the user is
 * licensed. Nothing here is persisted — every call recomputes from data
 * already attached to the ticket object (linkedTicketDetails, localAttachments).
 * A throw inside computeGaps must never abort brief assembly — this is
 * enrichment, not core ticket data.
 *
 * @returns {Promise<object[]|null>}
 */
async function loadGapDiff(ticket, configDir, licensedFn, opts) {
  if (!licensedFn('pro', configDir)) return null;
  try {
    const gapDiff = opts.gapDiff ?? (await import('./lib/gap-diff.mjs'));
    const gaps = gapDiff.computeGaps(ticket);
    return gaps.length > 0 ? gaps : null;
  } catch {
    return null;
  }
}

/**
 * Counts a brief that actually had Recall notes injected, and — every 25th
 * such brief, on an interactive terminal — asks the founder's pulse question.
 */
async function countRecallInjection(recallNotes, configDir, opts) {
  if (!recallNotes || recallNotes.length === 0) return;
  const activityCounter = opts.activityCounter ?? (await import('./lib/activity-counter.mjs'));
  const resolvedConfigDir = configDir ?? DEFAULT_CONFIG_DIR;
  const count = activityCounter.incrementBriefWithRecall(resolvedConfigDir);
  if (activityCounter.shouldPromptPulse(count) && process.stdin.isTTY && process.stderr.isTTY) {
    const promptHelpers = opts.promptHelpers ?? (await import('./lib/prompt-helpers.mjs'));
    const response = await promptHelpers.promptRecallPulse('Is Recall pulling its weight?', { stream: process.stderr });
    activityCounter.recordPulseResponse(resolvedConfigDir, response);
  }
}

// setInterval won't fire while spawnSync blocks the event loop, so we draw
// synchronously on update() and only use setInterval during async fetch phases.
// Both callers pass run()'s errStream, so the spinner shares the same isTTY and
// write target as everything else the command emits: the real process.stderr for
// a CLI user, the captured printErr under MCP (where the draws must not leak).
function makeSpinner(s, { isTTY, write }) {
  if (!isTTY) return { update: () => {}, startAnim: () => {}, done: () => {} };
  const frames = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];
  let fi = 0, msg = '', lastW = 0, timerId = null, finished = false;

  const draw = () => {
    const raw = `  ${s.brand(frames[fi % frames.length])} ${s.dim(msg)}`;
    const vis = raw.replace(/\x1b\[[0-9;]*m/g, '');
    write(`\r${raw}${' '.repeat(Math.max(0, lastW - vis.length))}`);
    lastW = vis.length;
  };

  return {
    update(m) { if (!finished) { fi++; msg = m; draw(); } },
    startAnim() {
      if (finished || timerId) return;
      timerId = setInterval(() => { if (!finished) { fi++; draw(); } }, 80);
    },
    done() {
      if (finished) return;
      finished = true;
      if (timerId) { clearInterval(timerId); timerId = null; }
      write('\r\x1b[2K');
    },
  };
}

function styleReviewMd(md, s) {
  if (!s.enabled) return md;
  const lines = md.split('\n');
  const out = [];
  let section = '';

  for (const line of lines) {
    if (line === '## PR Review Context') {
      out.push('');
      out.push(`  ${s.brand(s.bold('◆  PR Review Context'))}`);
      out.push(`  ${s.dim('─'.repeat(50))}`);
      section = 'header';
      continue;
    }

    if (line.startsWith('### ')) {
      const title = line.slice(4);
      const fm = title.match(/^Changed files \((\d+)\)$/);
      if (fm) {
        out.push('');
        out.push(`  ${s.bold('Changed files')} ${s.dim('(')}${s.yellow(fm[1])}${s.dim(')')}`);
        section = 'changed-files';
        continue;
      }
      const icons = { Branch: '⎇  ', 'Ticket context': '◉  ', 'Requirements coverage': '✦  ', 'Review focus': '▲  ' };
      const icon = icons[title] ?? '';
      out.push('');
      out.push(`  ${s.bold(icon + title)}`);
      section = title.toLowerCase().replace(/\s+/g, '-');
      continue;
    }

    if (line.startsWith('#### ')) {
      const inner = line.slice(5);
      const covM = inner.match(/^([A-Z][A-Z0-9]+-\d+) \((\d+)%\)$/);
      if (covM) {
        const pct = parseInt(covM[2], 10);
        const pctFmt = pct >= 75 ? s.green(`${pct}%`) : pct >= 50 ? s.yellow(`${pct}%`) : s.red(`${pct}%`);
        out.push(`  ${s.cyan(s.bold(covM[1]))}  ${s.dim('coverage:')} ${pctFmt}`);
        continue;
      }
      const tkM = inner.match(/^([A-Z][A-Z0-9]+-\d+)[: —–-]+(.*)$/);
      if (tkM) {
        out.push('');
        out.push(`  ${s.cyan(s.bold(tkM[1]))}  ${s.dim(tkM[2].trim())}`);
        continue;
      }
      out.push(line);
      continue;
    }

    if (line.match(/^`[^`]+` → `[^`]+`$/)) {
      const [h, b] = line.split(' → ');
      out.push(`  ${s.cyan(h.replace(/`/g, ''))}  ${s.dim('→')}  ${s.dim(b.replace(/`/g, ''))}`);
      continue;
    }
    if (line.match(/^→ `[^`]+`$/)) {
      out.push(`  ${s.dim('(detached HEAD)')}  ${s.dim('→')}  ${s.dim(line.slice(4).replace(/`/g, ''))}`);
      continue;
    }

    if (line.startsWith('- ✔ ')) {
      const text = line.slice(4);
      const di = text.lastIndexOf(' — ');
      if (di > 0) out.push(`  ${s.green('✔')} ${text.slice(0, di)}${s.dim(' — ' + text.slice(di + 3))}`);
      else out.push(`  ${s.green('✔')} ${text}`);
      continue;
    }
    if (line.startsWith('- ✖ ')) { out.push(`  ${s.red('✖')} ${line.slice(4)}`); continue; }
    if (line.startsWith('- ~ '))  { out.push(`  ${s.yellow('~')} ${s.dim(line.slice(4))}`); continue; }

    if (line.startsWith('- ')) {
      out.push(section === 'changed-files'
        ? `  ${s.dim('·')} ${s.dim(line.slice(2))}`
        : `  ${s.dim('·')} ${line.slice(2)}`);
      continue;
    }

    if (line.startsWith('_') && line.endsWith('_') && line.length > 2) {
      const inner = line.slice(1, -1);
      if (inner.includes('No linked tickets found')) {
        out.push(`  ${s.yellow('○')}  ${s.dim(inner)}`);
      } else if (inner.includes('Requirements coverage analysis requires')) {
        out.push(`  ${s.yellow('⚡')} ${s.dim(inner)}`);
      } else if (inner.includes('Generated by TicketLens')) {
        out.push(s.dim(inner));
      } else {
        out.push(`  ${s.dim(inner)}`);
      }
      continue;
    }

    if (line === '---') { out.push(`  ${s.dim('─'.repeat(50))}`); continue; }

    out.push(line);
  }

  return out.join('\n');
}

const RETRY_OPTIONS = [
  { label: 'Retry',          sublabel: 'Try again — e.g. VPN just connected', value: 'retry'  },
  { label: 'Switch profile', sublabel: 'Use a different Jira profile',         value: 'switch' },
  { label: 'Cancel',         sublabel: '',                                      value: 'cancel' },
];

export async function run(args, envOrOpts = process.env, fetcher = globalThis.fetch, configDir = undefined) {
  // Support opts-object injection: run(args, { env, fetcher, configDir, detectVcs, getDiff, print, printErr })
  let env, opts;
  if (envOrOpts && typeof envOrOpts === 'object' && !Array.isArray(envOrOpts) && ('env' in envOrOpts || 'fetcher' in envOrOpts || 'print' in envOrOpts || 'printErr' in envOrOpts || 'detectVcs' in envOrOpts || 'getDiff' in envOrOpts)) {
    opts = envOrOpts;
    env = opts.env ?? process.env;
    fetcher = opts.fetcher ?? globalThis.fetch;
    configDir = opts.configDir ?? undefined;
  } else {
    opts = {};
    env = envOrOpts;
  }

  const printFn = opts.print ?? ((chunk) => process.stdout.write(chunk));
  // Mirrors printFn above — the bare ticket-fetch, compliance, pr, review, standup, and
  // ledger paths all use this now (each has an MCP tool). `install-hooks` is CLI-only
  // and never gets one.
  const printErrFn = opts.printErr ?? ((chunk) => process.stderr.write(chunk));
  // Reused on every recursive self-call in the bare-fetch path (profile-prompt retries)
  // so an injected print/printErr survives the retry instead of silently reverting to
  // the real stdout/stderr.
  const selfOpts = { env, fetcher, configDir, print: printFn, printErr: printErrFn };
  // Passed to every stream-shaped helper (createSession, the profile-prompt pickers,
  // handleUnknownFlags) in the bare-fetch path below. isTTY MUST reflect the real
  // process.stderr.isTTY, not a hardcoded false: these helpers use it to decide
  // whether to render an animated/interactive UI at all, for real CLI users too, not
  // just MCP calls. Their own separate `!process.stdin.setRawMode` gate — always true
  // under the MCP server, since its stdin is the JSON-RPC channel, never a TTY — is
  // what actually keeps the interactive branch from firing under MCP; isTTY here only
  // controls real-terminal UX and must stay accurate for that to keep working. Injectable
  // via opts.isTTY so a test can assert deterministic behavior without mutating the real,
  // process-global process.stderr.isTTY (unsafe to flip mid-suite — see fetch-ticket.test.mjs).
  const isTTY = opts.isTTY ?? process.stderr.isTTY;
  const errStream = { write: printErrFn, isTTY };

  if (args.includes('--help') || args.includes('-h')) {
    // stdout's own isTTY, not the `isTTY` above (that one is documented as
    // reflecting process.stderr.isTTY for the stderr-bound helpers below).
    printFetchHelp({ stream: { write: printFn, isTTY: process.stdout.isTTY } });
    return;
  }

  // Early dispatch for non-ticket subcommands
  if (args[0] === 'install-hooks') {
    if (args.includes('--uninstall')) {
      const { uninstallHook } = await import('./lib/hook-installer.mjs');
      try {
        const result = await uninstallHook({ cwd: process.cwd() });
        if (result.skipped) {
          process.stderr.write(`  Hook uninstall skipped: ${result.reason}\n`);
        } else {
          process.stdout.write(`  Hook removed: ${result.path}\n`);
        }
      } catch (err) {
        process.stderr.write(`  Error removing hook: ${err.message}\n`);
        process.exitCode = 1;
      }
      return;
    }

    const { installHook } = await import('./lib/hook-installer.mjs');
    try {
      const result = await installHook({ cwd: process.cwd() });
      if (result.skipped) {
        process.stderr.write(`  Hook install skipped: ${result.reason}\n`);
      } else {
        process.stdout.write(`  Hook installed: ${result.path} (threshold: 80%)\n`);
      }
    } catch (err) {
      process.stderr.write(`  Error installing hook: ${err.message}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'pr') {
    const { assemblePr } = await import('./lib/pr-assembler.mjs');
    let ticketKeyArg = args[1];
    if (!ticketKeyArg) {
      printErrFn('Error: "pr" requires a ticket key. Usage: ticketlens pr PROJ-123\n');
      process.exitCode = 1;
      return;
    }
    const normalizedPr = normalizeTicketKey(ticketKeyArg);
    if (!TICKET_KEY_PATTERN.test(normalizedPr)) {
      printErrFn(`Error: "${ticketKeyArg}" is not a valid ticket key. Expected format: PROJ-123\n`);
      process.exitCode = 1;
      return;
    }
    ticketKeyArg = normalizeTicketKey(ticketKeyArg, { stream: errStream });
    const resolvedConfigDir = configDir ?? (await import('./lib/config.mjs')).DEFAULT_CONFIG_DIR;

    // Resolve connection (same pattern as compliance dispatch)
    const profileArgPr = args.find(a => a.startsWith('--profile='));
    const profileNamePr = profileArgPr ? profileArgPr.split('=')[1] : undefined;
    const connPr = resolveConnection(ticketKeyArg, {
      env,
      configDir: resolvedConfigDir,
      profileName: profileNamePr,
      cwd: process.cwd(),
      onWarning: (w) => printErrFn(w + '\n'),
      onProfileNotFound: () => {},
    });

    const hasAuthPr = connPr.pat || (connPr.email && connPr.apiToken);
    if (!connPr.baseUrl || !hasAuthPr) {
      // A withheld secret was already explained by onWarning.
      if (!connPr.notice) printErrFn('Error: No Jira credentials found. Run \'ticketlens init\' or set JIRA_BASE_URL + JIRA_API_TOKEN.\n');
      process.exitCode = 1;
      return;
    }

    const adapterPr = resolveAdapter(connPr, { fetcher });
    const complianceRunnerPr = opts.runComplianceCheck ?? runComplianceCheck;

    // Backlog #27: --open builds a real GitHub PR compare URL from the same
    // markdown below and opens it — Pro-gated like every other write-back tool,
    // unlike the plain preview above which stays Free.
    const openFlagPr = args.includes('--open');
    if (openFlagPr) {
      const { isLicensed: isLicPr, showUpgradePrompt: showUpgradePr } = await import('./lib/license.mjs');
      if (!isLicPr('pro', resolvedConfigDir)) {
        showUpgradePr('pro', 'pr --open', { stream: errStream });
        process.exitCode = 1;
        return;
      }
    }

    try {
      const md = await assemblePr(ticketKeyArg, {
        configDir: resolvedConfigDir,
        fetchTicketFn: (key, fOpts = {}) => adapterPr.fetchTicket(key, fOpts),
        // assemblePr's own runComplianceCheckFn default has no stream override
        // (compliance-checker.mjs's `stream = process.stderr`), so the Pro-gate
        // upgrade prompt would leak to real stderr unless threaded here — same
        // treatment as the compliance dispatch block above (`stream: errStream`).
        runComplianceCheckFn: (o) => complianceRunnerPr({ ...o, stream: errStream }),
        // --open needs raw markdown for the compare-URL body, regardless of the
        // real terminal's TTY-ness — the plain preview path below is unaffected.
        ...(openFlagPr ? { outStream: { write: () => {}, isTTY: false } } : {}),
      });

      if (openFlagPr) {
        const { openPr: openPrFn } = await import('./lib/pr-opener.mjs');
        const openPrRunner = opts.openPr ?? openPrFn;
        const result = await openPrRunner(ticketKeyArg, md, { cwd: process.cwd() });
        if (!result.ok) {
          printErrFn(`Error: ${result.message}\n`);
          process.exitCode = 1;
          return;
        }
        printFn(`Opening: ${result.url}\n`);
        return;
      }

      printFn(md + '\n');
    } catch (err) {
      printErrFn(`Error: ${errorText(err)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'ledger') {
    const { exportLedger } = await import('./lib/ledger.mjs');
    const { isLicensed: isLic, showUpgradePrompt: showUpgrade } = await import('./lib/license.mjs');
    const resolvedConfigDir = configDir ?? (await import('./lib/config.mjs')).DEFAULT_CONFIG_DIR;
    if (!isLic('pro', resolvedConfigDir)) {
      showUpgrade('pro', 'ledger', { stream: errStream });
      process.exitCode = 1;
      return;
    }
    const formatArg = args.slice(1).find(a => a.startsWith('--format='));
    const format = formatArg ? formatArg.split('=')[1] : 'json';
    const result = exportLedger(format, { configDir: resolvedConfigDir });
    if (format === 'csv') {
      printFn(result + '\n');
    } else {
      printFn(JSON.stringify(result, null, 2) + '\n');
      printErrFn('  Verify signature: HMAC-SHA256 over {records, exportedAt} with key at ledger-key\n');
    }
    return;
  }

  if (args[0] === 'compliance') {
    let ticketKeyArg = args[1];
    if (!ticketKeyArg) {
      printErrFn('Error: "compliance" requires a ticket key. Usage: ticketlens compliance PROJ-123\n');
      process.exitCode = 1;
      return;
    }
    const normalizedCompliance = normalizeTicketKey(ticketKeyArg);
    if (!TICKET_KEY_PATTERN.test(normalizedCompliance)) {
      printErrFn(`Error: "${ticketKeyArg}" is not a valid ticket key. Expected format: PROJ-123\n`);
      process.exitCode = 1;
      return;
    }
    ticketKeyArg = normalizeTicketKey(ticketKeyArg, { stream: errStream });

    const resolvedConfigDir = configDir ?? (await import('./lib/config.mjs')).DEFAULT_CONFIG_DIR;

    // Read threshold from .ticketlens-hooks.json (written by install-hooks); default 80%
    let threshold = 80;
    const cwdForHooks = opts.cwdForHooks ?? process.cwd();
    try {
      const hooksJson = JSON.parse(readFileSync(join(cwdForHooks, '.ticketlens-hooks.json'), 'utf8'));
      const t = Number(hooksJson.complianceThreshold);
      if (Number.isFinite(t)) threshold = Math.max(0, Math.min(100, t));
    } catch { /* absent or unreadable — use default */ }

    // Resolve Jira connection (non-interactive: hooks are non-TTY)
    const profileArgC = args.find(a => a.startsWith('--profile='));
    const profileNameC = profileArgC ? profileArgC.split('=')[1] : undefined;
    const connC = resolveConnection(ticketKeyArg, {
      env,
      configDir: resolvedConfigDir,
      profileName: profileNameC,
      cwd: process.cwd(),
      onWarning: (w) => printErrFn(w + '\n'),
      onProfileNotFound: () => {},
    });

    const hasAuthC = connC.pat || (connC.email && connC.apiToken);
    if (!connC.baseUrl || !hasAuthC) {
      // A withheld secret was already explained by onWarning.
      if (!connC.notice) printErrFn('Error: No Jira credentials found. Run \'ticketlens init\' or set JIRA_BASE_URL + JIRA_API_TOKEN.\n');
      process.exitCode = 1;
      return;
    }

    const adapterC = resolveAdapter(connC, { fetcher });

    let ticketC;
    try {
      ticketC = await adapterC.fetchTicket(ticketKeyArg, { depth: 0 });
    } catch (err) {
      printErrFn(`Error fetching ${ticketKeyArg}: ${errorText(err)}\n`);
      process.exitCode = 1;
      return;
    }

    const allTextC = [ticketC.description, ...ticketC.comments.map(c => c.body)].filter(Boolean).join('\n');
    const codeRefsC = extractCodeReferences(allTextC);
    const briefC = assembleBrief(ticketC, codeRefsC);

    const useConsensus = args.includes('--consensus');
    const forceYes = args.includes('--yes') || args.includes('-y');
    const complianceRunner = useConsensus
      ? (opts.runConsensusCheck ?? runConsensusCheck)
      : (opts.runComplianceCheck ?? runComplianceCheck);
    const complianceResult = await complianceRunner({
      brief: briefC,
      description: ticketC.description,
      ticketKey: ticketKeyArg,
      configDir: resolvedConfigDir,
      stream: errStream,
      ...(useConsensus ? { forceYes } : {}),
    });

    if (complianceResult === null) {
      // License gate, declined prompt or unusable reply — the runner already wrote the reason to stderr
      process.exitCode = 1;
      return;
    }

    // NaN and undefined compare false against any threshold, which would pass the gate.
    // Checked before printing so an unscored report never reaches stdout.
    if (!complianceResult.noCriteria && !Number.isFinite(complianceResult.coveragePercent)) {
      printErrFn('Error: compliance returned no usable coverage figure.\n');
      process.exitCode = 1;
      return;
    }

    printFn(complianceResult.report + '\n');

    // No acceptance criteria in ticket → pass (nothing to fail on)
    if (complianceResult.noCriteria) {
      return;
    }

    if (complianceResult.coveragePercent < threshold) {
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'review') {
    const { assemblePrReview, extractTicketKeys } = await import('./lib/pr-review-assembler.mjs');
    const { analyzeDiff } = await import('./lib/diff-analyzer.mjs');
    const { extractRequirements } = await import('./lib/requirement-extractor.mjs');

    const resolvedConfigDir = configDir ?? (await import('./lib/config.mjs')).DEFAULT_CONFIG_DIR;
    const execFn = opts.execFn ?? spawnSync;
    const cwd = process.cwd();

    const sErr = createStyler({ isTTY });

    // Validate flags before any git work
    const reviewFlags = args.slice(1);
    const VALID_REVIEW_FLAG = /^(--base=.+|--branch=.+|--profile=.+)$/;
    for (const flag of reviewFlags) {
      if (!flag.startsWith('-')) continue;
      if (VALID_REVIEW_FLAG.test(flag)) continue;
      // Detect --profile-NAME typo (dash instead of =)
      const profileDashM = flag.match(/^--profile-(.+)$/);
      if (profileDashM) {
        printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Did you mean ${sErr.cyan(`--profile=${profileDashM[1]}`)}?\n`);
        process.exitCode = 1;
        return;
      }
      const baseDashM = flag.match(/^--base-(.+)$/);
      if (baseDashM) {
        printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Did you mean ${sErr.cyan(`--base=${baseDashM[1]}`)}?\n`);
        process.exitCode = 1;
        return;
      }
      const branchDashM = flag.match(/^--branch-(.+)$/);
      if (branchDashM) {
        printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Did you mean ${sErr.cyan(`--branch=${branchDashM[1]}`)}?\n`);
        process.exitCode = 1;
        return;
      }
      printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Usage: ${sErr.cyan('ticketlens review [--base=BRANCH] [--branch=BRANCH] [--profile=NAME]')}\n`);
      process.exitCode = 1;
      return;
    }

    const spinner = makeSpinner(sErr, errStream);
    const stderrNotes = [];

    // Resolve base branch: --base=BRANCH or auto-detect main/master/develop
    const baseArg = reviewFlags.find(a => a.startsWith('--base=') || a.startsWith('--branch='));
    let baseBranch = baseArg ? baseArg.replace(/^--(base|branch)=/, '') : null;

    spinner.update('Scanning branch…');

    if (baseBranch) {
      // Explicit --base: verify the branch exists
      const verifyR = execFn('git', ['rev-parse', '--verify', baseBranch], { encoding: 'utf8', cwd, timeout: 5_000 });
      if (verifyR.status !== 0) {
        spinner.done();
        printErrFn(`${sErr.red('✖')} Branch "${baseBranch}" not found in this repository.\n`);
        process.exitCode = 1;
        return;
      }
    } else {
      for (const candidate of ['main', 'master', 'develop']) {
        const r = execFn('git', ['rev-parse', '--verify', candidate], { encoding: 'utf8', cwd, timeout: 5_000 });
        if (r.status === 0) { baseBranch = candidate; break; }
      }
      baseBranch = baseBranch ?? 'main';
    }

    const headResult = execFn('git', ['branch', '--show-current'], { encoding: 'utf8', cwd, timeout: 5_000 });
    const headBranch = headResult.status === 0 ? (headResult.stdout.trim() || null) : null;

    if (headBranch && headBranch === baseBranch) {
      stderrNotes.push(
        `  ${sErr.yellow('⚠')}  You are on ${sErr.cyan(headBranch)} — switch to a feature branch for meaningful output.`
      );
    }

    const logResult = execFn('git', ['log', '--oneline', `${baseBranch}..HEAD`], { encoding: 'utf8', cwd, timeout: 10_000 });
    const commitMessages = logResult.status === 0 ? (logResult.stdout ?? '') : '';

    const diffResult = execFn('git', ['diff', `${baseBranch}...HEAD`], { encoding: 'utf8', cwd, timeout: 30_000 });
    const diff = diffResult.status === 0 ? (diffResult.stdout || null) : null;

    const allText = [headBranch ?? '', commitMessages].join('\n');
    const ticketKeys = extractTicketKeys(allText);

    const profileArgR = reviewFlags.find(a => a.startsWith('--profile='));
    const profileNameR = profileArgR ? profileArgR.split('=')[1] : undefined;

    // Validate explicit --profile exists before attempting any fetch
    if (profileNameR) {
      const profiles = loadProfiles(resolvedConfigDir);
      if (!profiles?.profiles?.[profileNameR]) {
        spinner.done();
        printErrFn(`${sErr.red('✖')} Profile "${profileNameR}" not found.\n`);
        const names = Object.keys(profiles?.profiles ?? {});
        if (names.length > 0) printErrFn(`  ${sErr.dim('Available:')} ${names.join(', ')}\n`);
        else printErrFn(`  Run ${sErr.cyan('ticketlens init')} to configure a profile.\n`);
        process.exitCode = 1;
        return;
      }
    }

    // Fetch tickets (best-effort) — start animation here since fetch is async
    const tickets = [];

    if (ticketKeys.length > 0) {
      spinner.update(`Fetching ticket context (${ticketKeys.length} key${ticketKeys.length > 1 ? 's' : ''})…`);
      spinner.startAnim();
      const connR = resolveConnection(ticketKeys[0], {
        env,
        configDir: resolvedConfigDir,
        profileName: profileNameR,
        cwd,
        onWarning: () => {},
        onProfileNotFound: () => {},
      });
      const hasAuthR = connR.pat || (connR.email && connR.apiToken);
      if (connR.baseUrl && hasAuthR) {
        const adapterR = resolveAdapter(connR, { fetcher });
        for (const key of ticketKeys) {
          try {
            tickets.push(await adapterR.fetchTicket(key, { depth: 0 }));
          } catch (err) {
            stderrNotes.push(`  ${sErr.yellow('⚠')} ${key}: ${errorText(err)}`);
          }
        }
      } else {
        stderrNotes.push(
          connR.notice
            ? `  ${sErr.yellow('○')} ${connR.notice}`
            : `  ${sErr.yellow('○')} Found tickets [${ticketKeys.join(', ')}] but no profile configured. Run 'ticketlens init' to set up.`
        );
      }
    } else if (profileNameR) {
      stderrNotes.push(
        `  ${sErr.dim('Note:')} --profile=${profileNameR} specified but no ticket keys found in branch or commits.`
      );
    }

    spinner.done();
    for (const note of stderrNotes) printErrFn(note + '\n');
    if (stderrNotes.length > 0) printErrFn('\n');

    const isLic = opts.isLicensedFn ?? ((tier) => isLicensed(tier, resolvedConfigDir));
    const assembleFn = opts.assemblePrReviewFn ?? assemblePrReview;

    const md = await assembleFn({
      diff,
      tickets,
      baseBranch,
      headBranch,
      isLicensedFn: isLic,
      analyzeDiffFn: analyzeDiff,
      extractRequirementsFn: extractRequirements,
    });

    const sOut = createStyler({ isTTY: process.stdout.isTTY });
    printFn((sOut.enabled ? styleReviewMd(md, sOut) : md) + '\n');
    return;
  }

  if (args[0] === 'standup') {
    const { groupCommitsByTicket, assembleStandup, styleStandupMd, VALID_STANDUP_FLAG } =
      await import('./lib/standup-assembler.mjs');

    const resolvedConfigDir = configDir ?? (await import('./lib/config.mjs')).DEFAULT_CONFIG_DIR;
    const execFn = opts.execFn ?? spawnSync;
    const cwd = process.cwd();
    const sErr = createStyler({ isTTY });

    const standupFlags = args.slice(1);

    // Validate flags
    for (const flag of standupFlags) {
      if (!flag.startsWith('-')) continue;
      if (VALID_STANDUP_FLAG.test(flag)) continue;

      const sinceDashM = flag.match(/^--since-(.+)$/);
      if (sinceDashM) {
        printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Did you mean ${sErr.cyan(`--since=${sinceDashM[1]}`)}?\n`);
        process.exitCode = 1;
        return;
      }
      const formatDashM = flag.match(/^--format-(.+)$/);
      if (formatDashM) {
        printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Did you mean ${sErr.cyan(`--format=${formatDashM[1]}`)}?\n`);
        process.exitCode = 1;
        return;
      }
      const profileDashM = flag.match(/^--profile-(.+)$/);
      if (profileDashM) {
        printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Did you mean ${sErr.cyan(`--profile=${profileDashM[1]}`)}?\n`);
        process.exitCode = 1;
        return;
      }
      const formatValueM = flag.match(/^--format=(.+)$/);
      if (formatValueM) {
        printErrFn(`${sErr.red('✖')} Invalid --format value: "${formatValueM[1]}". Expected: standup or pr\n`);
        process.exitCode = 1;
        return;
      }
      printErrFn(`${sErr.red('✖')} Unknown flag: ${sErr.bold(flag)}\n  Usage: ${sErr.cyan('ticketlens standup [--since=N] [--format=standup|pr] [--profile=NAME]')}\n`);
      process.exitCode = 1;
      return;
    }

    // --format value
    const formatArgS = standupFlags.find(a => a.startsWith('--format='));
    const format = formatArgS ? formatArgS.split('=')[1] : 'standup';

    // --since: integer → "N hours ago", otherwise pass verbatim to git --since
    const sinceArgS = standupFlags.find(a => a.startsWith('--since='));
    const sinceVal = sinceArgS ? sinceArgS.split('=').slice(1).join('=') : '24';
    const sinceDateStr = /^\d+$/.test(sinceVal) ? `${sinceVal} hours ago` : sinceVal;

    // --profile
    const profileArgS = standupFlags.find(a => a.startsWith('--profile='));
    const profileNameS = profileArgS ? profileArgS.split('=')[1] : undefined;

    if (profileNameS) {
      const profiles = loadProfiles(resolvedConfigDir);
      if (!profiles?.profiles?.[profileNameS]) {
        printErrFn(`${sErr.red('✖')} Profile "${profileNameS}" not found.\n`);
        const names = Object.keys(profiles?.profiles ?? {});
        if (names.length > 0) printErrFn(`  ${sErr.dim('Available:')} ${names.join(', ')}\n`);
        else printErrFn(`  Run ${sErr.cyan('ticketlens init')} to configure a profile.\n`);
        process.exitCode = 1;
        return;
      }
    }

    const spinner = makeSpinner(sErr, errStream);
    const stderrNotes = [];

    spinner.update('Scanning git log…');

    const logResult = execFn('git', ['log', '--oneline', `--since=${sinceDateStr}`], {
      encoding: 'utf8', cwd, timeout: 10_000,
    });
    const logLines = logResult.status === 0
      ? (logResult.stdout ?? '').split('\n').filter(Boolean)
      : [];

    if (logResult.status !== 0) {
      stderrNotes.push(`  ${sErr.yellow('⚠')} git log failed — ensure you are in a git repository.`);
    }

    const groupCommitsFn = opts.groupCommitsByTicketFn ?? groupCommitsByTicket;
    const groups = groupCommitsFn(logLines);
    const ticketKeys = [...groups.keys()].filter(k => k !== '__no_key__');

    // Optionally fetch ticket summaries
    const tickets = [];
    if (ticketKeys.length > 0) {
      spinner.update(`Fetching ticket context (${ticketKeys.length} key${ticketKeys.length > 1 ? 's' : ''})…`);
      spinner.startAnim();
      const connS = resolveConnection(ticketKeys[0], {
        env,
        configDir: resolvedConfigDir,
        profileName: profileNameS,
        cwd,
        onWarning: () => {},
        onProfileNotFound: () => {},
      });
      const hasAuthS = connS.pat || (connS.email && connS.apiToken);
      if (connS.baseUrl && hasAuthS) {
        const adapterS = resolveAdapter(connS, { fetcher });
        for (const key of ticketKeys) {
          try {
            tickets.push(await adapterS.fetchTicket(key, { depth: 0 }));
          } catch (err) {
            stderrNotes.push(`  ${sErr.yellow('⚠')} ${key}: ${errorText(err)}`);
          }
        }
      } else if (connS.notice) {
        stderrNotes.push(`  ${sErr.yellow('○')} ${connS.notice}`);
      }
    }

    spinner.done();
    for (const note of stderrNotes) printErrFn(note + '\n');
    if (stderrNotes.length > 0) printErrFn('\n');

    const isPlain = standupFlags.includes('--plain');
    const assembleStandupFn = opts.assembleStandupFn ?? assembleStandup;
    const md = assembleStandupFn(groups, tickets, { since: sinceVal, format });

    const sOut = createStyler({ isTTY: !isPlain && process.stdout.isTTY });
    printFn((sOut.enabled ? styleStandupMd(md, sOut) : md) + '\n');
    return;
  }

  let ticketKey = args.find(a => !a.startsWith('--'));
  if (!ticketKey) {
    printFetchHelp({ stream: errStream });
    process.exitCode = 1;
    return;
  }
  const normalizedFetch = normalizeTicketKey(ticketKey);
  if (!TICKET_KEY_PATTERN.test(normalizedFetch)) {
    printErrFn(`Error: "${ticketKey}" is not a valid ticket key. Expected format: PROJ-123\n`);
    process.exitCode = 1;
    return;
  }
  ticketKey = normalizeTicketKey(ticketKey, { stream: errStream });

  // Normalize --project= alias once at entry so all recursive calls only see --profile=
  const projectArg = args.find(a => a.startsWith('--project='));
  if (projectArg) {
    printErrFn(`Hint: --project recognized as alias for --profile=${projectArg.split('=')[1]}\n\n`);
    args = args.map(a => a.startsWith('--project=') ? `--profile=${a.split('=')[1]}` : a);
  }

  const profileArg = args.find(a => a.startsWith('--profile='));
  const profileName = profileArg ? profileArg.split('=')[1] : undefined;

  const validatedArgs = await handleUnknownFlags(
    args,
    ['--help', '-h', '--plain', '--styled', '--no-attachments', '--no-cache', '--profile=', '--depth=', '--check', '--summarize', '--cloud', '--compliance', '--budget=', '--handoff', '--provider=', '--template='],
    { hints: ['--stale=', '--status=', '--static'], stream: errStream } // triage-only flags — shown as hints, not applied
  );
  if (validatedArgs === null) { process.exitCode = 1; return; }
  args = validatedArgs;

  // Resolve --template= before cache check so both paths share the same sections.
  const templateArg = args.find(a => a.startsWith('--template='));
  let templateSections = null;
  if (templateArg) {
    const templateSlug = templateArg.split('=')[1];
    try {
      const tpl = await resolveTemplate(templateSlug, { token: readCliToken(configDir), fetcher });
      templateSections = tpl.sections;
    } catch (err) {
      printErrFn(`Error: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }
  }

  // When multiple profiles share the same ticket prefix and we're in a TTY,
  // ask the user to choose rather than silently picking the first match.
  if (!profileName && process.stderr.isTTY && process.stdin.setRawMode) {
    const prefix = ticketKey.split('-')[0];
    const config = loadProfiles(configDir);
    const multiMatches = Object.entries(config?.profiles ?? {})
      .filter(([, p]) => p.ticketPrefixes?.includes(prefix))
      .map(([name, p]) => ({ name, baseUrl: p.baseUrl || null }));
    if (multiMatches.length > 1) {
      const promptMultipleMatchesFn = opts.promptMultipleMatchesFn ?? promptMultipleMatches;
      const picked = await promptMultipleMatchesFn(ticketKey, multiMatches, { stream: errStream });
      if (!picked) { process.exitCode = 1; return; }
      const withProfile = [...args.filter(a => !a.startsWith('--profile=')), `--profile=${picked}`];
      return run(withProfile, selfOpts);
    }
  }

  let profileError = null;
  const conn = resolveConnection(ticketKey, {
    env,
    configDir,
    profileName,
    cwd: process.cwd(),
    onWarning: (w) => printErrFn(w + '\n'),
    onProfileNotFound: (info) => { profileError = info; },
  });

  const hasAuth = conn.pat || (conn.email && conn.apiToken);
  if (!conn.baseUrl || !hasAuth) {
    if (profileError) {
      const promptProfileSelectFn = opts.promptProfileSelectFn ?? promptProfileSelect;
      const picked = await promptProfileSelectFn(profileError, { stream: errStream });
      if (picked) {
        const newArgs = args.filter(a => !a.startsWith('--profile='));
        newArgs.push(`--profile=${picked}`);
        return run(newArgs, selfOpts);
      }
    } else {
      const missing = [];
      if (!conn.baseUrl) missing.push('JIRA_BASE_URL');
      if (!hasAuth) missing.push('JIRA_PAT or (JIRA_EMAIL + JIRA_API_TOKEN)');
      const hint = conn.source === 'env'
        ? `Missing env vars: ${missing.join(', ')}`
        : `Missing config in profile "${conn.profileName}": ${missing.join(', ')}`;
      const noProfiles = !loadProfiles(configDir)?.profiles;
      const initHint = noProfiles ? '\nRun `ticketlens init` to set up your connection.' : '';
      printErrFn(`Error: ${hint}${initHint}\n`);
    }
    process.exitCode = 1;
    return;
  }

  // If no --profile was given and the resolved profile doesn't have this prefix
  // configured, prompt the user to pick the right profile.
  if (!profileName && conn.source === 'profile') {
    const prefix = ticketKey.split('-')[0];
    const config = loadProfiles(configDir);
    const resolvedProfile = config?.profiles[conn.profileName];
    if (!resolvedProfile?.ticketPrefixes?.includes(prefix)) {
      const allProfiles = Object.entries(config?.profiles ?? {})
        .map(([name, p]) => ({ name, baseUrl: p.baseUrl || null }));
      if (allProfiles.length > 1) {
        const promptProfileMismatchFn = opts.promptProfileMismatchFn ?? promptProfileMismatch;
        const picked = await promptProfileMismatchFn(ticketKey, conn.profileName, allProfiles, { stream: errStream });
        if (picked && picked !== conn.profileName) {
          const withProfile = [...args.filter(a => !a.startsWith('--profile=')), `--profile=${picked}`];
          return run(withProfile, selfOpts);
        }
      }
    }
  }

  const adapter = resolveAdapter(conn, { fetcher });

  const depthArg = args.find(a => a.startsWith('--depth='));
  const depth = depthArg ? parseInt(depthArg.split('=')[1], 10) : 1;

  const licensedFn = opts.isLicensed ?? isLicensed;
  const upgradeFn = opts.showUpgradePrompt ?? showUpgradePrompt;

  // Fail-fast: check Pro gate before any network call for Pro-only flags
  if (args.includes('--summarize') || args.includes('--handoff')) {
    if (!licensedFn('pro', configDir)) {
      upgradeFn('pro', args.includes('--handoff') ? '--handoff' : '--summarize');
      process.exitCode = 1;
      return;
    }
  }

  const noCache = args.includes('--no-cache');

  // Resolve brief cache TTL: configurable for Pro tier only, else fixed 4h default
  const resolvedProfile = loadProfiles(configDir)?.profiles?.[conn.profileName];
  const ttlMs = (resolvedProfile?.cacheTtl && licensedFn('pro', configDir))
    ? (parseAge(resolvedProfile.cacheTtl) ?? BRIEF_TTL_MS)
    : BRIEF_TTL_MS;

  // ── Brief cache check ──────────────────────────────────────────────────────
  // Skip the Jira API call entirely if we have a fresh cached brief.
  if (!noCache) {
    const cached = readBriefCache(ticketKey, conn.profileName, depth, configDir, ttlMs);
    if (cached) {
      const s = createStyler({ isTTY: process.stderr.isTTY });
      const age = briefCacheAge(cached.fetchedAt);
      printErrFn(`  ${s.dim('○')} ${s.dim(`${ticketKey} · from cache (${age})  ·  --no-cache to refresh`)}\n\n`);

      const allText = [cached.ticket.description, ...cached.ticket.comments.map(c => c.body)].filter(Boolean).join('\n');
      const codeRefs = extractCodeReferences(allText);
      const useStyled = args.includes('--styled') || (!args.includes('--plain') && process.stdout.isTTY);

      const { notes: recallNotes, moreCount: recallMoreCount = 0 } = (await loadRecallNotes(cached.ticket, configDir, licensedFn, opts)) ?? {};
      const gaps = await loadGapDiff(cached.ticket, configDir, licensedFn, opts);

      // Apply --budget pruning on the plain brief before styling (Pro only).
      // When --budget is active, always output plain text (pruning operates on unescaped chars).
      let plainBrief = assembleBrief(cached.ticket, codeRefs, templateSections, recallNotes, recallMoreCount, gaps, conn.recallStrictness);
      const budgetArgCached = args.find(a => a.startsWith('--budget='));
      if (budgetArgCached) {
        const budgetN = parseInt(budgetArgCached.split('=')[1], 10);
        if (licensedFn('pro', configDir)) {
          const budgetPruner = opts.budgetPruner ?? (await import('./lib/budget-pruner.mjs'));
          const result = budgetPruner.pruneBrief(plainBrief, { budget: budgetN, stream: process.stderr });
          plainBrief = result.pruned;
        } else {
          upgradeFn('pro', '--budget');
        }
      }
      let brief = (budgetArgCached && licensedFn('pro', configDir))
        ? plainBrief
        : (useStyled ? styleBrief(cached.ticket, codeRefs, { styled: true, templateSections, recallNotes, recallMoreCount, gaps, recallStrictness: conn.recallStrictness }) : plainBrief);

      if (args.includes('--handoff')) {
        const handoffResult = await applyHandoff(cached.ticket, args, opts, configDir, licensedFn, upgradeFn);
        if (handoffResult === null) return;
        printFn(handoffResult);
        return;
      }

      if (args.includes('--check')) brief = applyCheck(brief, opts);

      if (args.includes('--summarize')) {
        brief = await applySummarize(brief, args, opts, configDir, conn, licensedFn, upgradeFn, cached.ticket);
        if (brief === null) return;
      }

      if (args.includes('--compliance')) {
        const checkResult = await runComplianceCheck({
          brief,
          description: cached.ticket.description,
          ticketKey,
          configDir,
        });
        if (checkResult === null) {
          process.exitCode = 1;
          return;
        } else {
          brief += '\n' + checkResult.report;
        }
      }

      recordTokensSaved(configDir ?? DEFAULT_CONFIG_DIR, 'fetch', Math.round(brief.length / 4));
      printFn(brief + '\n');
      await countRecallInjection(recallNotes, configDir, opts);
      return;
    }
  }
  // ──────────────────────────────────────────────────────────────────────────

  const session = createSession(conn, { stream: errStream });

  // Load all profiles once for use in the switch-profile retry option.
  const allProfiles = Object.entries(loadProfiles(configDir)?.profiles ?? {})
    .map(([name, p]) => ({ name, baseUrl: p.baseUrl || null }));

  let ticket;
  let isRetry = false;
  while (true) {
    session.spin(isRetry ? `Retrying ${session.label}…` : `Connecting to ${session.label}…`);
    try {
      ticket = await adapter.fetchTicket(ticketKey, { depth });
      break;
    } catch (err) {
      const classified = classifyError(err, conn);
      session.failed();
      session.footer(classified.message, 'error', classified.hint);

      if (!process.stderr.isTTY || !process.stdin.setRawMode) {
        process.exitCode = 1;
        return;
      }

      process.stderr.write('\n');
      const retryIndex = await promptSelect(RETRY_OPTIONS, {
        stream: process.stderr,
        hint: '↑/↓ select   Enter confirm',
      });

      if (retryIndex === null || RETRY_OPTIONS[retryIndex].value === 'cancel') {
        process.exitCode = 1;
        return;
      }

      if (RETRY_OPTIONS[retryIndex].value === 'switch') {
        const promptSwitchProfileFn = opts.promptSwitchProfileFn ?? promptSwitchProfile;
        const picked = await promptSwitchProfileFn(conn.profileName, allProfiles, { stream: errStream });
        if (picked && picked !== conn.profileName) {
          const withProfile = [...args.filter(a => !a.startsWith('--profile=')), `--profile=${picked}`];
          return run(withProfile, selfOpts);
        }
        // Cancelled switch — exit
        process.exitCode = 1;
        return;
      }

      // 'retry' — loop with updated spinner message. This whole retry-prompt
      // branch only runs when `!process.stderr.isTTY || !process.stdin.setRawMode`
      // is false — i.e. never under the MCP server (stdin is always piped there) —
      // so its remaining process.stderr.write calls are intentionally left
      // unconverted, dead code under MCP by construction, not an oversight.
      isRetry = true;
      process.stderr.write('\n');
    }
  }
  session.connected();
  printErrFn('\n');

  // ── Confluence page fetching ───────────────────────────────────────────────
  // Fetch pages referenced via Jira Remote Links (Confluence-only, non-blocking).
  // Runs before cache write so cached briefs include the pages.
  ticket.confluencePages = [];
  if (adapter.type === 'jira' && !args.includes('--no-attachments')) {
    try {
      const jiraEnv = buildJiraEnv(conn);
      const authHeader = buildAuthHeader(jiraEnv);
      const apiVersion = conn.auth === 'cloud' ? 3 : 2;
      const jiraOrigin = new URL(jiraEnv.JIRA_BASE_URL).origin;
      const links = await fetchRemoteLinks(ticketKey, { env: jiraEnv, fetcher, apiVersion, allowPrivateIp: conn.allowPrivateIp });
      const MAX_CONFLUENCE_PAGES = 10;
      const safeLinks = links
        .filter(l => { try { return new URL(l.url).origin === jiraOrigin; } catch { return false; } })
        .slice(0, MAX_CONFLUENCE_PAGES);
      if (safeLinks.length > 0) {
        const pages = await Promise.all(safeLinks.map(l => fetchConfluencePage(l.url, authHeader, { fetcher })));
        ticket.confluencePages = pages.filter(Boolean);
      }
    } catch { /* non-fatal — a broken remote links endpoint must not fail the brief */ }
  }
  // ──────────────────────────────────────────────────────────────────────────

  // Save to brief cache for future requests
  if (!noCache) {
    writeBriefCache(ticketKey, conn.profileName, depth, ticket, configDir);
  }

  // ── Spec drift detection ───────────────────────────────────────────────────
  try {
    const dtm = opts.driftTrackerModule ?? await import('./lib/drift-tracker.mjs');
    const branch = dtm.getCurrentBranch();
    if (branch !== '') {
      const resolvedConfigDir = configDir ?? (await import('./lib/config.mjs')).DEFAULT_CONFIG_DIR;
      const profileName = conn.profileName ?? 'default';
      const prior = dtm.readSnapshot(ticketKey, { profile: profileName, configDir: resolvedConfigDir });
      const current = dtm.snapshotFields(ticket);
      if (prior) {
        const result = dtm.detectDrift(current, prior);
        if (result.drifted) printErrFn(dtm.formatDriftWarning(ticketKey, result.changes));
      }
      dtm.writeSnapshot(ticketKey, ticket, { profile: profileName, configDir: resolvedConfigDir, branch, fields: current });
    }
  } catch { /* drift errors are non-fatal */ }
  // ──────────────────────────────────────────────────────────────────────────

  if (!args.includes('--no-attachments')) {
    const downloadable = (ticket.attachments ?? []).filter(a => a.content);
    if (downloadable.length > 0) {
      const noun = downloadable.length === 1 ? 'attachment' : 'attachments';
      printErrFn(`Downloading ${downloadable.length} ${noun}…\n`);
      // attachment-downloader is Jira-specific — it needs raw auth headers from buildJiraEnv
      const jiraEnv = buildJiraEnv(conn);
      const maxAttachments = attachmentCapFor(configDir);
      ticket.localAttachments = await downloadAttachments(ticket, {
        maxAttachments,
        env: jiraEnv,
        fetcher,
        noCache: args.includes('--no-cache'),
        onProgress: (msg) => printErrFn(msg + '\n'),
        allowPrivateIp: conn.allowPrivateIp,
      });
      const downloaded = ticket.localAttachments.filter(r => !r.skipped).length;
      const cached = ticket.localAttachments.filter(r => r.skipReason === 'cached').length;
      const parts = [];
      if (downloaded > 0) parts.push(`${downloaded} downloaded`);
      if (cached > 0) parts.push(`${cached} cached`);
      if (parts.length > 0) printErrFn(`  ✓ ${parts.join(', ')}\n`);
      const overCap = ticket.localAttachments.filter(r => r.skipReason === 'limit').length;
      if (overCap > 0) printErrFn(`  ${attachmentLimitNotice(overCap, maxAttachments, { verb: 'not downloaded', scope: 'ticket' })}\n`);
      printErrFn('\n');
    }
  }

  const allText = [ticket.description, ...ticket.comments.map(c => c.body)].filter(Boolean).join('\n');
  const codeRefs = extractCodeReferences(allText);

  const useStyled = args.includes('--styled') || (!args.includes('--plain') && process.stdout.isTTY);

  const { notes: recallNotes, moreCount: recallMoreCount = 0 } = (await loadRecallNotes(ticket, configDir, licensedFn, opts)) ?? {};
  const gaps = await loadGapDiff(ticket, configDir, licensedFn, opts);

  // Apply --budget pruning on the plain brief before styling (Pro only).
  // When --budget is active, always output plain text (pruning operates on unescaped chars).
  let plainOutput = assembleBrief(ticket, codeRefs, templateSections, recallNotes, recallMoreCount, gaps, conn.recallStrictness);
  const budgetArg = args.find(a => a.startsWith('--budget='));
  if (budgetArg) {
    const budgetN = parseInt(budgetArg.split('=')[1], 10);
    if (licensedFn('pro', configDir)) {
      const budgetPruner = opts.budgetPruner ?? (await import('./lib/budget-pruner.mjs'));
      const result = budgetPruner.pruneBrief(plainOutput, { budget: budgetN, stream: process.stderr });
      plainOutput = result.pruned;
    } else {
      upgradeFn('pro', '--budget');
    }
  }
  let output = (budgetArg && licensedFn('pro', configDir))
    ? plainOutput
    : (useStyled ? styleBrief(ticket, codeRefs, { styled: true, templateSections, recallNotes, recallMoreCount, gaps, recallStrictness: conn.recallStrictness }) : plainOutput);

  if (args.includes('--handoff')) {
    const handoffResult = await applyHandoff(ticket, args, opts, configDir, licensedFn, upgradeFn);
    if (handoffResult === null) return;
    printFn(handoffResult);
    return;
  }

  if (args.includes('--check')) output = applyCheck(output, opts);

  if (args.includes('--summarize')) {
    output = await applySummarize(output, args, opts, configDir, conn, licensedFn, upgradeFn, ticket);
    if (output === null) return;
  }

  if (args.includes('--compliance')) {
    const checkResult = await runComplianceCheck({
      brief: output,
      description: ticket.description,
      ticketKey,
      configDir,
    });
    if (checkResult === null) {
      process.exitCode = 1;
      return;
    } else {
      output += '\n' + checkResult.report;
    }
  }

  recordTokensSaved(configDir ?? DEFAULT_CONFIG_DIR, 'fetch', Math.round(output.length / 4));
  printFn(output + '\n');
  await countRecallInjection(recallNotes, configDir, opts);

  // Contextual upsell: after a deep traversal with a substantial graph, nudge toward --summarize
  if (depth > 1 && !args.includes('--summarize') && (ticket.linked?.length ?? 0) >= 2) {
    const s = createStyler({ isTTY: process.stderr.isTTY });
    printErrFn(`  ${s.dim('○')} ${s.dim(SUMMARIZE_TIP)}\n`);
  }
}

// Run if invoked directly
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/.*\//, ''));
if (isMain) {
  run(process.argv.slice(2)).catch(err => {
    process.stderr.write(`Error: ${errorText(err)}\n`);
    process.exitCode = 1;
  });
}
