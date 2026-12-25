import { UnsupportedTelemetryProvider } from '@host/renderer/telemetry';

/**
 * The host's telemetry views ask with query texts, and the assistant is given what they read. For MongoDB that would be
 * running commands and log lines with the values of documents in them. So the pack has tabs of its own (`insights/`), which
 * ask for ops, and the host's views and the assistant get nothing here.
 */
export class MongoTelemetryProvider extends UnsupportedTelemetryProvider {
  constructor() {
    super('MongoDB');
  }
}
