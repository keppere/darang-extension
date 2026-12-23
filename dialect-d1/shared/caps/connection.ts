import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// Cloudflare D1 connects over Cloudflare's REST API (an apiToken, optionally an accountId), not a
// host/port socket — there's no connection-string URI form and no SSL mode to configure (the
// API call itself is always HTTPS, handled by the Cloudflare client, not user-configurable here).
export const d1ConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'api-token',
  hasDatabases: true,
  defaultDatabasePlaceholder: 'None',
  credentials: () => ({ user: 'none', passwordless: false })
};
