/**
 * Ticket-to-PR Assembler
 * Composes a markdown PR description from ticket data, linked commits,
 * requirements, and compliance coverage.
 */

import { spawnSync } from 'node:child_process';
import { fetchTicket } from './jira-client.mjs';
import { extractRequirements } from './requirement-extractor.mjs';
import { findLinkedCommits } from './commit-linker.mjs';
import { runComplianceCheck, STATUS_ICON, statusColor } from './compliance-checker.mjs';
import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { createStyler } from './ansi.mjs';
import { detectRemoteUrl } from './git-exec.mjs';
import { linkSentence, singleLine } from './ticket-brief-fields.mjs';

/**
 * Build the "### Linked tickets" section from a ticket's linkedIssues.
 * Each line states the relation as Jira stores it ("PROJ-1 is blocked by
 * PROJ-2"), because a bare type name ("Blocks") hides which end is which.
 * A link without a stored phrase keeps the old "key: type" line.
 *
 * @param {Array} linkedIssues - array of { key, summary, linkType, direction, linkPhrase }
 * @param {object} s - styler from createStyler()
 * @param {string} ticketKey - the ticket the links were read from
 * @returns {string} section markdown or empty string
 */
function buildLinkedTicketsSection(linkedIssues, s, ticketKey) {
  if (!linkedIssues || linkedIssues.length === 0) return '';

  const styleKey = key => s.brand(s.bold(key));
  const lines = ['', '### Linked tickets'];
  for (const issue of linkedIssues) {
    const rel = singleLine(issue.linkType ?? issue.direction ?? 'Linked');
    const relation = linkSentence(ticketKey, issue, styleKey) || `${styleKey(singleLine(issue.key))}: ${rel}`;
    lines.push(`- ${relation} — ${singleLine(issue.summary)}`);
  }
  return lines.join('\n');
}

/**
 * Build the "### Requirements coverage" section.
 *
 * @param {object|null} complianceResult - result from runComplianceCheckFn or null
 * @param {string[]} requirements - raw requirements list
 * @param {object} s - styler from createStyler()
 * @returns {string} section markdown
 */
function buildCoverageSection(complianceResult, requirements, s) {
  if (complianceResult === null) {
    const lines = ['', '### Requirements coverage (coverage unavailable — Pro required)'];
    for (const req of requirements) {
      lines.push(`- ${singleLine(req)}`);
    }
    return lines.join('\n');
  }

  const { coveragePercent, results } = complianceResult;
  const lines = [``, `### Requirements coverage (${coveragePercent}%)`];

  for (const { requirement, status, evidence } of results) {
    const icon = statusColor(status, s)(STATUS_ICON[status] ?? '?');
    const suffix = evidence ? ` (${singleLine(evidence)})` : '';
    lines.push(`- ${icon} ${singleLine(requirement)}${suffix}`);
  }

  return lines.join('\n');
}

/**
 * Assemble a markdown PR description for the given ticket key.
 *
 * @param {string} ticketKey - e.g. 'PROJ-123'
 * @param {object} opts - injectable dependencies
 * @param {string} [opts.configDir] - config directory path
 * @param {Function} [opts.fetchTicketFn] - async fn(ticketKey, opts) → ticket
 * @param {Function} [opts.extractRequirementsFn] - fn(text) → string[]
 * @param {Function} [opts.findLinkedCommitsFn] - async fn(ticketKey, opts) → commit[]
 * @param {Function} [opts.runComplianceCheckFn] - async fn({ brief, ticketKey, configDir }) → result|null
 * @param {Function} [opts.execFn] - spawnSync-compatible for git remote detection
 * @param {object} [opts.outStream] - stdout — where this markdown is ultimately printed
 *   (`tl pr KEY | pbcopy` pipes stdout), so styling gates on its TTY-ness, not stderr's
 * @returns {Promise<string>} markdown PR description
 */
export async function assemblePr(ticketKey, {
  configDir = DEFAULT_CONFIG_DIR,
  cwd = process.cwd(),
  fetchTicketFn = fetchTicket,
  extractRequirementsFn = extractRequirements,
  findLinkedCommitsFn = findLinkedCommits,
  runComplianceCheckFn = runComplianceCheck,
  execFn = spawnSync,
  outStream = process.stdout,
} = {}) {
  const s = createStyler({ isTTY: outStream.isTTY });
  // Fetch ticket data
  const ticket = await fetchTicketFn(ticketKey, { configDir });

  const summary = ticket.summary ?? ticket.fields?.summary ?? '';
  const description = ticket.description ?? ticket.fields?.description ?? '';
  const linkedIssues = ticket.linkedIssues ?? ticket.fields?.issuelinks ?? [];

  // Extract requirements from description
  const requirements = extractRequirementsFn(description);

  // Find linked commits
  const { commits = [], branches = [] } = await findLinkedCommitsFn(ticketKey, { cwd });

  // Build a minimal plain-text brief for compliance check input
  const brief = `## ${ticketKey}: ${summary}\n\n${description}`;

  // Run compliance check (may return null for non-Pro)
  let complianceResult = null;
  try {
    complianceResult = await runComplianceCheckFn({ brief, ticketKey, configDir });
  } catch {
    // non-fatal — treat as unavailable
  }

  // Detect remote URL for auto-close footer
  const remoteUrl = detectRemoteUrl(execFn, cwd);
  const isGitHubOrGitLab = remoteUrl && (
    remoteUrl.includes('github.com') || remoteUrl.includes('gitlab.com')
  );

  // Build output
  const lines = [`## ${s.brand(s.bold(ticketKey))}: ${singleLine(summary)}`, ''];

  // What changed — commits are raw git --oneline strings: "<sha> <message>"
  lines.push('### What changed');
  if (commits.length === 0) {
    lines.push('_No linked commits found._');
  } else {
    for (const commitLine of commits) {
      lines.push(`- ${singleLine(commitLine)}`);
    }
  }

  // Requirements coverage
  lines.push(buildCoverageSection(complianceResult, requirements, s));

  // Acceptance criteria
  lines.push('');
  lines.push('### Acceptance criteria');
  if (requirements.length === 0) {
    lines.push('_No acceptance criteria found._');
  } else {
    for (const req of requirements) {
      lines.push(`- ${singleLine(req)}`);
    }
  }

  // Linked tickets (optional section)
  const linkedSection = buildLinkedTicketsSection(linkedIssues, s, ticketKey);
  if (linkedSection) {
    lines.push(linkedSection);
  }

  // Close footer
  if (isGitHubOrGitLab) {
    lines.push('');
    lines.push('---');
    lines.push(`Closes ${ticketKey}`);
  }

  return lines.join('\n');
}
