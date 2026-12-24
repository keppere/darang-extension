import type { ConnectErrorContext } from '@host/shared/dialects/connectError';
import type { TestStepId } from '@shared/types/connectionTest.types';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

export type MongoErrorCode =
  /** The host asks the user and runs it again. */
  | 'ECONFIRM'
  /** The host's codes for a run the user stopped, and for one that may go on in spite of it. */
  | 'ECANCEL'
  | 'ESTOPUNCONFIRMED'
  | 'MONGO_AUTH_UNSUPPORTED'
  | 'MONGO_CERTIFICATE'
  | 'MONGO_HOST'
  | 'MONGO_LOGIN_REQUIRED'
  | 'MONGO_LOOKUP'
  | 'MONGO_NOT_AVAILABLE'
  | 'MONGO_NOT_CONNECTED'
  | 'MONGO_NO_CHANGE_STREAMS'
  | 'MONGO_READ_ONLY'
  | 'MONGO_SYNTAX'
  | 'MONGO_REFUSED'
  | 'MONGO_STOPPED'
  | 'MONGO_STOP_UNCONFIRMED'
  | 'MONGO_TLS_REQUIRED'
  | 'MONGO_TUNNEL'
  | 'MONGO_UNREACHABLE'
  | 'MONGO_UNSUPPORTED';

/** An Error whose `code` crosses the worker boundary. */
export function mongoError(code: MongoErrorCode, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/** The first text `code` (`ECONNREFUSED`, a TLS code) down an error's chain of causes. */
function causeWithCode(err: unknown): { code: string; message: string } | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && isRecord(current); depth++) {
    if (typeof current.code === 'string') {
      return { code: current.code, message: errorMessage(current) };
    }
    current = current.cause;
  }
  return undefined;
}

/** Why one server could not be used, from the driver's error about it. */
export function mongoServerFailure(address: string, err: unknown): Error {
  const cause = causeWithCode(err);
  return Object.assign(new Error(`${address}: ${cause?.message || errorMessage(err)}`), {
    code: cause?.code ?? 'MONGO_UNREACHABLE'
  });
}

/** What "no usable server" hides: the driver's own message is a bare timeout. */
function selectionFailure(err: Error): Error {
  const topology = (err as { reason?: unknown }).reason;
  const servers = isRecord(topology) ? topology.servers : undefined;
  if (servers instanceof Map) {
    for (const [address, server] of servers) {
      if (isRecord(server) && server.error)
        return mongoServerFailure(String(address), server.error);
    }
  }
  return mongoError('MONGO_UNREACHABLE', err.message);
}

/**
 * Any driver error as one whose `code` is text: the server's own name for it (`AuthenticationFailed`), the network or
 * TLS code beneath it, or one of ours. Read by shape, because this half never imports the driver.
 */
export function normalizeMongoError(err: unknown): Error {
  if (!(err instanceof Error)) return new Error(errorMessage(err));
  const { code, codeName, name } = err as { code?: unknown; codeName?: unknown; name: string };
  if (typeof code === 'string') return err;
  if (name === 'MongoServerSelectionError') return selectionFailure(err);
  if (typeof code === 'number') {
    const text = typeof codeName === 'string' && codeName ? codeName : `MONGO_${code}`;
    return Object.assign(new Error(err.message), { code: text });
  }
  const cause = causeWithCode(err);
  return cause ? Object.assign(new Error(err.message), { code: cause.code }) : err;
}

const STEP_OF_CODE: Readonly<Record<string, TestStepId>> = {
  MONGO_TUNNEL: 'tunnel',
  MONGO_LOOKUP: 'resolve',
  MONGO_HOST: 'connect',
  MONGO_UNREACHABLE: 'connect',
  MONGO_CERTIFICATE: 'tls',
  MONGO_TLS_REQUIRED: 'tls',
  MONGO_AUTH_UNSUPPORTED: 'login',
  MONGO_LOGIN_REQUIRED: 'login',
  AuthenticationFailed: 'login',
  Unauthorized: 'login',
  UserNotFound: 'login',
  MechanismUnavailable: 'login'
};

/** Which step of the connection test an error belongs to (`DialectCore.classifyConnectError`). */
export function classifyMongoConnectError({ code }: ConnectErrorContext): TestStepId | undefined {
  return code ? STEP_OF_CODE[code] : undefined;
}
