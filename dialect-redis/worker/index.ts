import { defineWorkerExtension } from '@host/worker/define';
import { isRedisReadOnly, redisCore } from '@ext/dialect-redis/shared';
import { RedisAdapter } from './RedisAdapter';
import { redisWorkerOps, redisWorkerStreams } from './ops';

export { guardRedisCommands, type RedisGuardOptions } from './redisGuard';

export const { core, createAdapter, ops, streams, isReadOnly } = defineWorkerExtension({
  kind: 'dialect',
  core: redisCore,
  createAdapter: () => new RedisAdapter(),
  ops: redisWorkerOps,
  streams: redisWorkerStreams,
  isReadOnly: config => isRedisReadOnly(config)
});
