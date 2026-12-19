/**
 * Run `work` for each item with at most `limit` items in flight. Items start in
 * list order, and the next one starts as soon as any running one settles. A
 * task that rejects or throws does not stop the others; each result reports its
 * own outcome, in list order. Resolves when every task has settled.
 *
 * Hand-written rather than `p-queue`: application code may not import
 * libraries (`server/architecture/rules.mjs`, `application-dependencies`).
 */
export async function runWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`);
  }
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;

  // Each lane takes the next waiting item when its current one settles.
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: 'fulfilled', value: await work(items[index]!, index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}
