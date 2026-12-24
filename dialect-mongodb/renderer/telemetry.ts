import { UnsupportedTelemetryProvider } from '@host/renderer/telemetry';

/** The provider's queries are SQL text. Server statistics for MongoDB need commands instead, which do not run yet. */
export class MongoTelemetryProvider extends UnsupportedTelemetryProvider {
  constructor() {
    super('MongoDB');
  }
}
