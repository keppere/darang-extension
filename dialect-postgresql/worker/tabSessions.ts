// How the connections that tabs keep (`TabSessions`) work with `pg`.
import type { Pool, PoolClient } from 'pg';
import type { TabSessionDriver } from '@host/worker/tabSessions';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';

declare module 'pg' {
  interface ClientBase {
    /** Missing in `@types/pg`: idle, in a transaction, in a failed one, or null before the server said so. */
    getTransactionStatus(): 'I' | 'T' | 'E' | null;
    /** Missing in `@types/pg`: false from the start of a statement until the server is done with it. */
    readyForQuery: boolean;
  }
}

const log = rootLog.child('postgresql-tab-sessions');

export function isInTransaction(client: PoolClient): boolean {
  const status = client.getTransactionStatus();
  return status === 'T' || status === 'E';
}

/**
 * Waits until the transaction status is the current one; false when the connection is gone. A statement that fails is
 * reported before the server says in which state it left the transaction.
 */
async function awaitStatus(client: PoolClient): Promise<boolean> {
  if (client.readyForQuery !== false) return true;
  return client.query('').then(
    () => true,
    () => false
  );
}

/** Ends whatever a statement left on `client` and gives it back to its pool. */
export async function returnToPool(client: PoolClient, hasTimeout: boolean): Promise<void> {
  if (!(await awaitStatus(client))) return client.release(true);
  let broken: Error | undefined;
  const cleanup = [
    ...(isInTransaction(client) ? ['ROLLBACK'] : []),
    ...(hasTimeout ? ['RESET statement_timeout'] : [])
  ];
  for (const statement of cleanup) {
    await client.query(statement).catch((err: Error) => {
      broken = err;
    });
  }
  // A client that could not be reset is dropped rather than pooled as it is.
  client.release(broken);
}

/** `hasTimeout`: whether the statements of a tab run under a `statement_timeout` that the pool must not see. */
export function postgresSessionDriver(
  hasTimeout: () => boolean
): TabSessionDriver<PoolClient, Pool> {
  return {
    connect: pool => pool.connect(),
    transactionOf: client => {
      if (!isInTransaction(client)) return 'none';
      return client.getTransactionStatus() === 'E' ? 'failed' : 'open';
    },
    awaitState: awaitStatus,
    endTransaction: (client, how) => client.query(how),
    release: client => returnToPool(client, hasTimeout()),
    destroy: client => client.release(true),
    watch: (client, onLost) => {
      // The pool listens to the clients it holds only; without a listener a lost connection ends the worker.
      client.on('error', onLost);
      client.on('end', onLost);
      return () => {
        client.removeListener('error', onLost);
        client.removeListener('end', onLost);
      };
    },
    addPlaces: (pool, count) => {
      pool.options.max += count;
      // The pool looks at who waits for a place only when a client comes back.
      if (count > 0 && pool.waitingCount > 0) {
        void bestEffort(
          pool.connect().then(client => client.release()),
          'wake a statement that waits for a connection',
          log
        );
      }
    }
  };
}
