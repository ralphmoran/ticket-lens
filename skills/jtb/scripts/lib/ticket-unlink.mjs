/**
 * Implements `ticketlens unlink` and the `ticket_unlink` MCP tool: removes one
 * link between two tickets. Pro-gated like every ticket write.
 *
 * Removing the wrong link cannot be undone for the user, so:
 *  - a link is picked from a fresh read of this pair, never from a caller's id;
 *  - `--type` follows `link`'s direction (SOURCE "types" TARGET);
 *  - anything short of exactly one match writes nothing;
 *  - success is claimed only after the pair is read again.
 */

import os from 'node:os';
import { DEFAULT_CONFIG_DIR } from './config.mjs';
import { isLicensed } from './license.mjs';
import { resolveConnection } from './profile-resolver.mjs';
import { resolveAdapter } from './resolve-adapter.mjs';
import { logAction } from './ticket-action-log.mjs';
import { claimAction, releaseAction } from './ticket-action-cooldown.mjs';
import { createStyler, sanitizeUntrustedText } from './ansi.mjs';
import { errorText } from './ticket-brief-fields.mjs';
import { parseFlag, requireLicense, requireTicketKey, resolveTicketAdapter, formatReadFailure, formatWriteFailure, classifyWriteFailure, safeClaim, safeRelease } from './ticket-command.mjs';

const USAGE = 'Usage: ticketlens unlink SOURCE-KEY TARGET-KEY [--type="..." --confirm]\n';

/** @returns {[string, string] | null} both keys, normalized, or null after writing the usage line */
function parsePair(cmdArgs, stream) {
  const sourceKey = requireTicketKey(cmdArgs, USAGE, stream);
  const targetKey = sourceKey && requireTicketKey(cmdArgs.slice(1), USAGE, stream);
  return targetKey ? [sourceKey, targetKey] : null;
}

// Type names come from the tracker's admin and end up in commands a user may paste.
// Quoting rules differ between shells, so only plainly safe text goes into one.
// Apostrophes, slashes and parentheses are inert inside double quotes in every shell.
const PASTE_SAFE = /^[\w .'/()-]+$/;
const BARE_SAFE = /^[\w.-]+$/;

/**
 * The exact call that removes `link`, or '' when its type name has no safe one.
 * Keys are swapped for a link stored the other way round, unless it is symmetric
 * and the only one of its type: then either order removes it.
 */
function removeHint(link, links, [sourceKey, targetKey], { cmdArgs, cliHints }) {
  const hasForwardTwin = links.some(other => other.forward && other.type === link.type);
  const asGiven = link.forward || (link.symmetric && !hasForwardTwin);
  const [source, target] = asGiven ? [sourceKey, targetKey] : [targetKey, sourceKey];
  if (!cliHints) return `ticket_unlink with ticket="${source}", target="${target}", type=${JSON.stringify(sanitizeUntrustedText(link.type))}, confirm: true`;
  const profileFlag = profileSuffix(cmdArgs);
  if (!PASTE_SAFE.test(link.type) || profileFlag === null) return '';
  return `ticketlens unlink ${source} ${target} --type="${link.type}" --confirm${profileFlag}`;
}

/** ` --profile=…` for a pasted command: '' when none was given, null when it cannot be pasted safely. */
function profileSuffix(cmdArgs) {
  const profile = parseFlag(cmdArgs, 'profile');
  if (!profile) return '';
  if (!PASTE_SAFE.test(profile)) return null;
  return ` --profile=${BARE_SAFE.test(profile) ? profile : `"${profile}"`}`;
}

/** How to reopen a ticket a removal may have left closed. No command beats one for the wrong profile. */
function reopenLine(sourceKey, { cmdArgs, cliHints }) {
  if (!cliHints) return `Reopen it: ticket_transition with ticket="${sourceKey}", target="open", confirm: true`;
  const profileFlag = profileSuffix(cmdArgs);
  if (profileFlag === null) return 'Reopen it: transition it to "open", passing the same --profile.';
  return `Reopen it: ticketlens transition ${sourceKey} --target="open" --confirm${profileFlag}`;
}

function describeLinks(links, pair, context) {
  return links.map((link) => {
    const note = link.note ? `        ${sanitizeUntrustedText(link.note)}\n` : '';
    const hint = removeHint(link, links, pair, context)
      || `no safe command to paste; run unlink with --type set to "${sanitizeUntrustedText(link.type)}"`;
    return `    ● ${sanitizeUntrustedText(link.sentence)}\n${note}        remove: ${hint}\n`;
  }).join('');
}

/**
 * The one link `type` names, or why there is not exactly one. A symmetric type
 * stored the other way round reads the same, so it counts when no forward one exists.
 */
function pickLink(links, type) {
  const ofType = links.filter(link => link.type.toLowerCase() === type.toLowerCase());
  const forward = ofType.filter(link => link.forward);
  const matches = forward.length ? forward : ofType.filter(link => link.symmetric);
  if (matches.length === 1) return { link: matches[0] };
  if (matches.length > 1) return { reason: 'ambiguous', count: matches.length };
  return { reason: ofType.length ? 'wrong-direction' : 'not-found' };
}

function refusalText(picked, { type, pair, links, truncated, context }) {
  const [sourceKey, targetKey] = pair;
  const name = sanitizeUntrustedText(type);
  if (picked.reason === 'ambiguous') {
    return `  Not removed — ${picked.count} links of type "${name}" match. Remove the right one in the tracker.\n`;
  }
  if (truncated) {
    return `  Not removed — ${sourceKey} has too many links to search them all. Remove it in the tracker.\n`;
  }
  const head = `  Not removed — there is no "${name}" link from ${sourceKey} to ${targetKey}.\n`;
  return links.length ? `${head}  Links between them:\n${describeLinks(links, pair, context)}` : head;
}

/**
 * Read-only: every link between the two tickets, each with the call that removes it.
 *
 * @param {string[]} cmdArgs - [sourceKey, targetKey]
 * @returns {Promise<{ ok: boolean, links?: object[] }>}
 */
export async function runTicketUnlinkList(cmdArgs, {
  configDir = DEFAULT_CONFIG_DIR,
  stream = process.stderr,
  isLicensedFn = isLicensed,
  resolveConnectionFn = resolveConnection,
  resolveAdapterFn = resolveAdapter,
  cliHints = true,
} = {}) {
  if (!requireLicense(isLicensedFn, configDir, 'ticketlens unlink', stream)) return { ok: false };
  const pair = parsePair(cmdArgs, stream);
  if (!pair) return { ok: false };
  const [sourceKey, targetKey] = pair;
  const resolved = resolveTicketAdapter(sourceKey, cmdArgs, { configDir, resolveConnectionFn, resolveAdapterFn, stream });
  if (!resolved) return { ok: false };
  const { adapter } = resolved;

  try {
    const { links, truncated } = await adapter.listLinks(sourceKey, targetKey);
    const s = createStyler({ isTTY: stream.isTTY });
    const title = `${s.brand(s.bold(sourceKey))} and ${s.brand(s.bold(targetKey))}`;
    if (truncated) stream.write(`  ${sourceKey} has too many links to read them all; this list may be incomplete.\n`);
    if (links.length === 0) {
      stream.write(truncated
        ? `  None found between ${title} in the links read (${adapter.type}).\n`
        : `  No link between ${title} (${adapter.type}).\n`);
      return { ok: true, links };
    }
    stream.write(`  Links between ${title} (${adapter.type}):\n\n${describeLinks(links, pair, { cmdArgs, cliHints })}`);
    return { ok: true, links };
  } catch (err) {
    stream.write(formatReadFailure(sourceKey, err, 'for links'));
    return { ok: false };
  }
}

/** Reads the pair again, so success is what the tracker shows and not what it answered. */
async function reportOutcome(adapter, pair, link, result, stream, context) {
  // `partial` means the link went but the ticket it had closed was not reopened.
  if (result.partial) {
    stream.write(`  ⚠ ${sanitizeUntrustedText(result.partial)}\n  ${reopenLine(pair[0], context)}\n`);
    return { ok: false, reason: 'partial' };
  }
  const sentence = sanitizeUntrustedText(link.sentence);
  // Said first: the ticket was reopened whatever the read-back shows.
  if (result.reopened) stream.write(`  Reopened ${pair[0]}.\n`);
  let after;
  try {
    after = await adapter.listLinks(...pair);
  } catch (err) {
    stream.write(`  Removal of "${sentence}" was accepted, but could not verify it (${errorText(err)}). Check the tracker.\n`);
    return { ok: false, reason: 'unverified' };
  }
  if (after.links.some(other => other.id === link.id && other.forward === link.forward)) {
    stream.write(`  The tracker accepted the removal but "${sentence}" is still there. Check the tracker.\n`);
    return { ok: false, reason: 'still-linked' };
  }
  const s = createStyler({ isTTY: stream.isTTY });
  stream.write(`  ${s.green('✔')} Removed: ${sentence}.\n`);
  return { ok: true };
}

/**
 * Removes one link. Requires both --type and --confirm.
 *
 * @param {string[]} cmdArgs - [sourceKey, targetKey, '--type=...', '--confirm']
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function runTicketUnlink(cmdArgs, {
  configDir = DEFAULT_CONFIG_DIR,
  stream = process.stderr,
  isLicensedFn = isLicensed,
  resolveConnectionFn = resolveConnection,
  resolveAdapterFn = resolveAdapter,
  claimActionFn = claimAction,
  releaseActionFn = releaseAction,
  logActionFn = logAction,
  actor = os.userInfo().username,
  cliHints = true,
} = {}) {
  if (!requireLicense(isLicensedFn, configDir, 'ticketlens unlink', stream)) return { ok: false };
  const pair = parsePair(cmdArgs, stream);
  if (!pair) return { ok: false };
  const [sourceKey, targetKey] = pair;

  const type = parseFlag(cmdArgs, 'type');
  if (!type) {
    stream.write(USAGE);
    return { ok: false };
  }
  if (!cmdArgs.includes('--confirm')) {
    const flag = cliHints ? '--confirm' : 'confirm: true';
    stream.write(`  Refusing to remove the "${sanitizeUntrustedText(type)}" link from ${sourceKey} to ${targetKey} without ${flag}. List the links first, then add ${flag}.\n`);
    return { ok: false };
  }

  const cooldownKey = `${sourceKey}:${targetKey}:${type.toLowerCase()}`;
  const claim = safeClaim(claimActionFn, cooldownKey, 'unlink', configDir);
  if (!claim.claimed) {
    stream.write(claim.lockError
      ? `  Nothing removed — could not take the cooldown lock (${claim.lockError}). Safe to retry.\n`
      : `  Skipped — the same unlink just ran. Retry in ${Math.ceil(claim.remainingMs / 1000)}s.\n`);
    return { ok: false };
  }
  const giveUp = (result = { ok: false }) => {
    safeRelease(releaseActionFn, cooldownKey, 'unlink', configDir);
    return result;
  };

  const resolved = resolveTicketAdapter(sourceKey, cmdArgs, { configDir, resolveConnectionFn, resolveAdapterFn, stream });
  if (!resolved) return giveUp();
  const { adapter } = resolved;

  let listed;
  try {
    listed = await adapter.listLinks(sourceKey, targetKey);
  } catch (err) {
    stream.write(formatReadFailure(sourceKey, err, 'for links'));
    return giveUp();
  }
  const picked = pickLink(listed.links, type);
  if (!picked.link) {
    stream.write(refusalText(picked, { type, pair, ...listed, context: { cmdArgs, cliHints } }));
    return giveUp({ ok: false, reason: picked.reason });
  }

  const { link } = picked;
  let result;
  try {
    result = await adapter.removeLink(sourceKey, targetKey, link);
  } catch (err) {
    stream.write(formatWriteFailure(sourceKey, err));
    const lostReply = ['network-or-timeout', 'server-error'].includes(classifyWriteFailure(err).kind);
    // A lost reply leaves the removal unknown: the link, and the way to retry, may both be gone.
    if (link.reopen && lostReply) {
      stream.write(`  If the link is gone, ${sourceKey} may still be closed. ${reopenLine(sourceKey, { cmdArgs, cliHints })}\n`);
    }
    return giveUp();
  }
  try {
    logActionFn({ ticketKey: sourceKey, action: 'unlink', actor, tracker: adapter.type, detail: { targetKey, type: link.type, linkId: link.id } }, { configDir });
  } catch (err) {
    // The link is already gone: say so about the log, and still verify the removal.
    stream.write(`  ⚠ Could not write the audit log: ${errorText(err)}\n`);
  }
  // The pair can be linked again at once; `link`'s debounce was for the link that is now gone.
  safeRelease(releaseActionFn, `${sourceKey}:${targetKey}`, 'link', configDir);
  safeRelease(releaseActionFn, `${targetKey}:${sourceKey}`, 'link', configDir);
  return reportOutcome(adapter, pair, link, result, stream, { cmdArgs, cliHints });
}

/**
 * The CLI entry. `--type` or `--confirm` means a removal was meant, so a form
 * that cannot be read is a usage error and never a silent listing.
 */
export function runUnlinkCommand(cmdArgs, options) {
  const removing = cmdArgs.some(a => a === '--confirm' || a === '--type' || a.startsWith('--type='));
  return removing ? runTicketUnlink(cmdArgs, options) : runTicketUnlinkList(cmdArgs, options);
}
