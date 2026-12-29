// A statement of a file goes to the server as the bytes it has there, as the server's own client sends it. The driver writes
// a statement in the character set of the session, which would change the text of a dump that says `SET NAMES latin1`.
import mysql, {
  type Connection,
  type ConnectionOptions,
  type Query,
  type QueryOptions
} from 'mysql2';
import { encodeRawBytes, hasRawBytes } from '@host/worker/dialect';

/** Each character of a statement in this set is written as one byte. */
const ONE_BYTE_EACH = mysql.Charsets.BINARY;
/** What the driver connects with. It keeps this number for as long as the session's client character set is utf8mb4. */
const UTF8MB4 = mysql.Charsets.UTF8MB4_UNICODE_CI;

type StartCommand = (packet: unknown, connection: { config: { charsetNumber: number } }) => unknown;

/** `connection.query(options)`, for the text of a file. */
export function queryFileStatement(
  connection: Connection,
  options: QueryOptions & { sql: string }
): Query {
  // `mysql2` declares neither of the two.
  const createQuery: (
    options: QueryOptions,
    values: undefined,
    callback: undefined,
    config: ConnectionOptions
  ) => Query = Reflect.get(mysql, 'createQuery');
  const command = createQuery(options, undefined, undefined, connection.config);
  const start: StartCommand = Reflect.get(command, 'start');
  // The driver starts a command when the one before has ended, and knows the character set of the session only then.
  const startWithFileBytes: StartCommand = (packet, session) => {
    const { charsetNumber } = session.config;
    if (charsetNumber === UTF8MB4 && !hasRawBytes(command.sql)) {
      return start.call(command, packet, session);
    }
    command.sql = encodeRawBytes(command.sql).toString('latin1');
    session.config.charsetNumber = ONE_BYTE_EACH;
    try {
      return start.call(command, packet, session);
    } finally {
      session.config.charsetNumber = charsetNumber;
    }
  };
  Reflect.set(command, 'start', startWithFileBytes);
  return connection.query(command);
}
