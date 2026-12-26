// How many statements the adapters have sent to their database (#1309) and how many rows it sent back (#1729), so a contract case can state what a store call costs as a number, the
// same way on every adapter. Each adapter's contract adapter (test code only, no production file counts) patches the call that sends a statement with `countCalls`. A transaction's own
// BEGIN and COMMIT are not counted, and a savepoint is counted by some adapters and not by others, so measure a call made outside a transaction. A case reads the counts before and
// after the call it measures, with `counted`, and compares the two: a call whose cost must not grow with the number of people, conversations or messages is run at two sizes.
// The rows are the ones that reach Node. A row the database reads and leaves out is not in the count, so a scan inside the database does not show here.

/** The running totals: statements sent, and rows received. */
export const statementCount = { n: 0, rows: 0 };

/**
 * Makes every call of each of `methods` on `target` add one to the statements and `rowsIn(its result)` to the rows, then answer as before. For a contract adapter to patch the calls that send
 * a statement. A promised result is counted when it arrives, before the caller has it. Throws for a method `target` does not have, so a renamed driver call fails at load and not as a count that stays at zero.
 */
export function countCalls<R>(target: object, methods: readonly string[], rowsIn: (result: R) => number): void {
  const t = target as Record<string, (...args: unknown[]) => unknown>;
  const received = (result: unknown): unknown => {
    statementCount.rows += rowsIn(result as R);
    return result;
  };
  for (const m of methods) {
    if (typeof t[m] !== 'function') throw new Error(`countCalls: the target has no method "${m}" to count.`);
    const original = t[m] as (...args: unknown[]) => unknown;
    t[m] = function (this: unknown, ...args: unknown[]) {
      statementCount.n++;
      const result = original.apply(this, args);
      return result instanceof Promise ? result.then(received) : received(result);
    };
  }
}

/** Runs `fn` and returns its value with the number of statements it sent and of rows it got back. Nothing else may be using the storage while it runs. */
export async function counted<T>(fn: () => Promise<T>): Promise<{ value: T; statements: number; rows: number }> {
  const before = { ...statementCount };
  const value = await fn();
  return { value, statements: statementCount.n - before.n, rows: statementCount.rows - before.rows };
}

/** What a store call costs, without its value: for a case that compares the cost of the same call at two sizes. */
export async function costOf(fn: () => Promise<unknown>): Promise<{ statements: number; rows: number }> {
  const { statements, rows } = await counted(fn);
  return { statements, rows };
}
