import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import { GENERIC_SQL_VALUE_STRATEGY, type DialectCore } from '@host/shared/dialects';
import { redisConnectionCapabilities } from './caps/connection';
import { redisConnectionDefaults } from './caps/connectionDefaults';
import { redisExportCapabilities } from './caps/export';
import { redisIntrospectionLog } from './caps/introspectionLog';
import { redisQueryExecution } from './caps/queryExecution';
import { redisSchemaCapabilities } from './caps/schema';
import { redisSqlSyntaxCapabilities } from './caps/sqlSyntax';
import { redisTableEditorCapabilities } from './caps/tableEditor';
import { redisTerminology } from './caps/terminology';
import { redisTriggerEditorCapabilities } from './caps/triggerEditor';
import { redisViewEditorCapabilities } from './caps/viewEditor';
import { sanitizeRedisNetworkOptions } from './redisConfig';
import { parseRedisUri } from './redisConnectionString';
import { classifyRedisConnectError } from './redisErrors';
import { checkRedisReadOnlyQuery } from './redisCommandClassifier';
import { redactRedisCommandText } from './redisRedactor';

export const REDIS_TYPE_KEYWORDS: readonly string[] = [
  'string',
  'hash',
  'list',
  'set',
  'zset',
  'stream',
  'ReJSON-RL'
];

export const redisCore: DialectCore<'redis'> = defineDialectCore<'redis'>({
  manifest,
  id: 'redis',
  caps: {
    connection: redisConnectionCapabilities,
    connectionDefaults: redisConnectionDefaults,
    schema: redisSchemaCapabilities,
    sqlSyntax: redisSqlSyntaxCapabilities,
    tableEditor: redisTableEditorCapabilities,
    triggerEditor: redisTriggerEditorCapabilities,
    viewEditor: redisViewEditorCapabilities,
    export: redisExportCapabilities,
    terminology: redisTerminology,
    queryExecution: redisQueryExecution,
    introspectionLog: redisIntrospectionLog
  },
  sqlValue: GENERIC_SQL_VALUE_STRATEGY,
  previewBuilders: () => '',
  typeKeywords: REDIS_TYPE_KEYWORDS,
  isPrimaryIndex: () => false,
  classifyConnectError: classifyRedisConnectError,
  readOnlyGuard: (query, mode) => (mode === 'redis' ? checkRedisReadOnlyQuery(query) : undefined),
  redactQuery: (query, mode) => (!mode || mode === 'redis' ? redactRedisCommandText(query) : query),
  queryModeLineCommentPrefixes: { redis: ['#'] },
  parameterlessQueryModes: ['redis'],
  // Sentinel mode names the master it reached in the connection test.
  providesConnectionNote: true,
  order: { navigator: 80, picker: 80, settings: 80 },
  settingsPage: {
    intro:
      'Defaults for new Redis and Valkey connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
    terms: ['redis', 'valkey', 'resp', 'key-value', 'cache']
  },
  connectionInput: {
    parseUri: parseRedisUri,
    uriSchemes: ['redis', 'rediss', 'redis+sentinel'],
    extractParsedOptions: info => (info.redisOptions ? { redisOptions: info.redisOptions } : {}),
    sanitizeNetworkOptions: sanitizeRedisNetworkOptions,
    describeDetected: ({ host, port, database }) =>
      `Redis on ${host}${port ? `:${port}` : ''}${database ? `, ${database}` : ''}`
  }
});

export * from './redisAssistant';
export * from './redisCommandCatalog';
export * from './redisCommandClassifier';
export * from './redisConfig';
export * from './redisConnectErrors';
export * from './redisConnectionString';
export * from './redisErrors';
export * from './redisInfo';
export * from './redisNodes';
export * from './redisPubsub';
export * from './redisRedactor';
export * from './redisReplyMapper';
export * from './redisTokenizer';
