import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// Values reflect real Elasticsearch behavior (network connection, default port 9200, "http" URI scheme gated by ssl).
// supportsServerStats is false until ElasticsearchAdapter implements getServerStats() (real
// telemetry provider is a documented fast-follow, not v1) — true here without an implementation
// makes the StatusBar call a method that doesn't exist on every connected session, surfacing
// "Method getServerStats is not implemented on the database adapter" in the console every time.
export const elasticsearchConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'network',
  defaultPort: 9200,
  connectionStringProtocol: 'http',
  supportsRichSslConfig: true,
  supportsServerStats: true,
  defaultDatabasePlaceholder: 'None',
  credentials: () => ({ user: 'optional', passwordless: false }),
  connectionStringSecureProtocol: 'https'
};
