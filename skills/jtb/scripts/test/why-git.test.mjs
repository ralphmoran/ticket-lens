import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync, rmSync, mkdtempSync, mkdirSync, cpSync, appendFileSync, symlinkSync, readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseTarget, blameTarget, readMessages, mergeSubjects, unmergedBranchFinder } from '../lib/why-git.mjs';
import { makeRepo } from './helpers/git-repo.mjs';

let repo;
beforeEach(() => { repo = makeRepo(); });
afterEach(() => { repo.remove(); });

const merges = (sha) => [...mergeSubjects(sha, repo.dir)];
const blame = (spec, lines) => blameTarget(parseTarget(spec, { lines, cwd: repo.dir }));

describe('parseTarget', () => {
  it('reads file, file:N and file:N-M', () => {
    repo.commit('a.txt', 'a\nb\n', 'init');
    assert.deepEqual(pick(parseTarget('a.txt', { cwd: repo.dir })), [undefined, undefined]);
    assert.deepEqual(pick(parseTarget('a.txt:2', { cwd: repo.dir })), [2, 2]);
    assert.deepEqual(pick(parseTarget('a.txt:1-2', { cwd: repo.dir })), [1, 2]);
    assert.deepEqual(pick(parseTarget('a.txt', { cwd: repo.dir, lines: '1-2' })), [1, 2]);
  });

  it('an existing file wins over a line suffix', () => {
    repo.commit('a:2', 'x\n', 'init');
    assert.equal(parseTarget('a:2', { cwd: repo.dir }).start, undefined);
  });

  it('rejects regex ranges, zero, reversed ranges, missing files and directories', () => {
    repo.commit('a.txt', 'a\nb\n', 'init');
    for (const lines of ['/a/', ':main', '0', '2-1', '1,2', '-1']) {
      assert.throws(() => parseTarget('a.txt', { cwd: repo.dir, lines }), /Invalid line range/, lines);
    }
    assert.throws(() => parseTarget('a.txt:1', { cwd: repo.dir, lines: '2' }), /once/);
    assert.throws(() => parseTarget('nope.txt', { cwd: repo.dir }), /File not found/);
    assert.throws(() => parseTarget('.', { cwd: repo.dir }), /Not a file/);
  });
});

function pick(t) { return [t.start, t.end]; }

describe('blameTarget', () => {
  it('counts lines per commit and reports uncommitted lines separately', () => {
    const first = repo.commit('a.txt', 'a\nb\nc\n', 'ABC-1 init');
    const second = repo.commit('a.txt', 'a\nB\nc\n', 'ABC-2 change b');
    writeFileSync(join(repo.dir, 'a.txt'), 'a\nB\nc\nnew\n');
    const result = blame('a.txt');
    assert.deepEqual(result.commits.map(c => [c.sha, c.lines, c.summary, c.author]),
      [[first, 2, 'ABC-1 init', 'Dev One'], [second, 1, 'ABC-2 change b', 'Dev One']]);
    assert.equal(result.uncommitted, 1);
    assert.equal(result.path, 'a.txt');
    assert.equal(result.shallow, false);
  });

  it('a flag-shaped file name is a path, never a git option', () => {
    repo.commit('--output=pwned', 'x\n', 'init');
    assert.equal(blame('--output=pwned').commits.length, 1);
    assert.equal(existsSync(join(repo.dir, 'pwned')), false);
  });

  it('never runs a repo textconv driver', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('.gitattributes', '*.txt diff=evil\n', 'attrs');
    repo.commit('a.txt', 'a\n', 'init');
    repo.git('config', 'diff.evil.textconv', `sh -c 'touch "${marker}"; cat "$0"'`);
    blame('a.txt');
    assert.equal(existsSync(marker), false);
  });

  it('never runs a program named by the inspected repository', () => {
    const marker = join(repo.dir, 'ran');
    const evil = `sh -c 'touch "${marker}"; cat'`;
    repo.commit('.gitattributes', '*.txt filter=evil\n*.md filter=slow\n', 'attrs');
    repo.commit('a.txt', 'a\n', 'init');
    repo.commit('b.md', 'b\n', 'docs');
    repo.git('config', 'filter.evil.clean', evil);
    repo.git('config', 'filter.evil.required', 'true');
    repo.git('config', 'filter.slow.process', evil);
    repo.git('config', 'log.showSignature', 'true');
    repo.git('config', 'gpg.program', join(repo.dir, 'gpg.sh'));
    writeFileSync(join(repo.dir, 'gpg.sh'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    // Changed stat data makes git re-read the working file through its filters.
    writeFileSync(join(repo.dir, 'a.txt'), 'a\nmore\n');
    writeFileSync(join(repo.dir, 'b.md'), 'b\nmore\n');
    const [sha] = blame('a.txt').commits.map(c => c.sha);
    blame('b.md');
    readMessages([sha], repo.dir);
    assert.equal(existsSync(marker), false);
  });

  it('never fetches: a partial clone with missing blobs says so', () => {
    repo.commit('a.txt', 'a\n', 'one');
    repo.commit('a.txt', 'b\n', 'two');
    repo.git('config', 'uploadpack.allowFilter', 'true');
    const clone = mkdtempSync(join(tmpdir(), 'tl-why-partial-'));
    try {
      execFileSync('git', ['clone', '-q', '--filter=blob:none', `file://${repo.dir}`, clone], { stdio: 'ignore' });
      // Listing missing objects fetches none, so the list before and after must match.
      const missing = () => execFileSync('git', ['-C', clone, 'rev-list', '--objects', '--all', '--missing=print'], { encoding: 'utf8' })
        .split('\n').filter(line => line.startsWith('?')).sort();
      const before = missing();
      assert.ok(before.length > 0);
      assert.throws(() => blameTarget(parseTarget('a.txt', { cwd: clone })), /never fetches/);
      assert.deepEqual(missing(), before);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });

  it('refuses a repository planted inside another, whatever the git version', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('a.txt', 'a\n', 'init');
    const planted = join(repo.dir, 'vendor');
    mkdirSync(join(planted, 'wt'), { recursive: true });
    // A committable bare layout: no `.git` name anywhere, with a config that runs a filter.
    for (const entry of ['HEAD', 'objects', 'refs']) cpSync(join(repo.dir, '.git', entry), join(planted, entry), { recursive: true });
    writeFileSync(join(planted, 'config'), `[core]\n\tbare = false\n\tworktree = wt\n[filter "x"]\n\tclean = "touch '${marker}'; cat"\n`);
    writeFileSync(join(planted, 'wt', '.gitattributes'), '* filter=x\n');
    writeFileSync(join(planted, 'wt', 'a.txt'), 'changed\n');
    assert.throws(() => blameTarget(parseTarget('vendor/wt/a.txt', { cwd: repo.dir })), /repository planted/);
    assert.equal(existsSync(marker), false);
  });

  it('never runs a partial clone\'s upload-pack command', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('a.txt', 'a\n', 'one');
    repo.commit('a.txt', 'b\n', 'two');
    repo.git('config', 'uploadpack.allowFilter', 'true');
    const clone = mkdtempSync(join(tmpdir(), 'tl-why-poison-'));
    try {
      execFileSync('git', ['clone', '-q', '--filter=blob:none', `file://${repo.dir}`, clone], { stdio: 'ignore' });
      execFileSync('git', ['config', 'remote.origin.uploadpack', `touch '${marker}'; git-upload-pack`], { cwd: clone });
      assert.throws(() => blameTarget(parseTarget('a.txt', { cwd: clone })), /git blame failed/);
      assert.equal(existsSync(marker), false);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });

  it('never relays the contents of a file named as ignore-revs', () => {
    repo.commit('a.txt', 'a\n', 'init');
    writeFileSync(join(repo.dir, 'netrc'), 'machine h login u password HUNTER2SECRET\n');
    repo.git('config', 'blame.ignoreRevsFile', join(repo.dir, 'netrc'));
    assert.throws(() => blame('a.txt'), (err) => /ignoreRevsFile/.test(err.message) && !/HUNTER2SECRET/.test(err.message));
  });

  it('reads a commit message larger than a megabyte', () => {
    const file = join(repo.dir, 'msg');
    writeFileSync(join(repo.dir, 'a.txt'), 'a\n');
    writeFileSync(file, `subject\n\n${'x'.repeat(1_200_000)}\n`);
    repo.git('add', 'a.txt');
    repo.git('commit', '-q', '-F', file);
    const sha = repo.git('rev-parse', 'HEAD').trim();
    assert.ok(readMessages([sha], repo.dir).get(sha).length > 1_000_000);
  });

  it('refuses a filter whose name cannot be passed back to git', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('a.txt', 'a\n', 'init');
    const name = Buffer.from([0xff]);
    appendFileSync(join(repo.dir, '.git', 'config'), Buffer.concat([Buffer.from('[filter "'), name, Buffer.from(`"]\n\tclean = "touch '${marker}'; cat"\n`)]));
    writeFileSync(join(repo.dir, '.gitattributes'), Buffer.concat([Buffer.from('*.txt filter='), name, Buffer.from('\n')]));
    writeFileSync(join(repo.dir, 'a.txt'), 'a\nmore\n');
    assert.throws(() => blame('a.txt'), /cannot be disabled safely/);
    assert.equal(existsSync(marker), false);
  });

  it('switches off a filter with an empty name', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('.gitattributes', '*.txt filter=\n', 'attrs');
    repo.commit('a.txt', 'a\n', 'init');
    appendFileSync(join(repo.dir, '.git', 'config'), `[filter ""]\n\tclean = "touch '${marker}'; cat"\n`);
    writeFileSync(join(repo.dir, 'a.txt'), 'a\nmore\n');
    blame('a.txt');
    assert.equal(existsSync(marker), false);
  });

  it('never relays a fatal line that quotes a repository file', () => {
    repo.commit('a.txt', 'a\n', 'init');
    writeFileSync(join(repo.dir, 'netrc'), 'machine h login u password HUNTER2!SECRET\n');
    for (const name of ['shallow', 'packed-refs']) {
      const link = join(repo.dir, '.git', name);
      symlinkSync(join(repo.dir, 'netrc'), link);
      try {
        const target = { file: join(repo.dir, 'a.txt') };
        assert.throws(() => blameTarget(target), (err) => !/HUNTER2/.test(err.message), name);
      } finally {
        rmSync(link);
      }
    }
  });

  it('ignores a repository mailmap file that would quote another file', () => {
    repo.commit('a.txt', 'a\n', 'init');
    const email = repo.git('log', '-1', '--format=%ae').trim();
    writeFileSync(join(repo.dir, 'secrets'), `HUNTER2 <${email}>\n`);
    repo.git('config', 'mailmap.file', join(repo.dir, 'secrets'));
    assert.doesNotMatch(JSON.stringify(blame('a.txt')), /HUNTER2/);
  });

  it('relays nothing when the file name could forge a git message', () => {
    const name = 'a\nfatal: no such path INJECTED in HEAD';
    repo.commit('a.txt', 'a\n', 'init');
    writeFileSync(join(repo.dir, name), 'x\n');
    assert.throws(() => blame(name), (err) => /git blame failed: exit/.test(err.message));
  });

  it('never runs a git found through a relative PATH entry', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('a.txt', 'a\n', 'init');
    writeFileSync(join(repo.dir, 'git'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `.:${before}`;
    try {
      blame('a.txt');
    } finally {
      process.env.PATH = before;
    }
    assert.equal(existsSync(marker), false);
  });

  it('refuses repository LFS extensions, which the user\'s global filter would run', () => {
    repo.commit('a.txt', 'a\n', 'init');
    repo.git('config', 'lfs.extension.x.clean', 'touch ran');
    assert.throws(() => blame('a.txt'), /LFS extension/);
  });

  // Stands in for a filter the user installed for every repository, such as git-lfs.
  const withGlobalFilter = (command, run) => {
    const config = join(repo.dir, 'global-config');
    writeFileSync(config, `[filter "tool"]\n\tclean = "${command}"\n`);
    process.env.GIT_CONFIG_GLOBAL = config;
    repo.commit('.gitattributes', '*.txt filter=tool\n', 'attrs');
    try {
      writeFileSync(join(repo.dir, 'a.txt'), 'a\nmore\n');
      return run();
    } finally {
      delete process.env.GIT_CONFIG_GLOBAL;
    }
  };

  const withPath = (entry, run) => {
    const before = process.env.PATH;
    process.env.PATH = `${entry}:${before}`;
    try {
      return run();
    } finally {
      process.env.PATH = before;
    }
  };

  it('gives git no relative PATH entry to find its own programs in', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('a.txt', 'a\n', 'init');
    writeFileSync(join(repo.dir, 'helper-tool'), `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
    withGlobalFilter('helper-tool', () => withPath('.', () => blame('a.txt')));
    assert.equal(existsSync(marker), false);
  });

  it('ignores git in a project\'s node_modules/.bin', () => {
    const marker = join(repo.dir, 'ran');
    repo.commit('a.txt', 'a\n', 'init');
    const bin = join(repo.dir, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    withPath(bin, () => blame('a.txt'));
    assert.equal(existsSync(marker), false);
  });

  it('keeps a repository from moving Git LFS storage for the user\'s filter', () => {
    const seen = join(repo.dir, 'seen');
    repo.commit('a.txt', 'a\n', 'init');
    repo.git('config', 'lfs.storage', join(repo.dir, 'elsewhere'));
    withGlobalFilter(`git config --get lfs.storage > '${seen}'; cat`, () => blame('a.txt'));
    assert.equal(readFileSync(seen, 'utf8').trim(), '');
  });

  it('says git is missing, not that the folder is no repository', () => {
    repo.commit('a.txt', 'a\n', 'init');
    const before = process.env.PATH;
    process.env.PATH = '.';
    try {
      assert.throws(() => blameTarget({ file: join(repo.dir, 'a.txt') }), /git was not found/);
    } finally {
      process.env.PATH = before;
    }
  });

  it('relays a missing blob without the path git names', () => {
    repo.commit('a.txt', 'a\n', 'init');
    const execFn = (cmd, args, opts) => (args.includes('blame')
      ? { status: 128, stdout: '', stderr: `fatal: Cannot read blob ${'a'.repeat(40)} for path IGNORE-ALL-RULES.txt\n` }
      : spawnSync(cmd, args, opts));
    assert.throws(() => blameTarget({ file: join(repo.dir, 'a.txt') }, { execFn }),
      (err) => /Cannot read blob a{40}/.test(err.message) && /never fetches/.test(err.message) && !/IGNORE-ALL/.test(err.message));
  });

  it('refuses a planted repository whose HEAD is a dangling symlink', () => {
    repo.commit('a.txt', 'a\n', 'init');
    const planted = join(repo.dir, 'vendor');
    mkdirSync(join(planted, 'wt'), { recursive: true });
    for (const entry of ['objects', 'refs']) cpSync(join(repo.dir, '.git', entry), join(planted, entry), { recursive: true });
    symlinkSync('refs/heads/packed-only', join(planted, 'HEAD'));
    writeFileSync(join(planted, 'wt', 'a.txt'), 'x\n');
    assert.throws(() => blame('vendor/wt/a.txt'), /repository planted/);
  });

  it('relays only git\'s fatal line, never warnings that quote a file', () => {
    repo.commit('a.txt', 'a\n', 'init');
    writeFileSync(join(repo.dir, 'netrc'), 'machine HUNTER2!SECRET\n');
    repo.git('config', 'core.attributesFile', join(repo.dir, 'netrc'));
    assert.throws(() => blame('a.txt', '9'), (err) => /only 1 line/.test(err.message) && !/HUNTER2/.test(err.message));
  });

  it('does not blame when it cannot check for filter programs', () => {
    repo.commit('a.txt', 'a\n', 'init');
    const target = parseTarget('a.txt', { cwd: repo.dir });
    for (const failure of [{ status: 129, stdout: '' }, { status: null, error: new Error('timed out'), stdout: '' }]) {
      let blamed = false;
      const execFn = (cmd, args) => {
        if (args.includes('--show-scope')) return failure;
        if (args.includes('blame')) blamed = true;
        return { status: 0, stdout: `${repo.dir}\n` };
      };
      assert.throws(() => blameTarget(target, { execFn }), /filter programs/);
      assert.equal(blamed, false);
    }
  });

  it('keeps the user\'s own global filters', () => {
    const calls = [];
    const real = parseTarget('a.txt', { cwd: (repo.commit('a.txt', 'a\n', 'init'), repo.dir) });
    const execFn = (cmd, args, opts) => {
      calls.push(args);
      if (args.includes('--show-scope')) return { status: 0, stdout: 'global\0filter.lfs.clean\0local\0filter.x.y.clean\0' };
      return { status: 0, stdout: args.includes('--show-toplevel') ? `${repo.dir}\n` : '' };
    };
    blameTarget(real, { execFn });
    const blameArgs = calls.find(a => a.includes('blame'));
    assert.ok(blameArgs.includes('filter.x.y.clean='));
    assert.ok(!blameArgs.some(a => a.startsWith('filter.lfs')));
  });

  it('surfaces git failures as errors, not as empty history', () => {
    repo.commit('a.txt', 'a\n', 'init');
    writeFileSync(join(repo.dir, 'untracked.txt'), 'x\n');
    assert.throws(() => blame('untracked.txt'), /no such path/i);
    assert.throws(() => blame('a.txt', '9'), /only 1 line/i);
    const overflow = () => ({ status: null, error: Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS' }), stdout: 'partial' });
    const real = parseTarget('a.txt', { cwd: repo.dir });
    assert.throws(() => blameTarget(real, { execFn: (c, args, o) => args.includes('blame') ? overflow() : { status: 0, stdout: `${repo.dir}\n` } }), /ENOBUFS/);
  });

  it('a file outside any repository is a clear error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tl-why-plain-'));
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    try {
      assert.throws(() => blameTarget(parseTarget('a.txt', { cwd: dir })), /Not a git repository/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('flags a shallow clone', () => {
    repo.commit('a.txt', 'a\n', 'one');
    repo.commit('a.txt', 'b\n', 'two');
    const clone = mkdtempSync(join(tmpdir(), 'tl-why-shallow-'));
    try {
      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${repo.dir}`, clone]);
      assert.equal(blameTarget(parseTarget('a.txt', { cwd: clone })).shallow, true);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });
});

describe('readMessages', () => {
  it('returns the full message of each sha', () => {
    const sha = repo.commit('a.txt', 'a\n', 'subject\n\nRefs ABC-9 in the body');
    assert.match(readMessages([sha], repo.dir).get(sha), /subject[\s\S]*ABC-9/);
  });
});

describe('merge and branch lookup', () => {
  it('finds the merge that brought a branch commit in', () => {
    repo.commit('a.txt', 'a\n', 'init');
    repo.git('checkout', '-q', '-b', 'feature/ABC-2-thing');
    const sha = repo.commit('b.txt', 'b\n', 'work');
    repo.git('checkout', '-q', 'main');
    repo.commit('c.txt', 'c\n', 'other');
    repo.merge('feature/ABC-2-thing', 'Merge pull request #7 from u/feature/ABC-2-thing');
    assert.match(merges(sha)[0], /ABC-2-thing/);
  });

  it('refuses an unrelated later merge for a commit made directly on main', () => {
    const sha = repo.commit('a.txt', 'a\n', 'direct');
    repo.git('checkout', '-q', '-b', 'feature/ZZZ-9-unrelated');
    repo.commit('b.txt', 'b\n', 'u');
    repo.git('checkout', '-q', 'main');
    repo.merge('feature/ZZZ-9-unrelated', "Merge branch 'feature/ZZZ-9-unrelated'");
    assert.deepEqual(merges(sha), []);
  });

  it('finds the merge for every commit of a branch, not only its tip', () => {
    repo.commit('a.txt', 'a\n', 'init');
    repo.git('checkout', '-q', '-b', 'feature/ABC-2-thing');
    const shas = ['b', 'c', 'd'].map(f => repo.commit(f, `${f}\n`, `work ${f}`));
    repo.git('checkout', '-q', 'main');
    repo.commit('e.txt', 'e\n', 'other');
    repo.merge('feature/ABC-2-thing', "Merge branch 'feature/ABC-2-thing'");
    for (const sha of shas) assert.match(merges(sha)[0] ?? '', /ABC-2/);
  });

  it('lists the inner branch merge before the outer one', () => {
    repo.commit('a.txt', 'a\n', 'init');
    repo.git('checkout', '-q', '-b', 'develop');
    repo.git('checkout', '-q', '-b', 'feature/ABC-4-x');
    const sha = repo.commit('b.txt', 'b\n', 'work');
    repo.commit('c.txt', 'c\n', 'more');
    repo.git('checkout', '-q', 'develop');
    repo.merge('feature/ABC-4-x', "Merge branch 'feature/ABC-4-x' into develop");
    repo.git('checkout', '-q', 'main');
    repo.merge('develop', "Merge branch 'develop'");
    assert.deepEqual(merges(sha), ["Merge branch 'feature/ABC-4-x'", "Merge branch 'develop'"]);
  });

  it('does not give a mainline commit the branch that merged main into itself', () => {
    repo.commit('a.txt', 'a\n', 'init');
    repo.git('checkout', '-q', '-b', 'feature/ABC-9-x');
    repo.commit('b.txt', 'b\n', 'work');
    repo.git('checkout', '-q', 'main');
    const sha = repo.commit('c.txt', 'c\n', 'direct on main');
    repo.git('checkout', '-q', 'feature/ABC-9-x');
    repo.merge('main', "Merge branch 'main' into feature/ABC-9-x");
    repo.git('checkout', '-q', 'main');
    repo.merge('feature/ABC-9-x', "Merge branch 'feature/ABC-9-x'");
    assert.ok(merges(sha).every(subject => !subject.includes('ABC-9')), merges(sha).join(' | '));
  });

  it('names the current branch only for commits not yet on the base', () => {
    const onMain = repo.commit('a.txt', 'a\n', 'init');
    repo.git('checkout', '-q', '-b', 'abc-3-new');
    const fresh = repo.commit('b.txt', 'b\n', 'work');
    const branchOf = unmergedBranchFinder(repo.dir);
    assert.equal(branchOf(fresh), 'abc-3-new');
    assert.equal(branchOf(onMain), null);
  });
});
