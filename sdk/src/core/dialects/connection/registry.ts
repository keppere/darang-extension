import type { DialectId } from '@shared/types/connection.types';
import type { ConnectionCapabilities } from './types';
import { dialectCaps } from '@host/shared/dialects/registry';

export function getConnectionCapabilities(dialect: DialectId): ConnectionCapabilities {
  return dialectCaps(dialect, 'connection');
}
