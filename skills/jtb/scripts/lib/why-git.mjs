/**
 * The git side of `ticketlens why`. Failures throw: an empty result would read as
 * "no history", which is a different answer from "git could not tell".
 */

import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { detectBase } from './branch-scanner.mjs';
import { runGit } from './git-exec.mjs';
import { singleLine } from './ticket-brief-fields.mjs';

// Node's default buffer is 1 MiB; porcelain blame of a large file passes it.
const BLAME_OPTS = { encoding: 'utf8', timeout: 30_000, maxBuffer: 32 * 1024 * 1024 };
const LINE_RANGE_RE = /^([1-9]\d*)(?:-([1-9]\d*))?$/;
const LINE_SUFFIX_RE = /^(.+):(\d+(?:-\d+)?)$/;
const UNCOMMITTED_RE = /^0+$/;
const HEADER_RE = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ \d+/;
// The branch a merge landed on says nothing about the commits it brought in.
const INTO_SUFFIX_RE = / into \S+$/;
const MAX_MERGES_SCANNED = 20;
const MAX_MERGES_NAMED = 3;

// The inspected repository's config is untrusted, and some settings name programs.
const SAFE_CONFIG = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'safe.bareRepository=explicit',
  // A repository mailmap may point at any file, and blame prints what it maps to.
  '-c', 'mailmap.file=', '-c', 'mailmap.blob='];
const FILTER_KEY_RE = /^filter\.([\s\S]*)\.(?:clean|process|required)$/;
const REPO_SCOPES = new Set(['local', 'worktree']);

// No transport at all: in a partial clone, git would otherwise fetch through repo-named commands.
function isRunnable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

// A bare name is looked up in the working directory on Windows, and through relative PATH
// entries anywhere. Both can be inside the repository being read, as can a package's bin folder.
const PROJECT_BIN_RE = /[\\/]node_modules[\\/]\.bin[\\/]*$/;
const trustedPathDirs = () => (process.env.PATH ?? '').split(delimiter)
  .filter(dir => isAbsolute(dir) && !PROJECT_BIN_RE.test(dir));

function installedGit() {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  const found = trustedPathDirs().map(dir => join(dir, name)).find(isRunnable);
  if (!found) throw new Error('git was not found in any absolute PATH directory.');
  return found;
}

// git starts its own programs (filters, for one) through PATH, so it gets the same short list.
function childEnv() {
  // Windows spells the variable `Path`; a second spelling would not replace it.
  const key = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...process.env, [key]: trustedPathDirs().join(delimiter), GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' };
}

/** Wraps a spawn so git reads a repository without running anything that repository names. */
export const guard = (execFn) => (cmd, args, opts) =>
  execFn(cmd === 'git' ? installedGit() : cmd, [...SAFE_CONFIG, ...args], { ...opts, env: childEnv() });

/** Switches off filter drivers the repository itself defines; the user's own stay on. */
function repoFilterOverrides(git, cwd) {
  // Every key, matched here: git's own regex skips names that are not valid in its locale.
  const result = git('git', ['config', '--show-scope', '--null', '--name-only', '--list'], { ...BLAME_OPTS, cwd });
  if (result.error || result.status !== 0) {
    throw new Error('Could not check the repository for filter programs (git 2.26 or newer is required).');
  }
  const fields = result.stdout.split('\0');
  const drivers = new Set();
  const extra = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (!REPO_SCOPES.has(fields[i])) continue;
    // git-lfs runs these from its own global filter, so switching off repo filters misses them.
    const key = fields[i + 1].toLowerCase();
    // An empty value puts git-lfs back on its default, inside the repository's own folder.
    if (key === 'lfs.storage') extra.push('-c', 'lfs.storage=');
    if (key.startsWith('lfs.extension.')) {
      throw new Error('Refusing a repository that defines a Git LFS extension: it names a program to run.');
    }
    const name = fields[i + 1].match(FILTER_KEY_RE)?.[1];
    // The empty name is a real driver too, so test for a match, not for a truthy name.
    if (typeof name === 'string') drivers.add(name);
  }
  return [...extra, ...[...drivers].flatMap((name) => {
    // `-c` splits at the first "=", and bytes that are not UTF-8 cannot be passed back.
    if (name.includes('=') || name.includes('\uFFFD')) {
      throw new Error(`Repository filter "${singleLine(name, 60)}" cannot be disabled safely.`);
    }
    return ['-c', `filter.${name}.clean=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`];
  })];
}

/**
 * Git discovers a repository by walking up, and a bare layout needs no `.git` name, so one can
 * be committed inside another with its own config. `safe.bareRepository` covers git 2.38+ only.
 */
function refusePlantedRepo(dir) {
  for (let at = dir; ; at = dirname(at)) {
    const has = (name) => existsSync(join(at, name));
    if (has('.git')) return;
    // git accepts a HEAD symlink that points nowhere on disk, so look at the link itself.
    const hasHead = lstatSync(join(at, 'HEAD'), { throwIfNoEntry: false }) !== undefined;
    if (hasHead && (has('commondir') || (has('objects') && has('refs')))) {
      throw new Error(`Refusing a repository planted without a .git directory: ${singleLine(at, 200)}`);
    }
    if (dirname(at) === at) return;
  }
}

// Many of git's messages quote a file the repository chooses, so only these are relayed.
const RELAYED_FAILURES_RE = /^fatal: (no such path .+ in \S+|file .+ has only \d+ lines?|transport '[a-z+-]+' not allowed|could not fetch [0-9a-f]+ from promisor remote)$/;
// Only the object name: the path that follows is the repository's own choice.
const MISSING_BLOB_RE = /^fatal: (Cannot read blob [0-9a-f]+) for path /;

function blameFailure({ error, stderr, status }, file) {
  if (error) return singleLine(error.message, 300);
  // git repeats the file name, and one holding a line break could forge any line here.
  const lines = /[\x00-\x1f]/.test(file) ? [] : String(stderr ?? '').split('\n');
  const known = lines.map(line => RELAYED_FAILURES_RE.exec(line) ?? MISSING_BLOB_RE.exec(line)).find(Boolean);
  if (known) return singleLine(known[1], 300);
  if (lines.some(line => /^fatal: invalid object name/.test(line))) return 'blame.ignoreRevsFile is not a list of revisions';
  return `exit ${status}. Run git blame on the file to see why.`;
}

function parseRange(value) {
  const m = String(value).match(LINE_RANGE_RE);
  const start = Number(m?.[1]);
  const end = Number(m?.[2] ?? m?.[1]);
  if (!m || end < start) throw new Error(`Invalid line range "${singleLine(value, 40)}". Use N or N-M.`);
  return { start, end };
}

/** Splits `file[:N[-M]]`. A file that exists under the whole spec wins over the suffix. */
export function parseTarget(spec, { cwd = process.cwd(), lines } = {}) {
  let file = spec;
  let range = lines;
  if (!existsSync(resolve(cwd, spec))) {
    const suffix = spec.match(LINE_SUFFIX_RE);
    if (suffix) {
      if (lines !== undefined) throw new Error('Give the line range once: as file:N-M or as lines.');
      [, file, range] = suffix;
    }
  }
  const absolute = resolve(cwd, file);
  if (!existsSync(absolute)) throw new Error(`File not found: ${singleLine(file, 200)}`);
  if (!statSync(absolute).isFile()) throw new Error(`Not a file: ${singleLine(file, 200)}`);
  return { file: realpathSync(absolute), ...(range === undefined ? {} : parseRange(range)) };
}

function parseBlame(porcelain) {
  const commits = new Map();
  let uncommitted = 0;
  let current = null;
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('\t')) continue;
    const header = line.match(HEADER_RE);
    if (header) {
      const sha = header[1];
      if (UNCOMMITTED_RE.test(sha)) {
        uncommitted++;
        current = null;
        continue;
      }
      current = commits.get(sha) ?? { sha, lines: 0 };
      current.lines++;
      commits.set(sha, current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('author ')) current.author = line.slice(7);
    else if (line.startsWith('author-time ')) current.time = Number(line.slice(12));
    else if (line.startsWith('summary ')) current.summary = line.slice(8);
  }
  // Most lines first: that is the commit which best explains the range.
  const ranked = [...commits.values()].sort((a, b) => b.lines - a.lines || b.time - a.time);
  return { commits: ranked, uncommitted };
}

/**
 * @param {{ file: string, start?: number, end?: number }} target from parseTarget
 * @returns {{ root: string, path: string, commits: object[], uncommitted: number, shallow: boolean }}
 */
export function blameTarget({ file, start, end }, { execFn = spawnSync } = {}) {
  const git = guard(execFn);
  const dir = dirname(file);
  refusePlantedRepo(dir);
  // Looked up here too, so a missing git is not reported as a missing repository.
  installedGit();
  const root = runGit(git, ['rev-parse', '--show-toplevel'], dir)?.trim();
  if (!root) throw new Error(`Not a git repository: ${dir}`);

  const args = [
    ...repoFilterOverrides(git, dir),
    'blame', '--porcelain', '-w', '-M', '-C', '--no-textconv',
    ...(start ? ['-L', `${start},${end}`] : []),
    '--', basename(file),
  ];
  const result = git('git', args, { ...BLAME_OPTS, cwd: dir });
  if (result.error || result.status !== 0) {
    // git's own message for a partial clone that needs objects it may not fetch here.
    const hint = /not allowed|promisor|Cannot read blob/i.test(result.stderr ?? '') ? ' (`why` never fetches: fetch the missing objects first)' : '';
    throw new Error(`git blame failed: ${blameFailure(result, file)}${hint}`);
  }

  return {
    root,
    path: relative(root, file),
    ...parseBlame(result.stdout),
    shallow: runGit(git, ['rev-parse', '--is-shallow-repository'], dir)?.trim() === 'true',
  };
}

/** @returns {Map<string, string>} full commit message per sha */
export function readMessages(shas, cwd, { execFn = spawnSync } = {}) {
  const messages = new Map();
  if (shas.length === 0) return messages;
  const wide = (cmd, args, opts) => execFn(cmd, args, { ...opts, maxBuffer: BLAME_OPTS.maxBuffer });
  const out = runGit(guard(wide), ['log', '--no-show-signature', '--no-walk=unsorted', '-z', '--format=%H%n%B', ...shas, '--'], cwd);
  if (out === null) throw new Error('git log failed while reading commit messages.');
  for (const record of out.split('\0')) {
    const newline = record.indexOf('\n');
    if (newline > 0) messages.set(record.slice(0, newline), record.slice(newline + 1));
  }
  return messages;
}

// Exit 1 means "not an ancestor". Any other failure is unknown, and must not attribute.
const isNotAncestor = (git, sha, of, cwd) =>
  git('git', ['merge-base', '--is-ancestor', sha, of], { ...BLAME_OPTS, cwd }).status === 1;

/** Subjects of the merges that brought `sha` in, innermost first; stops when the caller does. */
export function* mergeSubjects(sha, cwd, { execFn = spawnSync } = {}) {
  const git = guard(execFn);
  const out = runGit(git, ['log', '--no-show-signature', '--ancestry-path', '--merges', '--topo-order', '--reverse', '--format=%H %s', `${sha}..HEAD`, '--'], cwd);
  let named = 0;
  for (const line of (out ?? '').split('\n').filter(Boolean).slice(0, MAX_MERGES_SCANNED)) {
    const space = line.indexOf(' ');
    // Already on the merge's first parent means this merge brought something else.
    if (!isNotAncestor(git, sha, `${line.slice(0, space)}^1`, cwd)) continue;
    yield line.slice(space + 1).replace(INTO_SUFFIX_RE, '');
    if (++named === MAX_MERGES_NAMED) return;
  }
}

/**
 * Answers with the checked-out branch name, but only for a commit the base branch does not have
 * yet. Base and branch are the same for every commit, so they are looked up once, when first needed.
 */
export function unmergedBranchFinder(cwd, { execFn = spawnSync } = {}) {
  const git = guard(execFn);
  let refs;
  return (sha) => {
    refs ??= { base: detectBase(git, cwd), branch: runGit(git, ['rev-parse', '--abbrev-ref', 'HEAD'], cwd)?.trim() };
    const { base, branch } = refs;
    if (!base || !branch || branch === 'HEAD' || !isNotAncestor(git, sha, base, cwd)) return null;
    return branch;
  };
}
