import type { MenuItem } from '@host/renderer/ui';
import { RefreshIcon, PlusIcon, TrashIcon, ExportIcon, ViewIcon } from '@host/renderer/icons';
import type { DatabaseMenuContext } from '@host/renderer/explorerMenus';
import { errorMessage } from '@shared/utils/errors';

/** One-shot query that reports the key SQLite file/pragma settings as a two-column grid. */
const SQLITE_DB_INFO_SQL = `SELECT 'sqlite_version' AS setting, sqlite_version() AS value
UNION ALL SELECT 'page_count', CAST(page_count AS TEXT) FROM pragma_page_count()
UNION ALL SELECT 'page_size', CAST(page_size AS TEXT) FROM pragma_page_size()
UNION ALL SELECT 'freelist_count', CAST(freelist_count AS TEXT) FROM pragma_freelist_count()
UNION ALL SELECT 'journal_mode', journal_mode FROM pragma_journal_mode()
UNION ALL SELECT 'synchronous', CAST(synchronous AS TEXT) FROM pragma_synchronous()
UNION ALL SELECT 'encoding', encoding FROM pragma_encoding()
UNION ALL SELECT 'auto_vacuum', CAST(auto_vacuum AS TEXT) FROM pragma_auto_vacuum()
UNION ALL SELECT 'user_version', CAST(user_version AS TEXT) FROM pragma_user_version()
UNION ALL SELECT 'application_id', CAST(application_id AS TEXT) FROM pragma_application_id()
UNION ALL SELECT 'foreign_keys', CAST(foreign_keys AS TEXT) FROM pragma_foreign_keys();`;

/** The SQLite file tools on a database node: info, maintenance, backup, import, attach and detach. */
export function sqliteDatabaseMenuItems(context: DatabaseMenuContext): MenuItem[] {
  const { deps, database, isReadOnly, readOnlySuffix } = context;
  const {
    config,
    connectionId,
    dialog,
    openTab,
    refreshDatabase,
    attachedSchemaFor,
    setDatabases
  } = deps;
  const items: MenuItem[] = [];
  const maint = (sql: string, title: string) => ({
    label: title,
    icon: <RefreshIcon />,
    onClick: () => openTab(connectionId, database, sql, title, {})
  });
  // Statements/PRAGMAs run against `main` by default; qualify them when the node is an
  // ATTACH-ed database so maintenance actually hits that file.
  const sch = attachedSchemaFor(database);
  const on = sch === 'main' ? '' : ` "${sch}"`;
  const prag = sch === 'main' ? 'PRAGMA' : `PRAGMA "${sch}".`;
  items.push(
    { divider: true },
    {
      label: 'Database Info',
      icon: <ViewIcon />,
      onClick: () => openTab(connectionId, database, SQLITE_DB_INFO_SQL, 'SQLite Database Info', {})
    },
    {
      label: 'Maintenance',
      icon: <RefreshIcon />,
      children: [
        maint(`VACUUM${on};`, 'Vacuum'),
        maint(`ANALYZE${on};`, 'Analyze'),
        maint(`REINDEX${on};`, 'Reindex'),
        maint(`${prag}optimize;`, 'Optimize'),
        maint(`${prag}integrity_check;`, 'Integrity check'),
        maint(`${prag}quick_check;`, 'Quick check'),
        maint(`${prag}foreign_key_check;`, 'Foreign-key check'),
        maint(`${prag}wal_checkpoint('TRUNCATE');`, 'WAL checkpoint')
      ]
    },
    {
      label: 'Back up database…',
      icon: <ExportIcon />,
      onClick: async () => {
        try {
          // Dynamic: files and databaseFiles reach the host's IPC bridge, which reads `window` at module scope.
          const { showSaveFileDialog } = await import('@host/renderer/files');
          const { backupDatabaseFile } = await import('@host/renderer/databaseFiles');
          const dest = await showSaveFileDialog({
            defaultPath: `${database || 'database'}-backup.db`,
            filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] }]
          });
          if (!dest) return;
          await backupDatabaseFile(connectionId, dest, attachedSchemaFor(database));
          await dialog.alert({
            title: 'Backup complete',
            message: `Database backed up to:\n${dest}`
          });
        } catch (err: unknown) {
          await dialog.alert({ title: 'Backup failed', message: errorMessage(err) });
        }
      }
    },
    { divider: true },
    {
      label: isReadOnly ? `Import CSV / JSON…${readOnlySuffix}` : 'Import CSV / JSON…',
      icon: <PlusIcon />,
      disabled: isReadOnly,
      onClick: async () => {
        if (isReadOnly) return;
        try {
          const { showOpenFileDialog } = await import('@host/renderer/files');
          const { importTabularFile } = await import('@host/renderer/databaseFiles');
          const file = await showOpenFileDialog([
            { name: 'Tabular data', extensions: ['csv', 'tsv', 'json'] },
            { name: 'All Files', extensions: ['*'] }
          ]);
          if (!file) return;
          const suggested =
            file
              .replace(/^.*[\\/]/, '')
              .replace(/\.[^.]*$/, '')
              .replace(/[^A-Za-z0-9_]/g, '_') || 'imported';
          const tableName = await dialog.prompt({
            title: 'Import into table',
            message: 'Target table name:',
            promptPlaceholder: suggested,
            confirmText: 'Continue'
          });
          if (!tableName?.trim()) return;
          const importAs = (mode: 'create' | 'append') =>
            importTabularFile({
              connectionId,
              database,
              filePath: file,
              tableName: tableName.trim(),
              mode,
              schema: attachedSchemaFor(database)
            });
          let mode: 'create' | 'append' = 'create';
          let res;
          try {
            res = await importAs(mode);
          } catch (err) {
            if (!/\btable\b.*already exists/i.test(errorMessage(err))) throw err;
            const append = await dialog.confirm({
              title: 'Table exists',
              message: `"${tableName.trim()}" already exists. Append the file's rows to it?`,
              confirmText: 'Append'
            });
            if (!append) return;
            mode = 'append';
            res = await importAs(mode);
          }
          if (mode === 'create') await refreshDatabase(database);
          await dialog.alert({
            title: 'Import complete',
            message:
              `Inserted ${res.inserted} of ${res.total} row(s) into "${tableName.trim()}".` +
              (res.errors.length ? `\n\nProblems:\n${res.errors.join('\n')}` : '')
          });
        } catch (err: unknown) {
          await dialog.alert({ title: 'Import failed', message: errorMessage(err) });
        }
      }
    },
    {
      label: isReadOnly ? `Attach database…${readOnlySuffix}` : 'Attach database…',
      icon: <PlusIcon />,
      disabled: isReadOnly,
      onClick: async () => {
        if (isReadOnly) return;
        try {
          const { showOpenFileDialog } = await import('@host/renderer/files');
          const { attachDatabaseFile } = await import('@host/renderer/databaseFiles');
          const file = await showOpenFileDialog([
            {
              name: 'SQLite Databases',
              extensions: ['db', 'sqlite', 'sqlite3', 's3db', 'sl3']
            },
            { name: 'All Files', extensions: ['*'] }
          ]);
          if (!file) return;
          const base = file.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
          const suggestion = base.replace(/[^A-Za-z0-9_]/g, '_') || 'attached';
          const alias = await dialog.prompt({
            title: 'Attach database',
            message: 'Alias for the attached database:',
            promptPlaceholder: suggestion,
            confirmText: 'Attach'
          });
          if (!alias?.trim()) return;
          await attachDatabaseFile(connectionId, alias.trim(), file);
          setDatabases(p => [...new Set([...p, alias.trim()])].sort());
        } catch (err: unknown) {
          await dialog.alert({ title: 'Attach failed', message: errorMessage(err) });
        }
      }
    }
  );

  // `database` is an attached alias (not the connection's own file) → offer detach.
  const ownDb = config?.filePath
    ? config.filePath.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '')
    : '';
  if (database && database !== ownDb && database !== ':memory:') {
    items.push({
      label: isReadOnly ? `Detach "${database}"${readOnlySuffix}` : `Detach "${database}"`,
      icon: <TrashIcon />,
      disabled: isReadOnly,
      onClick: async () => {
        if (isReadOnly) return;
        try {
          const { detachDatabaseFile } = await import('@host/renderer/databaseFiles');
          await detachDatabaseFile(connectionId, database);
          setDatabases(p => p.filter(d => d !== database));
        } catch (err: unknown) {
          await dialog.alert({ title: 'Detach failed', message: errorMessage(err) });
        }
      }
    });
  }
  return items;
}
