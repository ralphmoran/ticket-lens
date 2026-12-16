/**
 * Preloaded by `npm test` (node --import) into every test process.
 * DEFAULT_CONFIG_DIR is fixed at import from homedir(), so HOME must move before
 * any test module loads. Each process gets its own temp home and removes it on exit.
 * Windows reads USERPROFILE, not HOME, so both are set. Children inherit the env.
 * The path is made absolute so cleanup cannot follow a later cwd change.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const home = resolve(mkdtempSync(join(tmpdir(), 'tl-test-home-')));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.on('exit', () => {
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  } catch (err) {
    // Cleanup must not turn a passing test file into a failing one.
    process.stderr.write(`sandbox-home: could not remove ${home}: ${err.code ?? err.message}\n`);
  }
});
