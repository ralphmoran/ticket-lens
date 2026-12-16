import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// `npm test` preloads helpers/sandbox-home.mjs so no test can reach the developer's
// real ~/.ticketlens. These tests start children WITH the preload and an explicit
// decoy HOME, so they pass or fail the same whether or not this file itself is preloaded.

const here = dirname(fileURLToPath(import.meta.url));
const HELPER = join(here, 'helpers', 'sandbox-home.mjs');
const LIB = pathToFileURL(join(here, '..', 'lib')).href;
const PACKAGE_JSON = join(here, '..', '..', '..', '..', 'package.json');

let decoyHome;
before(() => { decoyHome = mkdtempSync(join(tmpdir(), 'tl-decoy-home-')); });
after(() => { rmSync(decoyHome, { recursive: true, force: true }); });

// Node child with the preload and a decoy HOME, so a missing preload can only touch the decoy.
function spawnWithHelper(args, { env = {}, cwd } = {}) {
  return spawnSync(process.execPath, ['--import', HELPER, ...args], {
    env: { ...process.env, HOME: decoyHome, USERPROFILE: decoyHome, ...env },
    cwd,
    encoding: 'utf8',
  });
}

function inChild(code) {
  const res = spawnWithHelper(['--input-type=module', '-e', code]);
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

describe('sandbox-home preload', () => {
  const probe = `
    import { homedir, tmpdir } from 'node:os';
    import { existsSync } from 'node:fs';
    console.log(JSON.stringify({
      home: homedir(), profile: process.env.USERPROFILE, tmp: tmpdir(), exists: existsSync(homedir()),
    }));`;

  it('moves homedir() into a temp folder that differs from the HOME it was given', () => {
    const child = inChild(probe);
    assert.notEqual(child.home, decoyHome);
    assert.ok(child.home.startsWith(child.tmp), `${child.home} is not under ${child.tmp}`);
    assert.equal(child.exists, true);
  });

  it('sets USERPROFILE to the same folder, which is what homedir() reads on Windows', () => {
    const child = inChild(probe);
    assert.equal(child.profile, child.home);
  });

  it('removes the temp folder when the process exits', () => {
    const child = inChild(probe);
    assert.equal(existsSync(child.home), false);
  });

  it('points both DEFAULT_CONFIG_DIR constants at the temp folder', () => {
    const child = inChild(`
      import { homedir } from 'node:os';
      const { DEFAULT_CONFIG_DIR: a } = await import('${LIB}/config.mjs');
      const { DEFAULT_CONFIG_DIR: b } = await import('${LIB}/triage-history.mjs');
      console.log(JSON.stringify({ home: homedir(), a, b }));`);
    assert.ok(child.a.startsWith(child.home), child.a);
    assert.ok(child.b.startsWith(child.home), child.b);
  });

  it('keeps the home absolute when TMPDIR is relative, so cleanup cannot follow a changed cwd', () => {
    mkdirSync(join(decoyHome, 'rel-tmp'));
    const res = spawnWithHelper(['--input-type=module', '-e', "import { homedir } from 'node:os'; console.log(homedir());"], {
      env: { TMPDIR: 'rel-tmp', TMP: 'rel-tmp', TEMP: 'rel-tmp' },
      cwd: decoyHome,
    });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(isAbsolute(res.stdout.trim()), res.stdout);
  });

  it('is forwarded by `node --test` to each test file, which is how npm test uses it', () => {
    const fixture = join(decoyHome, 'probe.test.mjs');
    writeFileSync(fixture, `
      import { test } from 'node:test';
      import assert from 'node:assert/strict';
      import { homedir, tmpdir } from 'node:os';
      test('home is sandboxed', () => {
        assert.notEqual(homedir(), ${JSON.stringify(decoyHome)});
        assert.ok(homedir().startsWith(tmpdir()), homedir());
      });`);
    const res = spawnWithHelper(['--test', fixture]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
  });

  it('warns and exits 0 when the temp home cannot be removed', {
    skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'chmod cannot block cleanup here' : false,
  }, () => {
    const res = spawnWithHelper(['--input-type=module', '-e', `
      import { homedir } from 'node:os';
      import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const locked = join(homedir(), 'locked');
      mkdirSync(locked);
      writeFileSync(join(locked, 'f'), 'x');
      chmodSync(locked, 0o500);
      console.log(homedir());`]);
    const home = res.stdout.trim();
    try {
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /sandbox-home: could not remove/);
    } finally {
      chmodSync(join(home, 'locked'), 0o700);
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reaches grandchildren, which is how bin.test.mjs starts the CLI', () => {
    const child = inChild(`
      import { spawnSync } from 'node:child_process';
      import { homedir } from 'node:os';
      const grand = spawnSync(process.execPath, ['-e', 'console.log(require("node:os").homedir())'], { encoding: 'utf8' });
      console.log(JSON.stringify({ home: homedir(), grand: grand.stdout.trim() }));`);
    assert.equal(child.grand, child.home);
  });
});

describe('npm test script', () => {
  // Consistency check only: it reads package.json, it does not run the suite.
  const script = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')).scripts.test;

  it('preloads the sandbox helper', () => {
    assert.match(script, /--import \.\/skills\/jtb\/scripts\/test\/helpers\/sandbox-home\.mjs/);
  });

  it('quotes the test glob with double quotes so cmd.exe keeps it intact', () => {
    assert.match(script, /--test "skills\/jtb\/scripts\/test\/\*\*\/\*\.test\.mjs"/);
  });
});
