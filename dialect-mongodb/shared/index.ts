import {
  defineDialectCore,
  GENERIC_SQL_VALUE_STRATEGY,
  type DialectCore
} from '@host/shared/dialects';
import { manifest } from '../manifest';
import { mongoConnectionCapabilities } from './caps/connection';
import { mongoConnectionDefaults } from './caps/connectionDefaults';
import { mongoExportCapabilities } from './caps/export';
import { mongoIntrospectionLog } from './caps/introspectionLog';
import { mongoQueryExecution } from './caps/queryExecution';
import { mongoSchemaCapabilities } from './caps/schema';
import { mongoSqlSyntaxCapabilities } from './caps/sqlSyntax';
import { mongoTerminology } from './caps/terminology';
import {
  keepOwnMongoOptions,
  sanitizeMongoNetworkOptions,
  validateMongoNetwork
} from './mongoConfig';
import { classifyMongoConnectError } from './mongoErrors';
import { checkMongoReadOnlyQuery } from './mongoReadOnly';
import { redactMongoQuery } from './mongoRedactor';
import { describeMongoUri, formatMongoUri, parseMongoUri } from './mongoUri';

export const mongoCore: DialectCore<'mongodb'> = defineDialectCore<'mongodb'>({
  manifest,
  id: 'mongodb',
  caps: {
    connection: mongoConnectionCapabilities,
    connectionDefaults: mongoConnectionDefaults,
    schema: mongoSchemaCapabilities,
    sqlSyntax: mongoSqlSyntaxCapabilities,
    export: mongoExportCapabilities,
    terminology: mongoTerminology,
    queryExecution: mongoQueryExecution,
    introspectionLog: mongoIntrospectionLog
  },
  sqlValue: GENERIC_SQL_VALUE_STRATEGY,
  previewBuilders: () => '',
  typeKeywords: [],
  isPrimaryIndex: index => index.name === '_id_',
  classifyConnectError: classifyMongoConnectError,
  readOnlyGuard: (query, mode) => (mode === 'mongo' ? checkMongoReadOnlyQuery(query) : undefined),
  redactQuery: redactMongoQuery,
  parameterlessQueryModes: ['mongo'],
  // The connection test names the servers that did not answer.
  providesConnectionNote: true,
  order: { navigator: 90, picker: 90, settings: 90 },
  settingsPage: {
    intro:
      'Defaults for new MongoDB connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
    terms: ['mongodb', 'mongo', 'atlas', 'document', 'bson']
  },
  connectionInput: {
    parseUri: parseMongoUri,
    formatUri: formatMongoUri,
    uriSchemes: ['mongodb', 'mongodb+srv'],
    extractParsedOptions: info => (info.mongoOptions ? { mongoOptions: info.mongoOptions } : {}),
    mergePrefill: keepOwnMongoOptions,
    sanitizeNetworkOptions: sanitizeMongoNetworkOptions,
    validateNetwork: validateMongoNetwork,
    describeDetected: describeMongoUri
  }
});

export * from './mongoConfig';
export * from './mongoErrors';
export * from './mongoGuard';
export * from './mongoRedactor';
export * from './mongoUri';
export * from './mongoUriOptions';
