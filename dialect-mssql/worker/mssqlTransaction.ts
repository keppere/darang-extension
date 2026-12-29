import type { MSSQLAdapter } from './MSSQLAdapter';

/**
 * Run a multi-statement change of an object as ONE transaction. T-SQL DDL is transactional, and these methods
 * issue many separate statements (drop dependents, ALTER, re-create): without this, a failure part-way
 * (Msg 515, a duplicate key, a type mismatch) left the table with its indexes, defaults, constraints or
 * even its primary key already dropped.
 */
export async function runAtomically(
  adapter: MSSQLAdapter,
  targetDb: string,
  fn: () => Promise<void>
): Promise<void> {
  await adapter.beginTransaction(targetDb);
  try {
    await fn();
  } catch (err) {
    try {
      await adapter.rollback();
    } catch {
      // the server may already have rolled the transaction back
    }
    throw err;
  }
  await adapter.commit();
}
