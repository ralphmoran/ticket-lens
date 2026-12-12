#!/usr/bin/env node
/**
 * Pack and publish ticketlens to npm.
 *
 * Swaps DEFAULT_API_BASE to the production URL and turns the offline-dev license
 * switch off (SKIP_LICENSE_ALLOWED), runs npm pack, reverts both source files
 * (always — on success, failure, process.exit and Ctrl-C), checks the packed
 * bytes, then publishes the tarball.
 * Source code always stays at the local dev values; only the tarball gets prod.
 *
 * Usage:
 *   node scripts/publish.mjs                         # --tag beta, prod URL default
 *   node scripts/publish.mjs --tag=latest            # only when hosting is live
 *   node scripts/publish.mjs --prod-url=https://...  # override prod URL
 *   node scripts/publish.mjs --dry-run               # pack to a temp dir, check, never publish
 */

import { readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  checkApiBase, checkForLeaks, checkPublishArgs, checkPublishFlags, checkSkipLicenseOff,
  checkSourcesAreDev, checkTrustAnchors, parsePublishArgs, runChecks, swapConst,
} from './preflight.mjs';

const __dir  = dirname(fileURLToPath(import.meta.url));
const ROOT   = resolve(__dir, '..');
const LIB_REL     = 'skills/jtb/scripts/lib';
const API_UTILS   = join(ROOT, LIB_REL, 'api-utils.mjs');
const LICENSE_LIB = join(ROOT, LIB_REL, 'license.mjs');
const TOKEN_LIB   = join(ROOT, LIB_REL, 'license-token.mjs');
const PROD_URL    = 'https://api.ticketlens.app';

const args    = process.argv.slice(2);
runChecks([checkPublishFlags(args)], '[publish] Flags:');
const parsed  = parsePublishArgs(args);
const tag     = parsed.tag ?? 'beta';
const prodUrl = parsed.prodUrl ?? PROD_URL;
const dryRun  = parsed.dryRun;

// Sources are restored, and temp files removed, on every way out of this process:
// normal end, a failed check calling process.exit, a throw, or Ctrl-C.
const originalApi     = readFileSync(API_UTILS, 'utf8');
const originalLicense = readFileSync(LICENSE_LIB, 'utf8');
const originals = [[API_UTILS, originalApi], [LICENSE_LIB, originalLicense]];
const tempPaths = [];
let reverted = true;

function revertSources() {
  if (reverted) return;
  reverted = true;
  for (const [file, text] of originals) {
    try { writeFileSync(file, text, 'utf8'); }
    catch (err) { process.stderr.write(`[publish] WARNING: could not restore ${file}: ${err.message}\n`); }
  }
}

process.on('exit', () => {
  revertSources();
  for (const p of tempPaths) {
    try { rmSync(p, { recursive: true, force: true }); }
    catch (err) { process.stderr.write(`[publish] WARNING: could not remove ${p}: ${err.message}\n`); }
  }
});

// npm runs below are awaited, never blocking, so these handlers can fire mid-pack and
// mid-publish. They stop the running npm child, then exit, so a signal aborts the run
// instead of letting it carry on to publish. The exit handler above restores sources.
let activeChild = null;
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGQUIT', 131]]) {
  process.on(sig, () => { activeChild?.kill('SIGTERM'); process.exit(code); });
}

const execFileAsync = promisify(execFile);

function runInherit(cmd, cmdArgs, opts) {
  return new Promise((resolveRun, rejectRun) => {
    activeChild = spawn(cmd, cmdArgs, { ...opts, stdio: 'inherit' });
    activeChild
      .on('error', rejectRun)
      .on('exit', (code) => (code === 0 ? resolveRun() : rejectRun(new Error(`${cmd} exited with ${code}`))));
  });
}

// `npm publish <tarball-file>` (below) does NOT trigger npm's `prepublishOnly`
// lifecycle hook — that only fires when npm packs a directory itself, not
// when handed an already-built tarball. So these checks are run directly
// here, not left to package.json's `prepublishOnly` script, which would
// silently never execute during a real publish:beta/publish:latest run.
// checkApiBase validates `prodUrl` (the value about to be swapped in and
// shipped), not the on-disk source — the source is *supposed* to stay local.
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
runChecks([checkPublishArgs(tag, prodUrl), checkSourcesAreDev(originalLicense, originalApi, prodUrl)], '[publish] Arguments:');

// swapConst throws when a constant is missing or ambiguous, so a rename can never ship unswapped.
const swappedApi     = swapConst(originalApi, 'DEFAULT_API_BASE', `'${prodUrl}'`);
const swappedLicense = swapConst(originalLicense, 'SKIP_LICENSE_ALLOWED', 'false');

runChecks([
  checkApiBase(prodUrl, tag),
  checkSkipLicenseOff(swappedLicense),
  checkTrustAnchors(readFileSync(TOKEN_LIB, 'utf8')),
  checkForLeaks(ROOT, pkg.files),
], '[publish] Preflight:');

// Always pack into a private temp dir, never the repo root: nothing else can touch the tarball.
const packDir = mkdtempSync(join(tmpdir(), 'tl-publish-pack-'));
tempPaths.push(packDir);

let tarball;
try {
  log(`Swapping DEFAULT_API_BASE → ${prodUrl}; SKIP_LICENSE_ALLOWED → false`);
  reverted = false;
  writeFileSync(API_UTILS, swappedApi, 'utf8');
  writeFileSync(LICENSE_LIB, swappedLicense, 'utf8');

  log('Running npm pack...');
  const packing = execFileAsync('npm', ['pack', '--json', '--pack-destination', packDir], { cwd: ROOT });
  activeChild = packing.child;
  const { stdout } = await packing;
  const info = JSON.parse(stdout.trim());
  const name = Array.isArray(info) ? info[0]?.filename : info?.filename;
  if (!name) throw new Error('npm pack did not return a filename');
  tarball = join(packDir, name);
  log(`Packed: ${tarball}`);
} finally {
  log('Reverting DEFAULT_API_BASE and SKIP_LICENSE_ALLOWED → local dev values');
  revertSources();
}

// Check the bytes that will ship, not the strings we meant to write.
const unpackDir = mkdtempSync(join(tmpdir(), 'tl-publish-unpack-'));
tempPaths.push(unpackDir);
execFileSync('tar', ['-xzf', tarball, '-C', unpackDir, `package/${LIB_REL}`]);
const packedLib     = join(unpackDir, 'package', LIB_REL);
const packedLicense = readFileSync(join(packedLib, 'license.mjs'), 'utf8');
const packedBase    = (await import(pathToFileURL(join(packedLib, 'api-utils.mjs')).href)).DEFAULT_API_BASE;
const packedModule  = await import(pathToFileURL(join(packedLib, 'license.mjs')).href);
const switchOff     = packedModule.skipLicenseActive({ TICKETLENS_SKIP_LICENSE: 'true' }) === false;
const baseMatches   = packedBase === prodUrl;

runChecks([
  checkSkipLicenseOff(packedLicense),
  checkTrustAnchors(readFileSync(join(packedLib, 'license-token.mjs'), 'utf8')),
  { ok: switchOff, reason: switchOff
      ? 'packed license module ignores the offline-dev switch'
      : 'packed license module still honours the offline-dev switch' },
  { ok: baseMatches, reason: baseMatches
      ? `packed DEFAULT_API_BASE is ${prodUrl}`
      : `packed DEFAULT_API_BASE is ${packedBase ?? '(unreadable)'}, expected ${prodUrl}` },
], '[publish] Packed build:');

if (dryRun) {
  log('Dry run — nothing published.');
} else {
  log(`Publishing ${tarball} --tag ${tag}...`);
  await runInherit('npm', ['publish', tarball, '--tag', tag], { cwd: ROOT });
  log(`Done — ticketlens published with tag: ${tag}`);
}

function log(msg) {
  process.stdout.write(`[publish] ${msg}\n`);
}
