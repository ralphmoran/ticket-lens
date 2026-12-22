/** Real throwaway git repos: blame behaviour cannot be proven against a mocked git. */
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function makeRepo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tl-why-repo-')));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Dev One', '-c', 'user.email=dev.one@example.test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');

  return {
    dir,
    git,
    /** Writes `content` to `file` and commits it; returns the new sha. */
    commit(file, content, message) {
      writeFileSync(join(dir, file), content);
      git('add', '--', file);
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD').trim();
    },
    merge(branch, message) { git('merge', '-q', '--no-ff', branch, '-m', message); },
    remove() { rmSync(dir, { recursive: true, force: true }); },
  };
}
