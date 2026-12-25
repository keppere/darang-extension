// ──────────────────────────────────────────────
// The connection dialog's staged test result: which step of getting connected
// passed, failed or never ran.
// ──────────────────────────────────────────────

export type TestStepId =
  // database connections
  | 'tunnel'
  | 'resolve'
  | 'connect'
  | 'tls'
  | 'login'
  | 'database'
  | 'file'
  | 'api'
  // Remote hosts
  | 'reach'
  | 'hostkey'
  // Clusters
  | 'kubeconfig'
  | 'plugin'
  | 'identity'
  | 'permissions';

export interface TestStep {
  id: TestStepId;
  label: string;
  state: 'ok' | 'failed' | 'skipped';
}

export interface ConnectionTestResult {
  success: boolean;
  error?: string;
  /** Absent from a main process that predates staged results. */
  steps?: TestStep[];
  serverVersion?: string;
  latencyMs?: number;
  /** Something true about a passing test worth saying (a database file that doesn't exist yet). */
  note?: string;
}
