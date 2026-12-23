import type { TableDefinition } from '@shared/types/query.types';

export type PreviewBuilder = (
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition: TableDefinition | undefined,
  schema: string | undefined,
  serverVersion: string | undefined
) => string;
