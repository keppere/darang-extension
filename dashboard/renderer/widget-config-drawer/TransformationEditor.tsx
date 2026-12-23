import { Plus, Trash2 } from 'lucide-react';
import type { DataTransformation } from '@shared/types/query.types';
import { Button, Combobox, MultiSelectCombobox, Input } from '@host/renderer/ui';

interface TransformationEditorProps {
  transformations: DataTransformation[];
  setTransformations: (t: DataTransformation[]) => void;
  availableColumns: string[];
}

const TRANSFORM_TYPE_OPTIONS = [
  { value: 'renameFields', label: 'Rename fields' },
  { value: 'filterByValue', label: 'Filter by value' },
  { value: 'groupByAggregate', label: 'Group by / aggregate' },
  { value: 'calculateField', label: 'Calculate field' }
];

const FILTER_OPERATOR_OPTIONS = [
  { value: 'equals', label: 'Equals' },
  { value: 'notEquals', label: 'Not equals' },
  { value: 'contains', label: 'Contains' },
  { value: 'greaterThan', label: 'Greater than' },
  { value: 'lessThan', label: 'Less than' },
  { value: 'isNotNull', label: 'Is not null' }
];

const AGGREGATE_FN_OPTIONS = [
  { value: 'sum', label: 'Sum' },
  { value: 'avg', label: 'Average' },
  { value: 'min', label: 'Min' },
  { value: 'max', label: 'Max' },
  { value: 'count', label: 'Count' }
];

function defaultOptionsFor(id: DataTransformation['id']): Record<string, unknown> {
  switch (id) {
    case 'renameFields':
      return { renameMap: {} };
    case 'filterByValue':
      return { column: '', operator: 'equals', value: '' };
    case 'groupByAggregate':
      return { groupByColumns: [], aggregateColumn: '', aggregateFunction: 'sum' };
    case 'calculateField':
      return { newFieldName: '', expression: '' };
  }
}

function columnOptions(availableColumns: string[]) {
  return [
    { value: '', label: '-- Choose column --' },
    ...availableColumns.map(col => ({ value: col, label: col }))
  ];
}

function RenameFieldsEditor({
  options,
  setOptions,
  availableColumns
}: {
  options: Record<string, unknown>;
  setOptions: (o: Record<string, unknown>) => void;
  availableColumns: string[];
}) {
  const renameMap = (options.renameMap as Record<string, string>) || {};
  const pairs = Object.entries(renameMap);

  const updatePairs = (next: [string, string][]) => {
    const nextMap: Record<string, string> = {};
    for (const [from, to] of next) {
      if (from) nextMap[from] = to;
    }
    setOptions({ ...options, renameMap: nextMap });
  };

  return (
    <div className="flex flex-col gap-1.5">
      {pairs.map(([from, to], i) => (
        <div key={i} className="flex items-center gap-1.5">
          <Combobox
            options={columnOptions(availableColumns)}
            value={from}
            onChange={val => {
              const next = [...pairs];
              next[i] = [val, to];
              updatePairs(next);
            }}
          />
          <Input
            placeholder="New name..."
            value={to}
            onChange={e => {
              const next = [...pairs];
              next[i] = [from, e.target.value];
              updatePairs(next);
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            className="text-error hover:text-error-hover h-6! w-6! shrink-0 p-0!"
            onClick={() => updatePairs(pairs.filter((_, j) => j !== i))}
            icon={<Trash2 size={11} />}
          />
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        className="h-6! self-start px-2! text-[10px]!"
        icon={<Plus size={11} />}
        onClick={() => updatePairs([...pairs, ['', '']])}
      >
        Add mapping
      </Button>
    </div>
  );
}

function FilterByValueEditor({
  options,
  setOptions,
  availableColumns
}: {
  options: Record<string, unknown>;
  setOptions: (o: Record<string, unknown>) => void;
  availableColumns: string[];
}) {
  const column = String(options.column || '');
  const operator = String(options.operator || 'equals');
  const value = String(options.value || '');

  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-1.5">
        <Combobox
          options={columnOptions(availableColumns)}
          value={column}
          onChange={val => setOptions({ ...options, column: val })}
        />
        <Combobox
          options={FILTER_OPERATOR_OPTIONS}
          value={operator}
          onChange={val => setOptions({ ...options, operator: val })}
        />
      </div>
      {operator !== 'isNotNull' && (
        <Input
          placeholder="Value..."
          value={value}
          onChange={e => setOptions({ ...options, value: e.target.value })}
        />
      )}
    </div>
  );
}

function GroupByAggregateEditor({
  options,
  setOptions,
  availableColumns
}: {
  options: Record<string, unknown>;
  setOptions: (o: Record<string, unknown>) => void;
  availableColumns: string[];
}) {
  const groupByColumns = (options.groupByColumns as string[]) || [];
  const aggregateColumn = String(options.aggregateColumn || '');
  const aggregateFunction = String(options.aggregateFunction || 'sum');

  return (
    <div className="flex flex-col gap-1.5">
      <MultiSelectCombobox
        options={availableColumns.map(col => ({ value: col, label: col }))}
        selectedValues={groupByColumns}
        onChange={cols => setOptions({ ...options, groupByColumns: cols })}
        placeholder="Group by column(s)..."
      />
      <div className="grid grid-cols-2 gap-1.5">
        <Combobox
          options={columnOptions(availableColumns)}
          value={aggregateColumn}
          onChange={val => setOptions({ ...options, aggregateColumn: val })}
        />
        <Combobox
          options={AGGREGATE_FN_OPTIONS}
          value={aggregateFunction}
          onChange={val => setOptions({ ...options, aggregateFunction: val })}
        />
      </div>
    </div>
  );
}

function CalculateFieldEditor({
  options,
  setOptions,
  availableColumns
}: {
  options: Record<string, unknown>;
  setOptions: (o: Record<string, unknown>) => void;
  availableColumns: string[];
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        placeholder="New field name..."
        value={String(options.newFieldName || '')}
        onChange={e => setOptions({ ...options, newFieldName: e.target.value })}
      />
      <Input
        placeholder="Expression, e.g. revenue - cost"
        value={String(options.expression || '')}
        onChange={e => setOptions({ ...options, expression: e.target.value })}
      />
      {availableColumns.length > 0 && (
        <span className="text-text-muted text-[10px]">
          Available fields: {availableColumns.join(', ')}
        </span>
      )}
    </div>
  );
}

export function TransformationEditor({
  transformations,
  setTransformations,
  availableColumns
}: TransformationEditorProps) {
  const updateAt = (i: number, next: DataTransformation) => {
    setTransformations(transformations.map((t, idx) => (idx === i ? next : t)));
  };

  return (
    <div className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-3">
      <div className="flex items-center justify-between">
        <span className="text-text-secondary text-xs font-semibold">
          Transformations ({transformations.length})
        </span>
        <Button
          variant="secondary"
          size="sm"
          className="h-6! px-2! text-[10px]!"
          icon={<Plus size={11} />}
          onClick={() =>
            setTransformations([
              ...transformations,
              { id: 'renameFields', options: defaultOptionsFor('renameFields') }
            ])
          }
        >
          Add
        </Button>
      </div>

      {transformations.length > 0 && (
        <div className="flex flex-col gap-2 pt-1">
          {transformations.map((trans, tIdx) => (
            <div
              key={tIdx}
              className="bg-bg-panel border-border flex flex-col gap-2 rounded border p-2 text-xs"
            >
              <div className="flex items-center gap-1.5">
                <div className="flex-1">
                  <Combobox
                    options={TRANSFORM_TYPE_OPTIONS}
                    value={trans.id}
                    onChange={val => {
                      const id = val as DataTransformation['id'];
                      updateAt(tIdx, { id, options: defaultOptionsFor(id) });
                    }}
                  />
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-error hover:text-error-hover h-6! w-6! shrink-0 p-0!"
                  onClick={() => setTransformations(transformations.filter((_, i) => i !== tIdx))}
                  icon={<Trash2 size={11} />}
                />
              </div>

              {trans.id === 'renameFields' && (
                <RenameFieldsEditor
                  options={trans.options}
                  setOptions={o => updateAt(tIdx, { ...trans, options: o })}
                  availableColumns={availableColumns}
                />
              )}
              {trans.id === 'filterByValue' && (
                <FilterByValueEditor
                  options={trans.options}
                  setOptions={o => updateAt(tIdx, { ...trans, options: o })}
                  availableColumns={availableColumns}
                />
              )}
              {trans.id === 'groupByAggregate' && (
                <GroupByAggregateEditor
                  options={trans.options}
                  setOptions={o => updateAt(tIdx, { ...trans, options: o })}
                  availableColumns={availableColumns}
                />
              )}
              {trans.id === 'calculateField' && (
                <CalculateFieldEditor
                  options={trans.options}
                  setOptions={o => updateAt(tIdx, { ...trans, options: o })}
                  availableColumns={availableColumns}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
