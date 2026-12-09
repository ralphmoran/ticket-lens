import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapLimit, haltReason, runSerial, plural } from '../lib/ticket-batch.mjs';

const makeStream = () => {
  const lines = [];
  return { write: (s) => lines.push(s), text: () => lines.join('') };
};

describe('mapLimit', () => {
  it('keeps results in input order even when later items finish first', async () => {
    const delays = [30, 5, 15];
    const out = await mapLimit(delays, 3, async (ms, i) => { await new Promise(r => setTimeout(r, ms)); return i; });
    assert.deepEqual(out, [0, 1, 2]);
  });

  it('never runs more than `limit` calls at once', async () => {
    let running = 0;
    let peak = 0;
    await mapLimit([1, 2, 3, 4, 5, 6], 2, async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, 5));
      running--;
    });
    assert.equal(peak, 2);
  });

  it('returns an empty array for no items without calling fn', async () => {
    let called = false;
    assert.deepEqual(await mapLimit([], 5, async () => { called = true; }), []);
    assert.equal(called, false);
  });
});

describe('haltReason', () => {
  it('halts on a rate-limited kind', () => {
    assert.equal(haltReason({ kind: 'rate-limited' }), 'a tracker rate limit');
  });

  it('halts on HTTP 429', () => {
    assert.equal(haltReason({ httpStatus: 429 }), 'a tracker rate limit');
  });

  it('halts on HTTP 401', () => {
    assert.equal(haltReason({ httpStatus: 401 }), 'an authentication failure (401)');
  });

  it('does not halt on a per-ticket failure such as 400, 403 or 404', () => {
    for (const httpStatus of [400, 403, 404, 500, undefined]) {
      assert.equal(haltReason({ status: 'failed', httpStatus }), null);
    }
  });
});

describe('runSerial', () => {
  it('runs items one at a time in order and returns each result', async () => {
    const order = [];
    const results = await runSerial(['A-1', 'A-2', 'A-3'], async (key) => { order.push(key); return { ticket: key, status: 'set' }; }, makeStream());
    assert.deepEqual(order, ['A-1', 'A-2', 'A-3']);
    assert.deepEqual(results.map(r => r.status), ['set', 'set', 'set']);
  });

  it('carries on after an ordinary failure', async () => {
    const results = await runSerial(['A-1', 'A-2'], async (key) => (key === 'A-1'
      ? { ticket: key, status: 'failed', httpStatus: 400 }
      : { ticket: key, status: 'set' }), makeStream());
    assert.deepEqual(results.map(r => r.status), ['failed', 'set']);
  });

  it('stops after a 429 and marks the rest skipped, saying why', async () => {
    const stream = makeStream();
    const attempted = [];
    const results = await runSerial(['A-1', 'A-2', 'A-3'], async (key) => {
      attempted.push(key);
      return { ticket: key, status: 'failed', httpStatus: 429 };
    }, stream);
    assert.deepEqual(attempted, ['A-1']);
    assert.deepEqual(results.map(r => r.status), ['failed', 'skipped', 'skipped']);
    assert.equal(results[1].reason, 'batch-halted');
    assert.match(stream.text(), /A-2 not attempted — the batch stopped after a tracker rate limit/);
  });

  it('stops after a 401', async () => {
    const stream = makeStream();
    const results = await runSerial(['A-1', 'A-2'], async (key) => ({ ticket: key, status: 'failed', httpStatus: 401 }), stream);
    assert.equal(results[1].status, 'skipped');
    assert.match(stream.text(), /authentication failure \(401\)/);
  });
});

describe('plural', () => {
  it('uses the singular for exactly one', () => {
    assert.equal(plural(1, 'ticket'), '1 ticket');
  });

  it('uses the plural for zero and many', () => {
    assert.equal(plural(0, 'ticket'), '0 tickets');
    assert.equal(plural(3, 'ticket'), '3 tickets');
  });
});
