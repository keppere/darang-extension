import {
  noEnumValues,
  noopPrewarm,
  type CompletionDialectStrategy
} from '@host/renderer/sqlCompletion';

export const redisCompletionStrategy: CompletionDialectStrategy = {
  dialect: 'redis',
  resolveEnumValues: noEnumValues,
  prewarmCaches: noopPrewarm
};
