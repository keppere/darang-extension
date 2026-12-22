import { UnsupportedTelemetryProvider } from '@host/renderer/telemetry';

// Elasticsearch has cluster health, node stats, and index stats, but telemetry support is a fast-follow
// in the integration plan. This placeholder stands in until a dedicated telemetry provider is built.
export class ElasticsearchProvider extends UnsupportedTelemetryProvider {
  constructor() {
    super('Elasticsearch');
  }
}
