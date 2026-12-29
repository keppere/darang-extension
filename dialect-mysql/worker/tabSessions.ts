// How the connections that tabs keep (`TabSessions`) work with `mysql2`.
import type { Socket } from 'net';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { TabSessionDriver, TransactionState } from '@host/worker/tabSessions';
import { bestEffort } from '@shared/utils/async';
import { errorCode } from '@shared/utils/errors';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('mysql-tab-sessions');

/** `SERVER_STATUS_IN_TRANS` of the protocol. */
const IN_TRANSACTION = 1;

/** The parts of the pool behind the promise wrapper that `mysql2` does not declare. */
interface PoolInternals {
  config: { connectionLimit: number };
  _connectionQueue: { length: number };
}

const transactions = new WeakMap<PoolConnection, TransactionState>();

/**
 * Asks the server whether a transaction is open: `mysql2` drops the flag that every answer carries, except in the result
 * of a statement without rows. False when the connection is gone.
 */
async function awaitState(connection: PoolConnection): Promise<boolean> {
  const ask = async () => {
    const [{ serverStatus }] = await connection.query<ResultSetHeader>('DO 0');
    transactions.set(connection, serverStatus & IN_TRANSACTION ? 'open' : 'none');
    return true;
  };
  return ask().catch((err: unknown) => {
    // Between XA END and XA COMMIT the server accepts XA statements only.
    if (errorCode(err) === 'ER_XAER_RMFAIL') {
      transactions.set(connection, 'open');
      return true;
    }
    // A KILL QUERY that came after its statement had ended stops the next one.
    return errorCode(err) === 'ER_QUERY_INTERRUPTED' ? ask().catch(() => false) : false;
  });
}

/** The database that statements without a database name use on `connection`. */
export async function currentDatabaseOf(connection: PoolConnection): Promise<string | undefined> {
  const [rows] = await connection.query<RowDataPacket[]>('SELECT DATABASE() AS name');
  return rows[0]?.name ?? undefined;
}

/** Gives `connection` back to its pool, or closes it when a statement left a transaction open on it. */
export async function returnToPool(connection: PoolConnection): Promise<void> {
  const isClean = (await awaitState(connection)) && transactions.get(connection) === 'none';
  if (isClean) connection.release();
  else connection.destroy();
}

export const mysqlSessionDriver: TabSessionDriver<PoolConnection, Pool> = {
  connect: pool => pool.getConnection(),
  transactionOf: connection => transactions.get(connection) ?? 'none',
  awaitState,
  endTransaction: (connection, how) => connection.query(how),
  release: async connection => connection.release(),
  destroy: connection => {
    connection.destroy();
    // `destroy` waits for the server to close its side, which it does only after a running statement.
    const socket: Socket = Reflect.get(Reflect.get(connection, 'connection'), 'stream');
    socket.destroy();
  },
  watch: (connection, onLost) => {
    connection.on('error', onLost);
    connection.on('end', onLost);
    return () => {
      connection.removeListener('error', onLost);
      connection.removeListener('end', onLost);
    };
  },
  addPlaces: (pool, count) => {
    const internals = pool.pool as typeof pool.pool & PoolInternals;
    internals.config.connectionLimit += count;
    // The pool looks at who waits for a place only when a connection comes back.
    if (count > 0 && internals._connectionQueue.length > 0) {
      void bestEffort(
        pool.getConnection().then(connection => connection.release()),
        'wake a statement that waits for a connection',
        log
      );
    }
  }
};
