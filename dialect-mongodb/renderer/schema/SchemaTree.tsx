import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { VirtualTree } from '@host/renderer/ui';
import { schemaRows, type SchemaRow } from '@ext/dialect-mongodb/shared/schemaRows';
import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import { useOpenNodes } from '../documents/openNodes';
import { treeKey } from '../documents/treeNavigation';

const INDENT_PX = 16;
/** The header and every line share it, so the columns line up. */
const COLUMNS = 'grid grid-cols-[minmax(0,5fr)_minmax(0,4fr)_7.5rem_minmax(0,6fr)] gap-3 px-3';

export function SchemaTree({
  analysis,
  isVisible
}: {
  readonly analysis: MongoSchemaAnalysis;
  readonly isVisible: boolean;
}) {
  const treeId = useId();
  const { isOpenTo, toggle } = useOpenNodes();
  const [selectedId, setSelectedId] = useState<string>();
  const rows = useMemo(
    () => schemaRows(analysis.schema, analysis.examples, isOpenTo(0)),
    [analysis, isOpenTo]
  );
  const selectedAt = rows.findIndex(row => row.id === selectedId);

  const handleKeyDown = (event: KeyboardEvent) => {
    const result = treeKey(event.key, rows, selectedId);
    if (!result) return;
    event.preventDefault();
    if (result.kind === 'select') setSelectedId(result.id);
    else toggle(result.id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className={`${COLUMNS} border-border-subtle text-text-muted border-b py-1 text-xs`}
        aria-hidden="true"
      >
        <span>Field</span>
        <span>Types</span>
        <span>Present</span>
        <span>Examples</span>
      </div>
      <div
        role="tree"
        aria-label="Fields"
        aria-activedescendant={selectedAt === -1 ? undefined : `${treeId}-${selectedId}`}
        tabIndex={0}
        data-testid="mongo-schema-tree"
        className="min-h-0 flex-1"
        onKeyDown={handleKeyDown}
      >
        <VirtualTree
          rows={rows}
          getRowId={row => row.id}
          renderRow={row => (
            <div
              id={`${treeId}-${row.id}`}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-selected={row.id === selectedId}
              aria-expanded={row.toggle && row.toggle === 'open'}
              data-testid="mongo-schema-field"
              data-path={row.id}
              className={row.id === selectedId ? 'bg-bg-active' : 'hover:bg-bg-hover'}
              onClick={() => setSelectedId(row.id)}
              onDoubleClick={() => row.toggle && toggle(row.id)}
            >
              <FieldRow row={row} onToggle={toggle} />
            </div>
          )}
          estimateRowSize={() => 26}
          isVisible={isVisible}
          scrollToIndex={selectedAt}
          className="h-full overflow-y-auto"
        />
      </div>
    </div>
  );
}

const NAME_STYLES: Readonly<Record<SchemaRow['kind'], string>> = {
  field: 'text-text-primary',
  items: 'text-text-muted italic',
  dataKeys: 'text-text-muted italic'
};

/** What stands for many values has no name of its own. */
const PLACEHOLDERS: Partial<Record<SchemaRow['kind'], string>> = {
  items: 'each item',
  dataKeys: 'each key'
};

function FieldRow({
  row,
  onToggle
}: {
  readonly row: SchemaRow;
  readonly onToggle: (id: string) => void;
}) {
  const Chevron = row.toggle === 'open' ? ChevronDown : ChevronRight;
  const examples = row.examples.join(', ');
  const types = row.types
    .map(({ label, share }) => (share ? `${label} ${share}` : label))
    .join(', ');
  return (
    <div className={`${COLUMNS} h-6.5 cursor-default items-center text-xs`}>
      <div
        className="flex min-w-0 items-center gap-1 font-mono"
        style={{ paddingLeft: row.depth * INDENT_PX }}
      >
        {/* Decorative: the row says whether it is open, and the arrow keys and Enter do the same. */}
        <span
          className="text-text-muted flex w-4 shrink-0 justify-center"
          aria-hidden="true"
          data-testid="mongo-schema-toggle"
          onClick={() => row.toggle && onToggle(row.id)}
        >
          {row.toggle && <Chevron size={12} />}
        </span>
        <span className={`truncate ${NAME_STYLES[row.kind]}`} title={row.id}>
          {PLACEHOLDERS[row.kind] ?? row.name}
        </span>
      </div>
      <div className="truncate" title={types}>
        {row.types.map(({ label, share }, at) => (
          <span key={label} className="text-text-secondary">
            {at > 0 && ', '}
            {label}
            {share && <span className="text-text-muted"> {share}</span>}
          </span>
        ))}
      </div>
      {row.presence ? (
        <div className="flex items-center gap-2" title={row.presence.detail}>
          <span className="bg-bg-active h-1 w-10 shrink-0 overflow-hidden rounded-full">
            <span
              className="bg-accent block h-full"
              style={{ width: `${row.presence.ratio * 100}%` }}
            />
          </span>
          <span className="text-text-secondary tabular-nums">{row.presence.text}</span>
        </div>
      ) : (
        <span />
      )}
      <div className="text-text-secondary truncate font-mono" title={examples}>
        {examples}
      </div>
    </div>
  );
}
