import type { DialectProvider } from '@host/renderer/telemetry';
import { sqliteTelemetryProvider } from '@ext/dialect-sqlite/renderer/family/telemetry';

export function createD1Telemetry(): DialectProvider {
  return sqliteTelemetryProvider;
}
