import { ConnectionConfig } from '@shared/types/connection.types';
import { ImportCell } from '@shared/types/ipc.types';
export { ImportCell } from '@shared/types/ipc.types';
import { TabularImportResult } from '@shared/types/jobProtocol.types';
export { TabularImportResult } from '@shared/types/jobProtocol.types';
import { ColumnInfo } from '@shared/types/query.types';

type ImportConnection = Pick<ConnectionConfig, 'id' | 'name' | 'dialect' | 'environment'>;
type ImportColumn = Pick<ColumnInfo, 'name' | 'type' | 'nullable' | 'defaultValue' | 'isPrimaryKey' | 'isAutoIncrement'>;
interface ImportTarget {
    connectionId: string;
    database: string;
    table: string;
}
/** The selected workspace's connected databases that rows can be appended to. A read-only one is not among them. */
declare function useImportConnections(): readonly ImportConnection[];
declare const listImportDatabases: (connectionId: string) => Promise<string[]>;
/** The tables of a database, without its views. */
declare function listImportTables(connectionId: string, database: string): Promise<string[]>;
/** The columns a value can be given for: not the ones the database computes. */
declare function listImportColumns({ connectionId, database, table }: ImportTarget): Promise<ImportColumn[]>;
/**
 * Appends rows, each aligned to `columns`, and says how many went in and what failed. `undefined` when the user declined.
 * Give a number as text to keep its digits: the column's type decides what is stored.
 */
declare function importRows({ connectionId, database, table }: ImportTarget, columns: string[], rows: ImportCell[][]): Promise<TabularImportResult | undefined>;

export { importRows, listImportColumns, listImportDatabases, listImportTables, useImportConnections };
export type { ImportColumn, ImportConnection, ImportTarget };
