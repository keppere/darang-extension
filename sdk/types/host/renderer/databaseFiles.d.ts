import { IpcRequest } from '@shared/types/ipc.types';

/** Back up an attached or main file database through the IPC bridge. */
declare function backupDatabaseFile(connectionId: string, destPath: string, database?: string): Promise<void>;
/** Attach a database file under an alias on an open connection. */
declare function attachDatabaseFile(connectionId: string, alias: string, filePath: string): Promise<void>;
/** Detach an attached database alias from an open connection. */
declare function detachDatabaseFile(connectionId: string, alias: string): Promise<void>;
/** Import a CSV, TSV, or JSON file into a table. */
declare function importTabularFile(req: IpcRequest<'data:import-file'>): Promise<{
    inserted: number;
    total: number;
    columns: string[];
    errors: string[];
}>;

export { attachDatabaseFile, backupDatabaseFile, detachDatabaseFile, importTabularFile };
