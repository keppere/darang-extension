// ──────────────────────────────────────────────
// queryModes.ts — Renderer contribution for the `redis` query mode.
// ──────────────────────────────────────────────

import type { QueryMode } from '@host/shared/dialects/queryExecution';
import type { DialectQueryModeContribution } from '@host/renderer/dialects';
import {
  assessRedisRisk,
  checkRedisReadOnlyQuery,
  getRedisBlockAtLine,
  parseRedisConsoleBlocks,
  redisConfirmDangerous
} from '@ext/dialect-redis/shared';
import { createRedisCompletionProviders } from './redisCompletion';
import { confirmRedisCommand } from './redisConfirm';
import { REDIS_MONARCH_TOKENIZER } from './redisTokenizerMonarch';

export const redisQueryModes: Partial<Record<QueryMode, DialectQueryModeContribution>> = {
  redis: {
    label: 'Redis',
    description: 'Redis command console',
    supportsParameters: false,
    monacoLanguage: 'redis',
    monarchTokenizer: REDIS_MONARCH_TOKENIZER,
    registerCompletion: createRedisCompletionProviders,
    formatTooltip: 'Redis commands are not auto-formatted',
    formatUnsupportedReason: 'Redis commands are not auto-formatted.',
    console: {
      parseBlocks: parseRedisConsoleBlocks,
      getBlockAtLine: getRedisBlockAtLine
    },
    assessRisk: (query, config) => {
      const verdict = assessRedisRisk(query);
      const risk =
        verdict.risk === 'destructive' && !redisConfirmDangerous(config)
          ? checkRedisReadOnlyQuery(query).allowed
            ? 'read'
            : 'write'
          : verdict.risk;
      return {
        risk,
        ...(verdict.command ? { method: verdict.command } : {})
      };
    },
    destructiveConfirm: confirmRedisCommand,
    runLabels: {
      mainTitlePrefix: 'Run Redis command under cursor',
      currentLabel: 'Run Current Command',
      currentTitlePrefix: 'Run Redis command under cursor',
      allLabel: 'Run All Commands',
      allTitlePrefix: 'Run all Redis commands'
    }
  }
};
