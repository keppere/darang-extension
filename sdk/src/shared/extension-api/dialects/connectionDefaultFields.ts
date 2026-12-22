import type { ConnectionDefaultField, DefaultControl } from './connectionDefaults';

const SSL_MODES = [
  { value: 'disable', label: 'Disable' },
  { value: 'require', label: 'Require (no validation)' },
  { value: 'verify-ca', label: 'Verify CA' },
  { value: 'verify-full', label: 'Verify full (CA and hostname)' }
] as const;

const ENVIRONMENTS = [
  { value: 'development', label: 'Development' },
  { value: 'staging', label: 'Staging' },
  { value: 'production', label: 'Production' }
] as const;

const CONNECT_TIMEOUT: DefaultControl = { kind: 'number', min: 1, max: 600, unit: 's' };

/** The fields every network database shares. */
export const connectTimeoutField: ConnectionDefaultField = {
  id: 'connectTimeoutSec',
  label: 'Connect timeout',
  description: 'Seconds to wait for the server before giving up.',
  target: 'draft',
  path: 'connectTimeoutSec',
  control: CONNECT_TIMEOUT,
  default: 10
};

export const sslModeField = (
  description: string,
  fallback: 'disable' | 'require' = 'disable'
): ConnectionDefaultField => ({
  id: 'sslMode',
  label: 'SSL / TLS mode',
  description,
  target: 'draft',
  path: 'sslConfig.mode',
  control: { kind: 'select', options: SSL_MODES },
  default: fallback
});

export const environmentField: ConnectionDefaultField = {
  id: 'environment',
  label: 'Environment tag',
  description: 'Advisory only: it changes how loudly Darang warns, never what it allows.',
  target: 'identity',
  path: 'environment',
  control: { kind: 'select', options: ENVIRONMENTS },
  default: 'development'
};
