// ──────────────────────────────────────────────
// Sections of a DuckDB file connection. Like SQLite it is a file on this device, but its options are the
// engine's own (open mode, extensions, resources, the storage format a new file is written in).
// ──────────────────────────────────────────────

import { Checkbox, Input, SegmentedControl, Select } from '@host/renderer/ui';
import {
  FileField,
  Note,
  OptionalNumberInput,
  Row,
  SectionHeading,
  parseConnectionString,
  type DbDraft,
  type SectionProps
} from '@host/renderer/connectionDialog';
import type { DuckdbOptions } from '@ext/dialect-duckdb/shared';

type Props = SectionProps<DbDraft>;

const DUCKDB_FILTERS = [
  { name: 'DuckDB databases', extensions: ['duckdb', 'ddb', 'db'] },
  { name: 'All files', extensions: ['*'] }
];

const inMemory = (draft: DbDraft) => draft.filePath === ':memory:';

/** `storage_compatibility_version` values offered for a file that does not exist yet. */
const STORAGE_VERSIONS = [
  { value: '', label: 'Latest (DuckDB 2.0 and newer only)' },
  { value: 'v1.4.0', label: 'v1.4.0 (readable by DuckDB 1.4 and newer)' },
  { value: 'v1.0.0', label: 'v1.0.0 (readable by DuckDB 1.0 and newer)' }
];

export function DuckdbFileSection({ draft, patch, errors }: Props) {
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
          onChange={raw => {
            if (raw.startsWith('duckdb://') || raw.startsWith('duckdb:')) {
              const parsed = parseConnectionString(raw);
              if (parsed?.filePath) {
                patch({
                  filePath: parsed.filePath,
                  ...(parsed.duckdbOptions
                    ? { duckdbOptions: { ...(draft.duckdbOptions ?? {}), ...parsed.duckdbOptions } }
                    : {})
                });
                return;
              }
            }
            patch({ filePath: raw });
          }}
          placeholder="/path/to/database.duckdb"
          hint={
            draft.duckdbOptions?.fileMustExist
              ? 'The file must already exist (see Options).'
              : 'A new file is created if nothing is there, unless “File must exist” is on.'
          }
          error={errors.filePath}
          filters={DUCKDB_FILTERS}
        />
      )}
      <Note>
        File connections stay on this device and aren&apos;t synced to your others. Only one
        application can have a DuckDB file open for writing at a time. DuckDB uses the file name up
        to the first dot as the database catalog name.
      </Note>
    </div>
  );
}

export function DuckdbOptionsSection({ draft, patch }: Props) {
  const memory = inMemory(draft);
  const options = draft.duckdbOptions ?? {};
  const set = (p: Partial<DuckdbOptions>) => patch({ duckdbOptions: { ...options, ...p } });
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Options" />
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
      {memory && (
        <span className="field__hint">An in-memory database is always read-write and new.</span>
      )}
      <Select
        label="Format of a new file"
        value={options.storageVersion ?? ''}
        disabled={memory || !!options.readOnly}
        onChange={e => set({ storageVersion: e.target.value || undefined })}
        options={STORAGE_VERSIONS}
      />
      {!memory && !options.storageVersion && (
        <Note tone="warning">
          A file created in the latest format can&apos;t be opened by a DuckDB older than 2.0, such
          as the one in your terminal. Pick an older format if you share the file.
        </Note>
      )}
      <Row>
        <div className="flex-1">
          <OptionalNumberInput
            label="Threads"
            value={options.threads}
            onChange={threads => set({ threads })}
            placeholder="One per core"
            min={1}
          />
        </div>
        <div className="flex-1">
          <Input
            label="Memory limit"
            value={options.memoryLimit ?? ''}
            onChange={e => set({ memoryLimit: e.target.value.trim() || undefined })}
            placeholder="Default"
            hint="For example 4GB or 80%."
            spellCheck={false}
          />
        </div>
      </Row>
      <Checkbox
        label="Allow DuckDB to download and install extensions"
        checked={!!options.allowExtensionInstall}
        onChange={e => set({ allowExtensionInstall: e.target.checked })}
      />
      {options.allowExtensionInstall && (
        <Note tone="warning">
          Extensions are code. With this on, a query that needs one (httpfs, spatial…) downloads it
          from extensions.duckdb.org and runs it with the same access as Darang.
        </Note>
      )}
    </div>
  );
}

export const duckdbOptionsSummary = (draft: DbDraft) =>
  draft.duckdbOptions?.readOnly && !inMemory(draft) ? 'read-only' : 'read-write';
