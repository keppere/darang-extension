// ──────────────────────────────────────────────
// Sections of a SQLite file connection.
// ──────────────────────────────────────────────

import { Plus, X } from 'lucide-react';
import type { SqliteOptions } from '@ext/dialect-sqlite/shared';
import { Button, Checkbox, Input, SegmentedControl, Select } from '@host/renderer/ui';
import {
  browseForFile,
  FileField,
  Note,
  OptionalNumberInput,
  Row,
  SectionHeading,
  type DbDraft,
  type SectionProps
} from '@host/renderer/connectionDialog';

type Props = SectionProps<DbDraft>;

const SQLITE_FILTERS = [
  { name: 'SQLite databases', extensions: ['db', 'sqlite', 'sqlite3', 's3db', 'sl3'] },
  { name: 'All files', extensions: ['*'] }
];

const inMemory = (draft: DbDraft) => draft.filePath === ':memory:';

export function SqliteFileSection({ draft, patch, errors }: Props) {
  const memory = inMemory(draft);
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="File" />
      <SegmentedControl
        label="Database"
        value={memory ? 'memory' : 'file'}
        onChange={v => patch({ filePath: v === 'memory' ? ':memory:' : '' })}
        options={[
          { value: 'file', label: 'File on this device' },
          { value: 'memory', label: 'In memory (lost on disconnect)' }
        ]}
      />
      {!memory && (
        <FileField
          label="Path"
          value={draft.filePath ?? ''}
          onChange={filePath => patch({ filePath })}
          placeholder="/path/to/database.db"
          hint={
            draft.sqliteOptions?.fileMustExist
              ? 'The file must already exist (see Open mode).'
              : 'A new file is created if nothing is there, unless “File must exist” is on.'
          }
          error={errors.filePath}
          filters={SQLITE_FILTERS}
        />
      )}
      <Note>File connections stay on this device and aren&apos;t synced to your others.</Note>
    </div>
  );
}

export function SqliteOpenModeSection({ draft, patch }: Props) {
  const memory = inMemory(draft);
  const options = draft.sqliteOptions ?? {};
  const set = (p: Partial<SqliteOptions>) => patch({ sqliteOptions: { ...options, ...p } });
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Open mode" />
      <Checkbox
        label="Open read-only"
        checked={!!options.readOnly}
        disabled={memory}
        onChange={e => set({ readOnly: e.target.checked })}
      />
      <Checkbox
        label="File must exist (don't create it)"
        checked={!!options.fileMustExist}
        disabled={memory}
        onChange={e => set({ fileMustExist: e.target.checked })}
      />
      <Checkbox
        label="Enforce foreign keys"
        checked={options.foreignKeys !== false}
        onChange={e => set({ foreignKeys: e.target.checked })}
      />
      <Checkbox
        label="Show internal objects (sqlite_sequence, sqlite_stat1, auto-indexes)"
        checked={!!draft.showSystemObjects}
        onChange={e => patch({ showSystemObjects: e.target.checked })}
      />
      {memory && (
        <span className="field__hint">An in-memory database is always read-write and new.</span>
      )}
    </div>
  );
}

export const openModeSummary = (draft: DbDraft) =>
  draft.sqliteOptions?.readOnly && !inMemory(draft) ? 'read-only' : 'read-write';

const JOURNAL_MODES = ['delete', 'truncate', 'persist', 'memory', 'wal', 'off'];
const SYNC_MODES = ['off', 'normal', 'full', 'extra'];

export function SqlitePragmasSection({ draft, patch }: Props) {
  const options = draft.sqliteOptions ?? {};
  const set = (p: Partial<SqliteOptions>) => patch({ sqliteOptions: { ...options, ...p } });
  const readOnly = !!options.readOnly && !inMemory(draft);
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Pragmas" />
      <Row>
        <div className="flex-1">
          <Select
            label="Journal mode"
            placeholder="Default"
            disabled={readOnly}
            value={options.journalMode ?? ''}
            onChange={e =>
              set({ journalMode: (e.target.value || undefined) as SqliteOptions['journalMode'] })
            }
            options={[
              { value: '', label: 'Default' },
              ...JOURNAL_MODES.map(m => ({ value: m, label: m.toUpperCase() }))
            ]}
          />
        </div>
        <div className="flex-1">
          <Select
            label="Synchronous"
            placeholder="Default"
            disabled={readOnly}
            value={options.synchronous ?? ''}
            onChange={e =>
              set({ synchronous: (e.target.value || undefined) as SqliteOptions['synchronous'] })
            }
            options={[
              { value: '', label: 'Default' },
              ...SYNC_MODES.map(m => ({ value: m, label: m.toUpperCase() }))
            ]}
          />
        </div>
      </Row>
      <Row>
        <div className="flex-1">
          <OptionalNumberInput
            label="Busy timeout (ms)"
            value={options.busyTimeout}
            onChange={busyTimeout => set({ busyTimeout })}
            placeholder="None"
          />
        </div>
        <div className="flex-1">
          <OptionalNumberInput
            label="Cache size"
            value={options.cacheSize}
            onChange={cacheSize => set({ cacheSize })}
            placeholder="Default"
            hint="Pages when positive, KiB when negative."
            min={-1_000_000_000}
          />
        </div>
      </Row>
      {readOnly && (
        <span className="field__hint">
          Journal mode and synchronous aren&apos;t applied read-only.
        </span>
      )}
    </div>
  );
}

export const pragmasSummary = (draft: DbDraft) => draft.sqliteOptions?.journalMode?.toUpperCase();

export function SqliteExtensionsSection({ draft, patch }: Props) {
  const extensions = draft.sqliteExtensions ?? [];
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Extensions" />
      <Checkbox
        label="Allow loadable extensions"
        checked={!!draft.sqliteAllowExtensions}
        onChange={e => patch({ sqliteAllowExtensions: e.target.checked })}
      />
      <Note tone="warning">
        An extension is native code that runs inside Darang. Only load files you trust.
      </Note>
      {draft.sqliteAllowExtensions && (
        <div className="flex flex-col gap-2">
          {extensions.map((ext, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  aria-label={`Extension ${i + 1}`}
                  value={ext}
                  onChange={e =>
                    patch({
                      sqliteExtensions: extensions.map((x, j) => (j === i ? e.target.value : x))
                    })
                  }
                  placeholder="/path/to/extension.so"
                  className="font-mono text-xs"
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title="Remove this extension"
                onClick={() => patch({ sqliteExtensions: extensions.filter((_, j) => j !== i) })}
              >
                <X size={14} />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            size="sm"
            className="self-start"
            onClick={async () => {
              const picked = await browseForFile([
                { name: 'Loadable extensions', extensions: ['so', 'dylib', 'dll'] },
                { name: 'All files', extensions: ['*'] }
              ]);
              if (picked) patch({ sqliteExtensions: [...extensions, picked] });
            }}
          >
            <Plus size={13} /> Add extension…
          </Button>
        </div>
      )}
    </div>
  );
}

export const extensionsSummary = (draft: DbDraft) =>
  draft.sqliteAllowExtensions
    ? String((draft.sqliteExtensions ?? []).filter(Boolean).length)
    : 'off';
