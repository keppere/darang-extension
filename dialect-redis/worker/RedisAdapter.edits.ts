// ──────────────────────────────────────────────
// RedisAdapter — the key browser's writes. Each save runs on its own leased
// client (D3a): `WATCH`, the plan's checks against what the editor loaded, then `MULTI … EXEC`. A check that fails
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
  REDIS_KEY_MISSING_MESSAGE,
  type RedisCreateKeyRequest,
  type RedisEditResult,
  type RedisSaveKeyRequest
} from '@ext/dialect-redis/shared/redisEdits';
import type { RedisKeyRequest } from '@ext/dialect-redis/shared/redisKeys';
import type { ManagedRedisClient, RedisAdapterCore } from './RedisAdapter.core';
import { fromBase64Key, replyText } from './redisBytes';
import { isRefusal, sendBinarySafe, sendOptional } from './redisCommand';
import {
  guardArgs,
  planCreateKey,
  planKeySave,
  type RedisArg,
  type RedisCheckFailure,
  type RedisEditPlan
} from './redisEditPlan';
import { guardRedisCommands } from './redisGuard';

const log = rootLog.child('redis-edit');

function conflict(): Error {
  return redisError('REDIS_CONFLICT', REDIS_CONFLICT_MESSAGE);
}

function checkFailed(failure: RedisCheckFailure): Error {
  switch (failure) {
    case 'conflict':
      return conflict();
    case 'exists':
      return redisError('REDIS_EXISTS', REDIS_FIELD_EXISTS_MESSAGE);
    case 'nameTaken':
      return redisError('REDIS_EXISTS', REDIS_KEY_EXISTS_MESSAGE);
    case 'missing':
      return redisError('REDIS_MISSING', REDIS_KEY_MISSING_MESSAGE);
  }
}

/**
 * Runs `plan` on `client` as one optimistic transaction. A `WRONGTYPE` while checking means the key was replaced by
 * another type since it was loaded, so it is a conflict too.
 */
async function runEditPlan(
  client: ManagedRedisClient,
  plan: RedisEditPlan,
  signal: AbortSignal
): Promise<unknown[]> {
  await sendBinarySafe(client, ['WATCH', ...plan.watch]);
  let inMulti = false;
  try {
    // Sent together, so a save with hundreds of edits is one round trip; judged in order.
    const replies = await Promise.allSettled(
      plan.checks.map(check => sendBinarySafe(client, check.read))
    );
    plan.checks.forEach((check, i) => {
      const reply = replies[i];
      if (reply.status === 'rejected') {
        throw errorCode(reply.reason) === 'WRONGTYPE' ? conflict() : reply.reason;
      }
      if (!check.holds(reply.value)) throw checkFailed(check.failure ?? 'conflict');
    });
    signal.throwIfAborted();
    const readReplies = await Promise.all(
      (plan.reads ?? []).map(read => sendOptional(client, read))
    );
    const writes = plan.writes(readReplies);
    signal.throwIfAborted();
    await sendBinarySafe(client, ['MULTI']);
    inMulti = true;
    const queued = await Promise.allSettled(writes.map(write => sendBinarySafe(client, write)));
    const refused = queued.find(reply => reply.status === 'rejected');
    if (refused) throw refused.reason;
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
  saveKey(req: RedisSaveKeyRequest, signal: AbortSignal): Promise<RedisEditResult>;
  createKey(req: RedisCreateKeyRequest, signal: AbortSignal): Promise<RedisEditResult>;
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
async function assertSameSlot(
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

  async saveKey(req, signal) {
    const plan = planKeySave(req);
    this.guardWrites(plan.writes(plan.reads?.map(() => null) ?? []));
    await this.withEditClient(req.database, async client => {
      if (req.newKey !== undefined && this.isClusterMode()) {
        await assertSameSlot(client, fromBase64Key(req.key), fromBase64Key(req.newKey));
      }
      await runEditPlan(client, plan, signal);
    });
    log.debug('key saved', {
      connectionId: this.connectionId(),
      type: req.type,
      edits: req.edits.length,
      isRenamed: req.newKey !== undefined
    });
    return { applied: true };
  },

  async createKey(req, signal) {
    const plan = planCreateKey(req.key, req.value, req.ttlMs);
    this.guardWrites(plan.writes([]));
    await this.withEditClient(req.database, client => runEditPlan(client, plan, signal));
    log.debug('key created', { connectionId: this.connectionId(), type: req.value.type });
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
