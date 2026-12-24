import { defineMainExtension } from '@host/main/define';
import {
  REDIS_READ_STATEMENT,
  REDIS_SAMPLE_TARGET,
  redisCore,
  redisSampleQuery,
  redisSampleRecords
} from '@ext/dialect-redis/shared';
import {
  commonExportStrategy,
  defaultRunFileDbOps,
  selectAllExportRows,
  type DialectMain
} from '@host/main/dialects';
import { registerRedisHandlers } from './handlers';

// Schema export and backup are off by capability (caps/export.ts), so the common strategy is never asked
// to write Redis objects.
export const redisMain: DialectMain = {
  exportDialect: commonExportStrategy,
  exportSelect: selectAllExportRows,
  runFileDbOps: defaultRunFileDbOps,
  aiProfile: {
    label: 'Redis / Valkey (commands, not SQL)',
    rules: [
      'This connection is a Redis or Valkey server, not a SQL database. Never write SQL statements against it.',
      'Use Redis commands (one per line), preferring bounded or incremental reads (SCAN, HSCAN, SSCAN, ZRANGE with range bounds, LRANGE with bounds, XREVRANGE with COUNT).',
      'Never run KEYS *, FLUSHDB, FLUSHALL, MONITOR or DEBUG on a server without explicit user confirmation.'
    ],
    reads: {
      statement: REDIS_READ_STATEMENT,
      sample: pattern => ({
        query: redisSampleQuery(pattern),
        records: redisSampleRecords
      }),
      sampleTarget: REDIS_SAMPLE_TARGET
    }
  }
};

export const redisMainExtension = defineMainExtension({
  kind: 'dialect',
  core: redisCore,
  main: redisMain,
  activate: registerRedisHandlers
});

export const redisMainPack = redisMainExtension.pack;
