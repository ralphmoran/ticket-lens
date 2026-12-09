/**
 * Helpers shared by the commands that write one ticket at a time in a batch
 * (`parent`, `plan`, `worklog`): a capped-concurrency read, the rule for when a
 * failure stops the whole batch, and the serial write loop that applies it.
 */

/** `1 ticket`, `2 tickets`. */
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Runs `fn(item, index)` over `items` with a small concurrency cap; results keep the input order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** A rate limit or a 401 fails every remaining write the same way — stop instead of firing doomed requests. */
export function haltReason(result) {
  if (result.kind === 'rate-limited' || result.httpStatus === 429) return 'a tracker rate limit';
  if (result.httpStatus === 401) return 'an authentication failure (401)';
  return null;
}

/**
 * Writes `items` one after another through `runOne`, which resolves to a result
 * object. An ordinary failure is that item's result and the batch carries on; a
 * halting failure (see haltReason) marks every remaining item `skipped`.
 * @param {string[]} items - ticket keys
 * @param {(item: string) => Promise<{ status: string, kind?: string, httpStatus?: number }>} runOne
 * @param {{ write: (s: string) => void }} stream
 */
export async function runSerial(items, runOne, stream) {
  const results = [];
  let haltedBy = null;
  for (const item of items) {
    if (haltedBy) {
      stream.write(`  ${item} not attempted — the batch stopped after ${haltedBy}.\n`);
      results.push({ ticket: item, status: 'skipped', reason: 'batch-halted' });
      continue;
    }
    const result = await runOne(item);
    results.push(result);
    haltedBy = haltReason(result);
  }
  return results;
}
