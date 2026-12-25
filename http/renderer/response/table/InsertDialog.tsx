import { useMemo, useReducer } from 'react';
import { Button, Dialog, Select } from '@host/renderer/ui';
import {
  importRows,
  listImportColumns,
  listImportDatabases,
  listImportTables,
  useImportConnections,
  type ImportColumn,
  type ImportTarget
} from '@host/renderer/tableImport';
import {
  columnsLeftEmpty,
  countMaskedRows,
  matchColumns,
  rowsToInsert,
  withTarget,
  type ColumnMapping,
  type MaskedChoice
} from '@ext/http/shared/insertPlan';
import type { ReplyRows } from '@ext/http/shared/replyTable';
import { errorMessage } from '@shared/utils/errors';
import { EMPTY_DRAFT, insertReducer, type InsertPhase } from './insertDraft';
import { useLoaded } from './useLoaded';

/** No column has this name. An empty value would show the select's placeholder. */
const NOT_INSERTED = '\u0000';

const MASKED_CHOICES: { value: MaskedChoice; label: string }[] = [
  { value: 'leave-out-rows', label: 'Leave those rows out' },
  { value: 'null', label: 'Insert NULL instead' },
  { value: 'as-shown', label: 'Insert the dots as they are shown' }
];

const rowsText = (count: number): string =>
  `${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'}`;

const optionsOf = (names: readonly string[] | undefined) =>
  (names ?? []).map(name => ({ value: name, label: name }));

interface MappingFieldsProps {
  names: readonly string[];
  mapping: ColumnMapping;
  targets: readonly ImportColumn[];
  isDisabled: boolean;
  onChange: (mapping: ColumnMapping) => void;
}

function MappingFields({ names, mapping, targets, isDisabled, onChange }: MappingFieldsProps) {
  const options = [
    { value: NOT_INSERTED, label: 'Not inserted' },
    ...targets.map(({ name, type }) => ({ value: name, label: type ? `${name} (${type})` : name }))
  ];
  return (
    <div role="group" aria-label="Columns" className="flex max-h-72 flex-col gap-1 overflow-y-auto">
      {names.map((name, index) => (
        <div key={name} className="grid grid-cols-2 items-center gap-2">
          <span className="text-text-primary truncate font-mono text-xs" title={name}>
            {name}
          </span>
          <Select
            size="sm"
            aria-label={`Column for ${name}`}
            disabled={isDisabled}
            value={mapping[index] ?? NOT_INSERTED}
            options={options}
            onChange={({ target: { value } }) =>
              onChange(withTarget(mapping, index, value === NOT_INSERTED ? undefined : value))
            }
          />
        </div>
      ))}
    </div>
  );
}

function Outcome({ phase }: { phase: Extract<InsertPhase, { kind: 'done' }> }) {
  const { inserted, total, errors } = phase;
  return (
    <div role="status" data-testid="http-insert-result" className="text-sm">
      <p className="text-text-primary m-0">
        {inserted === total
          ? `${rowsText(inserted)} inserted.`
          : `${inserted.toLocaleString()} of ${rowsText(total)} inserted.`}
      </p>
      {errors.length > 0 && (
        <ul className="text-error m-0 mt-2 max-h-48 list-disc overflow-y-auto pl-5">
          {errors.map((error, index) => (
            // They never change, and two can be the same.
            <li key={index}>{error}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface InsertDialogProps {
  table: ReplyRows;
  onClose: () => void;
}

/** Where the rows of a reply go: a table of a connected database, and which of its columns gets what. */
export function InsertDialog({ table: { columns, rows, rowCount }, onClose }: InsertDialogProps) {
  const [draft, dispatch] = useReducer(insertReducer, EMPTY_DRAFT);
  const { phase, masked } = draft;
  const connections = useImportConnections();
  // One that was closed since it was chosen is not there any more.
  const chosen = connections.find(({ id }) => id === draft.connectionId);
  const connectionId = (chosen ?? (connections.length === 1 ? connections[0] : undefined))?.id;

  const databases = useLoaded(connectionId, () => listImportDatabases(connectionId ?? ''));
  const names = databases.isLoading ? undefined : databases.value;
  const database = draft.database ?? (names?.length === 1 ? names[0] : undefined);
  const place =
    connectionId !== undefined && database !== undefined
      ? JSON.stringify([connectionId, database])
      : undefined;
  const tables = useLoaded(place, () => listImportTables(connectionId ?? '', database ?? ''));
  const target: ImportTarget | undefined =
    connectionId !== undefined && database !== undefined && draft.table !== undefined
      ? { connectionId, database, table: draft.table }
      : undefined;
  const loadedColumns = useLoaded(target && JSON.stringify(target), async () =>
    target ? listImportColumns(target) : []
  );
  const targets = loadedColumns.isLoading ? undefined : loadedColumns.value;

  const mapping = useMemo(
    () => draft.mapping ?? matchColumns(columns, targets ?? []),
    [draft.mapping, columns, targets]
  );
  const maskedRows = useMemo(() => countMaskedRows(rows, mapping), [rows, mapping]);
  const leftEmpty = columnsLeftEmpty(mapping, targets ?? []);
  const needsChoice = maskedRows > 0 && masked === undefined;
  const leavesAllOut = masked === 'leave-out-rows' && maskedRows === rows.length;
  const isBusy = phase.kind === 'inserting';
  const canInsert =
    target !== undefined &&
    targets !== undefined &&
    mapping.some(name => name !== undefined) &&
    !needsChoice &&
    !leavesAllOut &&
    !isBusy;
  const count = masked === 'leave-out-rows' ? rows.length - maskedRows : rows.length;
  const error =
    phase.kind === 'choosing'
      ? (phase.error ?? databases.error ?? tables.error ?? loadedColumns.error)
      : undefined;

  const insert = async () => {
    if (!target || !targets) return;
    dispatch({ type: 'phase', phase: { kind: 'inserting' } });
    try {
      const plan = rowsToInsert(rows, mapping, targets, masked ?? 'leave-out-rows');
      const result = await importRows(target, plan.columns, plan.rows);
      dispatch({ type: 'phase', phase: result ? { kind: 'done', ...result } : EMPTY_DRAFT.phase });
    } catch (err) {
      dispatch({ type: 'phase', phase: { kind: 'choosing', error: errorMessage(err) } });
    }
  };
  const close = () => {
    if (!isBusy) onClose();
  };

  return (
    <Dialog isOpen onClose={close} title="Insert into a table" size="lg">
      <Dialog.Body>
        {phase.kind === 'done' ? (
          <Outcome phase={phase} />
        ) : connections.length === 0 ? (
          <p className="text-text-secondary m-0 text-sm" data-testid="http-insert-no-connection">
            No open connection can take these rows. Connect a SQLite database first. Read-only
            connections are not listed.
          </p>
        ) : (
          <div className="flex flex-col gap-3" data-testid="http-insert-form">
            {error !== undefined && (
              <div role="alert" className="text-error bg-error-muted rounded-md p-2 text-sm">
                {error}
              </div>
            )}
            <Select
              label="Connection"
              placeholder="Choose a connection"
              disabled={isBusy}
              value={connectionId ?? ''}
              options={connections.map(({ id, name, environment }) => ({
                value: id,
                label: environment === 'production' ? `${name} (production)` : name
              }))}
              onChange={event => dispatch({ type: 'connection', connectionId: event.target.value })}
            />
            <Select
              label="Database"
              placeholder="Choose a database"
              disabled={isBusy || !names}
              value={database ?? ''}
              options={optionsOf(names)}
              onChange={event => dispatch({ type: 'database', database: event.target.value })}
            />
            <Select
              label="Table"
              placeholder="Choose a table"
              disabled={isBusy || tables.isLoading || !tables.value}
              value={draft.table ?? ''}
              options={optionsOf(tables.isLoading ? undefined : tables.value)}
              onChange={event => dispatch({ type: 'table', table: event.target.value })}
            />
            {targets && (
              <MappingFields
                names={columns}
                mapping={mapping}
                targets={targets}
                isDisabled={isBusy}
                onChange={next => dispatch({ type: 'mapping', mapping: next })}
              />
            )}
            {targets && leftEmpty.length > 0 && (
              <p role="note" className="text-warning m-0 text-sm">
                Nothing goes to {leftEmpty.join(', ')}, which cannot be empty.
              </p>
            )}
            {targets && maskedRows > 0 && (
              <div
                role="note"
                className="border-warning-border bg-warning-muted flex flex-col gap-2 rounded-md border p-2 text-sm"
              >
                <p className="text-text-primary m-0">
                  {rowsText(maskedRows)} {maskedRows === 1 ? 'has' : 'have'} a secret of the
                  environment, hidden as ••••. The secret itself is not inserted.
                </p>
                <Select
                  size="sm"
                  aria-label="What to do with hidden secrets"
                  placeholder="Choose what to insert"
                  disabled={isBusy}
                  value={masked ?? ''}
                  options={MASKED_CHOICES}
                  onChange={({ target: { value } }) => {
                    const choice = MASKED_CHOICES.find(option => option.value === value);
                    if (choice) dispatch({ type: 'masked', masked: choice.value });
                  }}
                />
              </div>
            )}
            {rows.length < rowCount && (
              <p role="note" className="text-text-secondary m-0 text-sm">
                Only the {rowsText(rows.length)} of the table are inserted, out of{' '}
                {rowCount.toLocaleString()} in the reply.
              </p>
            )}
          </div>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button disabled={isBusy} onClick={close}>
          {phase.kind === 'done' || connections.length === 0 ? 'Close' : 'Cancel'}
        </Button>
        {phase.kind !== 'done' && connections.length > 0 && (
          <Button
            variant="primary"
            loading={isBusy}
            disabled={!canInsert}
            onClick={() => void insert()}
          >
            Insert {rowsText(count)}
          </Button>
        )}
      </Dialog.Footer>
    </Dialog>
  );
}
