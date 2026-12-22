import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// Redis exposes logical databases (db0..dbN) and a keyspace rather than relational tables or views.
export const redisSchemaCapabilities: CapsInput<'schema'> = {
  isSystemSchema: () => false,
  entities: {}
};
