/** Ticket keys out of commit messages, merge subjects and branch names. Pure. */

import { parseGitHubRepo } from './adapters/github-adapter.mjs';

const UPPER_KEY_RE = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+(?![A-Za-z0-9])/g;
const ANY_CASE_KEY_RE = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]+-\d+(?![A-Za-z0-9])/g;
// Tokens shaped like a key that never are one. Used only when no prefix is configured.
const NOT_TICKET_PREFIXES = new Set(['UTF', 'SHA', 'CVE', 'RFC', 'ISO']);
const ISSUE_REF_RE = /(?<![\w&/#])#([1-9]\d*)\b/g;
// A squash merge ends its subject with "(#N)", a merge commit names "pull request #N".
const PR_REF_RE = /(?:\(#([1-9]\d*)\)[ \t]*$|^Merge pull request #([1-9]\d*))/;
const GITHUB_REMOTE_RE = /^(?:(?:https?|ssh|git):\/\/)?(?:[^@/]+@)?(?:www\.)?github\.com(?::\d+)?[:/]\/*([^/]+)\/([^/]+?)(?:\.git)?\/*$/i;

function githubKeys(text, prefix) {
  const pr = text.split('\n', 1)[0].match(PR_REF_RE);
  const prNumber = pr?.[1] ?? pr?.[2];
  const issues = [...text.matchAll(ISSUE_REF_RE)].map(m => m[1]).filter(n => n !== prNumber);
  if (issues.length > 0) return issues.map(n => ({ key: `${prefix}-${n}`, github: true }));
  return prNumber ? [{ key: `${prefix}-${prNumber}`, github: true, pr: true }] : [];
}

/**
 * @param {string} text
 * @param {object} opts
 * @param {Set<string>} opts.known   configured ticket prefixes; empty accepts any
 * @param {{ prefix: string }|null} [opts.github] set only when #N belongs to this repo's tracker
 * @param {boolean} [opts.branch]    text holds a branch name, which is often lowercase
 * @returns {{ keys: {key: string, github?: boolean, pr?: boolean}[], unknown: string[] }}
 */
export function extractKeys(text, { known, github = null, branch = false }) {
  const keys = new Map();
  const unknown = new Set();
  for (const raw of text.match(branch ? ANY_CASE_KEY_RE : UPPER_KEY_RE) ?? []) {
    const key = raw.toUpperCase();
    const prefix = key.slice(0, key.indexOf('-'));
    if (known.has(prefix)) keys.set(key, { key });
    else if (raw !== key) continue;
    else if (known.size > 0) unknown.add(key);
    else if (!NOT_TICKET_PREFIXES.has(prefix)) keys.set(key, { key });
  }
  if (github) {
    for (const ref of githubKeys(text, github.prefix)) keys.set(ref.key, ref);
  }
  return { keys: [...keys.values()], unknown: [...unknown] };
}

/** True only when the profile's repository is the one `origin` points at. */
export function githubRepoMatches(baseUrl, remoteUrl) {
  const remote = remoteUrl?.match(GITHUB_REMOTE_RE);
  if (!remote) return false;
  const { owner, repo } = parseGitHubRepo(baseUrl);
  return remote[1].toLowerCase() === owner.toLowerCase() && remote[2].toLowerCase() === repo.toLowerCase();
}
