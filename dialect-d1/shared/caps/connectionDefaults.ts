import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

/** D1 is reached through the Cloudflare API; the account id and token are per connection, sealed under the master key. */
export const d1ConnectionDefaults: ConnectionDefaultsCapabilities<'d1'> = {
  dialect: 'd1',
  fields: [
    {
      id: 'showSystemObjects',
      label: 'Show internal tables',
      description: 'sqlite_* and _cf_* tables in the explorer.',
      target: 'draft',
      path: 'showSystemObjects',
      control: { kind: 'toggle' },
      default: false
    }
  ]
};
