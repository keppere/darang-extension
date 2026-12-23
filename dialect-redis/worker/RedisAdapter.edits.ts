// ──────────────────────────────────────────────
// RedisAdapter — the key browser's writes. Each edit runs on its own leased
// client (D3a): `WATCH key`, the plan's checks against what the editor loaded, then `MULTI … EXEC`. A check that fails
// or an `EXEC` the server aborts (the key changed in between) is `REDIS_CONFLICT`. Every write passes the D5 guard.
// ──────────────────────────────────────────────

import { log as rootLog } from '@host/worker/log';
import { bestEffort } from '@shared/utils/async';
import { errorCode } from '@shared/utils/errors';
import { isRedisReadOnly, redisError } from '@ext/dialect-redis/shared';
import {
  REDIS_CONFLICT_MESSAGE,
  REDIS_FIELD_EXISTS_MESSAGE,
  REDIS_KEY_EXISTS_MESSAGE,
  REDIS_RENAME_EXISTS_MESSAGE,
  type RedisCreateKeyRequest,
  type RedisEditResult,
  type RedisEditValueRequest,
  type RedisRenameKeyRequest,
  type RedisSetTtlRequest
} from '@ext/dialect-redis/shared/redisEdits';
import type { RedisKeyRequest } from '@ext/dialect-redis/shared/redisKeys';
import type { ManagedRedisClient, RedisAdapterCore } from './RedisAdapter.core';
import { fromBase64Key, replyText } from './redisBytes';
import { isRefusal, sendBinarySafe, sendOptional } from './redisCommand';
import {
  guardArgs,
  planCreateKey,
  planValueEdit,
  type RedisArg,
  type RedisCheckFailure,
  type RedisEditPlan
} from './redisEditPlan';
import { guardRedisCommands } from './redisGuard';

const log = rootLog.child('redis-edit');

function conflict(): Error {
  return redisError('REDIS_CONFLICT', REDIS_CONFLICT_MESSAGE);
}

const EXISTS_MESSAGE: Readonly<Record<'create' | 'edit', string>> = {
  create: REDIS_KEY_EXISTS_MESSAGE,
  edit: REDIS_FIELD_EXISTS_MESSAGE
};

function checkFailed(failure: RedisCheckFailure, what: 'create' | 'edit'): Error {
  return failure === 'exists' ? redisError('REDIS_EXISTS', EXISTS_MESSAGE[what]) : conflict();
}

function missing(): Error {
  return redisError('REDIS_MISSING', 'This key no longer exists. Reload the key list.');
}

/**
 * Runs `plan` on `client` as one optimistic transaction. A `WRONGTYPE` while checking means the key was replaced by
 * another type since it was loaded, so it is a conflict too.
 */
export async function runEditPlan(
  client: ManagedRedisClient,
  key: Buffer,
  plan: RedisEditPlan,
  what: 'create' | 'edit',
  signal: AbortSignal
): Promise<unknown[]> {
  await sendBinarySafe(client, ['WATCH', key]);
  let inMulti = false;
  try {
    for (const check of plan.checks) {
      signal.throwIfAborted();
      let reply: unknown;
      try {
        reply = await sendBinarySafe(client, check.read);
      } catch (err) {
        if (errorCode(err) === 'WRONGTYPE') throw conflict();
        throw err;
      }
      if (!check.holds(reply)) throw checkFailed(check.failure ?? 'conflict', what);
    }
    const readReplies: unknown[] = [];
    for (const read of plan.reads ?? []) {
      signal.throwIfAborted();
      readReplies.push(await sendOptional(client, read));
    }
    const writes = plan.writes(readReplies);
    signal.throwIfAborted();
    await sendBinarySafe(client, ['MULTI']);
    inMulti = true;
    for (const write of writes) await sendBinarySafe(client, write);
    const result = await sendBinarySafe(client, ['EXEC']);
    inMulti = false;
    if (result === null) throw conflict();
    if (Array.isArray(result)) {
      const failed = result.find(item => item instanceof Error);
      if (failed) throw failed;
      return result;
    }
    return [];
  } finally {
    if (client.isOpen) {
      if (inMulti) await bestEffort(() => sendBinarySafe(client, ['DISCARD']), 'discard edit', log);
      else await bestEffort(() => sendBinarySafe(client, ['UNWATCH']), 'unwatch edit', log);
    }
  }
}

export interface RedisAdapterEditsMixin {
  editValue(req: RedisEditValueRequest, signal: AbortSignal): Promise<RedisEditResult>;
  createKey(req: RedisCreateKeyRequest, signal: AbortSignal): Promise<RedisEditResult>;
  setKeyTtl(req: RedisSetTtlRequest, signal: AbortSignal): Promise<RedisEditResult>;
  renameKey(req: RedisRenameKeyRequest, signal: AbortSignal): Promise<RedisEditResult>;
  deleteKey(req: RedisKeyRequest, signal: AbortSignal): Promise<RedisEditResult>;
}

export interface EditHelpers {
  guardWrites(commands: readonly (readonly RedisArg[])[]): void;
  withEditClient<T>(database: number, run: (client: ManagedRedisClient) => Promise<T>): Promise<T>;
  isClusterMode(): boolean;
  connectionId(): string | undefined;
}

type EditThis = RedisAdapterCore & EditHelpers;

const helpers: EditHelpers & ThisType<RedisAdapterCore> = {
  /** D5: a write op passes the same guard as the console (the worker host also refuses write ops when read-only). */
  guardWrites(commands) {
    guardRedisCommands(guardArgs(commands), {
      readOnly: isRedisReadOnly(this.config ?? undefined),
      // Key-browser writes are the editor's own commands, none on the confirmation list; delete asks in the UI.
      confirmDangerous: false
    });
  },
  async withEditClient(database, run) {
    const client = await this.acquireEditClient(database);
    try {
      return await run(client);
    } finally {
      await this.releaseEditClient(client);
    }
  },
  connectionId() {
    return this.config?.id;
  },
  isClusterMode() {
    // Cluster mode lands in R9; the rename check below already follows D6 for it.
    return (this.config?.redisOptions?.mode as string | undefined) === 'cluster';
  }
};

/** D6: in a cluster both names must hash to one slot, or `RENAME` fails; refuse it clearly instead. */
export async function assertSameSlot(
  client: ManagedRedisClient,
  key: Buffer,
  newKey: Buffer
): Promise<void> {
  const [from, to] = await Promise.all([
    sendBinarySafe(client, ['CLUSTER', 'KEYSLOT', key]),
    sendBinarySafe(client, ['CLUSTER', 'KEYSLOT', newKey])
  ]);
  if (replyText(from) !== replyText(to)) {
    throw redisError(
      'REDIS_CROSSSLOT',
      'In a cluster a key can only be renamed to a name in the same hash slot. Use a {hash tag} shared by both names.'
    );
  }
}

export const redisAdapterEditsMixin: RedisAdapterEditsMixin & EditHelpers & ThisType<EditThis> = {
  ...helpers,

  async editValue(req, signal) {
    const plan = planValueEdit(req.key, req.edit);
    const key = fromBase64Key(req.key);
    this.guardWrites(plan.writes(plan.reads?.map(() => null) ?? []));
    await this.withEditClient(req.database, client =>
      runEditPlan(client, key, plan, 'edit', signal)
    );
    log.debug('value edited', { connectionId: this.connectionId(), edit: req.edit.kind });
    return { applied: true };
  },

  async createKey(req, signal) {
    const plan = planCreateKey(req.key, req.value, req.ttlMs);
    this.guardWrites(plan.writes([]));
    await this.withEditClient(req.database, client =>
      runEditPlan(client, fromBase64Key(req.key), plan, 'create', signal)
    );
    log.debug('key created', { connectionId: this.connectionId(), type: req.value.type });
    return { applied: true };
  },

  async setKeyTtl(req, signal) {
    const key = fromBase64Key(req.key);
    const command: RedisArg[] = req.ttlMs === null ? ['PERSIST', key] : ['PEXPIRE', key, req.ttlMs];
    this.guardWrites([command]);
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const reply = replyText(await sendBinarySafe(client, command));
    if (reply === '1') return { applied: true };
    // PEXPIRE answers 0 only for a missing key; PERSIST also for a key that had no expiry.
    if (req.ttlMs !== null) throw missing();
    const exists = replyText(await sendBinarySafe(client, ['EXISTS', key]));
    if (exists === '0') throw missing();
    return { applied: false };
  },

  async renameKey(req, signal) {
    const key = fromBase64Key(req.key);
    const newKey = fromBase64Key(req.newKey);
    const command: RedisArg[] = [req.overwrite ? 'RENAME' : 'RENAMENX', key, newKey];
    this.guardWrites([command]);
    const client = await this.getMetadataClient(req.database);
    if (this.isClusterMode()) await assertSameSlot(client, key, newKey);
    signal.throwIfAborted();
    let reply: unknown;
    try {
      reply = await sendBinarySafe(client, command);
    } catch (err) {
      if (/no such key/i.test(String((err as Error).message))) throw missing();
      if (errorCode(err) === 'CROSSSLOT') {
        throw redisError('REDIS_CROSSSLOT', 'Both names must be in the same cluster hash slot.');
      }
      throw err;
    }
    if (!req.overwrite && replyText(reply) === '0') {
      throw redisError('REDIS_EXISTS', REDIS_RENAME_EXISTS_MESSAGE);
    }
    log.debug('key renamed', {
      connectionId: this.connectionId(),
      overwrite: req.overwrite === true
    });
    return { applied: true };
  },

  async deleteKey(req, signal) {
    const key = fromBase64Key(req.key);
    const command: RedisArg[] = ['UNLINK', key];
    this.guardWrites([command]);
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    let reply: unknown;
    try {
      reply = await sendBinarySafe(client, command);
    } catch (err) {
      // UNLINK is 4.0+; a server or ACL without it gets DEL, which removes the key the same way.
      if (!isRefusal(err)) throw err;
      reply = await sendBinarySafe(client, ['DEL', key]);
    }
    log.debug('key deleted', { connectionId: this.connectionId() });
    return { applied: replyText(reply) !== '0' };
  }
};
