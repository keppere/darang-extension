import { TableInfo, ColumnInfo } from '@shared/types/query.types';

interface TableSchema {
    table: TableInfo;
    columns: ColumnInfo[];
}

export type { TableSchema as T };
