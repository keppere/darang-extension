import type { IndexInfo } from '@shared/types/query.types';

export function isSqliteFamilyPrimaryIndex(index: IndexInfo): boolean {
  return index.name.startsWith('sqlite_autoindex_');
}
