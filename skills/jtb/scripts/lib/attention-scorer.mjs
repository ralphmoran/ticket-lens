/**
 * Pure scoring logic for ticket triage.
 * No I/O — all functions take data and return results.
 */

import { singleLine } from './ticket-brief-fields.mjs';

// Ticket text is put on one line when it enters the program (ticket-clean.mjs); configured
// values and the current user's name are not. Compare both sides on one line, so a double
// space in a label or status keeps matching. Anything that is not text compares as before.
const sameText = (a, b) =>
  a === b || (typeof a === 'string' && typeof b === 'string' && singleLine(a) === singleLine(b));

const BOT_PATTERNS = [
  /^automatic\s*bot$/i,
  /^jira\s*(software|automation)?$/i,
  /^svn\s*commit/i,
  /^bitbucket/i,
  /^github/i,
  /^gitlab/i,
  /^jenkins/i,
  /^bamboo/i,
  /\bbot\b/i,
  /\bautomation\b/i,
];

export function isBot(authorName) {
  if (!authorName) return false;
  return BOT_PATTERNS.some(p => p.test(authorName));
}

const VCS_COMMIT_PATTERN = /\bsvn\s*commit\b|\bcommit\b.*\brevision\b|\bgit\s*commit\b/i;
const VCS_AUTHOR_PATTERN = /\*Author:\*\s*(\S+)/i;

/**
 * Check if a bot comment is a VCS commit by the current user.
 * Jira SVN/Git integrations post commits as bot users (e.g. "Automatic Bot")
 * but the commit body contains the actual author.
 */
export function isBotCommitByUser(comment, currentUser) {
  if (!comment?.body || !currentUser) return false;
  if (!VCS_COMMIT_PATTERN.test(comment.body)) return false;
  const match = comment.body.match(VCS_AUTHOR_PATTERN);
  if (!match) return false;
  const commitAuthor = match[1].toLowerCase();
  return (
    (currentUser.name && commitAuthor === currentUser.name.toLowerCase()) ||
    (currentUser.displayName && commitAuthor === currentUser.displayName.toLowerCase())
  );
}

export function isFromCurrentUser(comment, currentUser) {
  if (!comment || !currentUser) return false;
  // Cloud: match by accountId
  if (currentUser.accountId && comment.authorAccountId) {
    return comment.authorAccountId === currentUser.accountId;
  }
  // Server: match by name/username
  if (currentUser.name && comment.authorName) {
    return comment.authorName === currentUser.name;
  }
  // Fallback: displayName match
  if (currentUser.displayName && comment.author) {
    return sameText(comment.author, currentUser.displayName);
  }
  return false;
}

/**
 * Get the effective "last comment" considering bot VCS commits.
 * Walk backwards through all comments (including bots).
 * - If the last comment is a bot VCS commit by the current user, treat as user's response.
 * - If the last comment is any other bot, skip it.
 * - If a human comment, use it directly.
 */
export function findLastEffectiveComment(comments, currentUser) {
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (!isBot(c.author)) return { comment: c, fromCurrentUser: isFromCurrentUser(c, currentUser) };
    if (isBotCommitByUser(c, currentUser)) return { comment: c, fromCurrentUser: true };
    // Other bot comment — skip and keep looking
  }
  return { comment: null, fromCurrentUser: false };
}

/**
 * Test whether a ticket satisfies a rule's match conditions.
 * Ported 1:1 to PHP as CustomRuleMatcher::matches() — keep both in sync,
 * parity enforced by fixtures/custom-rule-match-cases.json.
 */
export function matchesRuleConditions(ticket, match) {
  const { priority, label, status, keyPrefix } = match;
  if (priority !== undefined && !sameText(ticket.priority, priority)) return false;
  if (status !== undefined && !sameText(ticket.status, status)) return false;
  if (label !== undefined) {
    const labels = Array.isArray(ticket.labels) ? ticket.labels : [];
    if (!labels.some(name => sameText(name, label))) return false;
  }
  if (keyPrefix !== undefined && !String(ticket.key).startsWith(keyPrefix)) return false;
  return true;
}

/**
 * Apply a single custom rule against a ticket.
 * Returns 'force-urgent' | 'ignore' | null.
 * A rule must have a valid `match` object and a known `action` to fire.
 */
function applyCustomRule(ticket, rule) {
  if (!rule || typeof rule.match !== 'object' || !rule.match) return null;
  if (rule.action !== 'force-urgent' && rule.action !== 'ignore') return null;
  return matchesRuleConditions(ticket, rule.match) ? rule.action : null;
}

export function scoreAttention(ticket, currentUser, opts = {}) {
  const { staleDays = 5, now = new Date(), customRules, staleRule } = opts;

  // Custom rules evaluated first — first match wins
  if (Array.isArray(customRules)) {
    for (const rule of customRules) {
      const action = applyCustomRule(ticket, rule);
      if (action === 'ignore') {
        return { ticketKey: ticket.key, summary: ticket.summary, status: ticket.status, priority: ticket.priority ?? null, urgency: 'ignore', reason: rule.reason ?? 'Ignored by custom rule', lastComment: null };
      }
      if (action === 'force-urgent') {
        return { ticketKey: ticket.key, summary: ticket.summary, status: ticket.status, priority: ticket.priority ?? null, urgency: 'needs-response', reason: rule.reason ?? 'Flagged by custom rule', lastComment: null };
      }
    }
  }

  const { comment: lastComment, fromCurrentUser } = findLastEffectiveComment(
    ticket.comments || [], currentUser
  );

  // Check needs-response: last effective comment is NOT from current user
  if (lastComment && !fromCurrentUser) {
    const commentDate = lastComment.created ? new Date(lastComment.created) : null;
    const daysSinceComment = commentDate ? (now - commentDate) / (1000 * 60 * 60 * 24) : 0;

    // If the unanswered comment is older than the stale threshold, treat as aging
    // rather than urgent — the window to respond promptly has passed.
    if (daysSinceComment >= staleDays) {
      return {
        ticketKey: ticket.key,
        summary: ticket.summary,
        status: ticket.status,
        priority: ticket.priority ?? null,
        urgency: 'aging',
        reason: `${lastComment.author} commented ${Math.floor(daysSinceComment)}d ago`,
        lastComment,
        daysSinceUpdate: Math.floor(daysSinceComment),
      };
    }

    return {
      ticketKey: ticket.key,
      summary: ticket.summary,
      status: ticket.status,
      priority: ticket.priority ?? null,
      urgency: 'needs-response',
      reason: `${lastComment.author} commented`,
      lastComment,
    };
  }

  // Check aging: no activity for >= staleDays
  const updatedDate = ticket.updated ? new Date(ticket.updated) : null;
  if (updatedDate) {
    const daysSinceUpdate = (now - updatedDate) / (1000 * 60 * 60 * 24);
    if (daysSinceUpdate >= staleDays) {
      return {
        ticketKey: ticket.key,
        summary: ticket.summary,
        status: ticket.status,
        priority: ticket.priority ?? null,
        urgency: 'aging',
        reason: `No activity for ${Math.floor(daysSinceUpdate)} days`,
        lastComment,
        daysSinceUpdate: Math.floor(daysSinceUpdate),
      };
    }
  }

  // Stale check — only when rule is active and statusChangedAt was captured via changelog expand.
  // Runs as final gate so needs-response and aging always take precedence.
  if (staleRule?.enabled && ticket.statusChangedAt) {
    const daysInCurrentStatus = (now - new Date(ticket.statusChangedAt)) / (1000 * 60 * 60 * 24);
    if (
      daysInCurrentStatus >= (staleRule.stale_days ?? 14) &&
      Array.isArray(staleRule.statuses) &&
      staleRule.statuses.some(status => sameText(status, ticket.status))
    ) {
      return {
        ticketKey: ticket.key,
        summary: ticket.summary,
        status: ticket.status,
        priority: ticket.priority ?? null,
        urgency: 'stale',
        reason: `Stuck in '${ticket.status}' for ${Math.floor(daysInCurrentStatus)}d`,
        lastComment,
        daysInCurrentStatus: Math.floor(daysInCurrentStatus),
      };
    }
  }

  return {
    ticketKey: ticket.key,
    summary: ticket.summary,
    status: ticket.status,
    priority: ticket.priority ?? null,
    urgency: 'clear',
    reason: 'Up to date',
    lastComment,
  };
}

export const URGENCY_ORDER = { 'needs-response': 0, 'aging': 1, 'stale': 2, 'clear': 3 };

// Standard Jira priority names, case-insensitive. Synonyms for the top tier (some
// instances/plugins use "Urgent" or "Blocker" instead of "Highest") share rank 0.
// Anything not in this map (custom priority scheme, or missing) sorts last.
export const PRIORITY_ORDER = { highest: 0, urgent: 0, blocker: 0, high: 1, medium: 2, low: 3, lowest: 4 };

function priorityRank(priority) {
  if (!priority) return Infinity;
  const rank = PRIORITY_ORDER[priority.toLowerCase()];
  return rank === undefined ? Infinity : rank;
}

export function sortByUrgency(scores, opts = {}) {
  const { sortBy } = opts;
  return [...scores].sort((a, b) => {
    if (sortBy === 'priority') {
      const priorityDiff = priorityRank(a.priority) - priorityRank(b.priority);
      if (priorityDiff !== 0) return priorityDiff;
    }
    const orderDiff = URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency];
    if (orderDiff !== 0) return orderDiff;
    // Within same urgency, sort by most recent activity (lastComment date or ticket updated)
    const dateA = a.lastComment?.created ? new Date(a.lastComment.created).getTime() : 0;
    const dateB = b.lastComment?.created ? new Date(b.lastComment.created).getTime() : 0;
    return dateB - dateA; // most recent first
  });
}
