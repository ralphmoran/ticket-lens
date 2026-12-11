import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// This module's own resolved path, excluded from the scan. A parameter of
// scanForLeaks (not hardcoded) so tests can verify the exclusion is
// path-exact, not a basename match that could skip an unrelated shipped file.
const SELF_PATH = resolve(fileURLToPath(import.meta.url));

// Files npm ships in every tarball regardless of package.json's `files`
// list (npm always includes these three, unconditionally).
export const ALWAYS_SHIPPED = ['package.json', 'README.md', 'LICENSE'];

// Banned terms are joined from fragments at load time so this source file
// never contains one verbatim. The resulting regex source and flags are
// identical to a literal pattern, so violation text is unchanged.
const term = (...fragments) => fragments.join('');

export const BANNED_PATTERNS = [
  // Not an English word — safe to match bare, without requiring the "-NNNN" suffix.
  { name: 'pilot-client ticket prefix', pattern: new RegExp(`\\b${term('EC', 'NT')}\\b`, 'i') },
  // The gateway name is an ordinary English word; only match the ticket-key shape to avoid false positives.
  { name: 'pilot-client gateway ticket prefix', pattern: new RegExp(`\\b${term('AS', 'AP')}-\\d+\\b`, 'i') },
  { name: 'pilot-client wrapper command name', pattern: new RegExp(term('adv', 'ent', '-ticket'), 'i') },
  // Case-sensitive: the capitalized proper noun (the employer) vs. the lowercase
  // ordinary word (e.g. "the <word> of AI-assisted development").
  { name: 'employer name', pattern: new RegExp(`\\b${term('Adv', 'ent')}\\b`) },
];

function isDirEntry(absPath, entry) {
  return entry.endsWith('/') || statSync(absPath).isDirectory();
}

function collectFiles(root, entry) {
  const absPath = join(root, entry);
  if (!existsSync(absPath)) return [];
  if (!isDirEntry(absPath, entry)) return [absPath];

  const files = [];
  const walk = (dir) => {
    for (const dirent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, dirent.name);
      if (dirent.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(absPath);
  return files;
}

function findViolations(root, absPath) {
  const relPath = relative(root, absPath);
  let content;
  try {
    content = readFileSync(absPath, 'utf8');
  } catch (err) {
    return [`${relPath} — could not read file to scan for leaks: ${err.message}`];
  }

  const violations = [];
  content.split('\n').forEach((line, index) => {
    for (const { name, pattern } of BANNED_PATTERNS) {
      if (pattern.test(line)) {
        violations.push(`${relPath}:${index + 1} — ${name} (matched ${pattern})`);
      }
    }
  });

  return violations;
}

/**
 * Scans every file npm actually ships — package.json's `files` list plus
 * the README/LICENSE/package.json npm always includes regardless of `files`
 * — for employer/pilot-client identifying patterns.
 * @param {string} root  absolute path to the package root
 * @param {string[]} filesList  package.json's `files` array
 * @param {string} [selfPath]  path to exclude from the scan (defaults to this module's own path)
 * @returns {string[]} violation descriptions ("path:line — name (matched /re/)"), empty if clean
 */
export function scanForLeaks(root, filesList, selfPath = SELF_PATH) {
  const entries = [...new Set([...filesList, ...ALWAYS_SHIPPED])];

  return entries
    .flatMap(entry => collectFiles(root, entry))
    .filter(absPath => resolve(absPath) !== resolve(selfPath))
    .flatMap(absPath => findViolations(root, absPath));
}
