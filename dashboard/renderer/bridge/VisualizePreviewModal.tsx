import { useMemo, useState } from 'react';
import type {
  DashboardWidget,
  DashboardWidgetType,
  DashboardWidgetOutput
} from '@shared/types/query.types';
import { Button, Combobox, MultiSelectCombobox } from '@host/renderer/ui';
import { ResultDrawer } from '@host/renderer/ui';
import { ChartTypePicker } from '../picker/ChartTypePicker';
import { ChartRenderer } from '../renderers';
import { detectWidgetType } from '@ext/dashboard/renderer/utils/dashboard';
import { useThemeBase } from '@host/renderer/uiState';
import { AddToDashboardPicker } from './AddToDashboardPicker';

interface VisualizePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  output: DashboardWidgetOutput;
  sql: string;
  connectionId: string;
  database?: string;
  bottomOffset?: number;
}

const PIE_LIKE_TYPES: DashboardWidgetType[] = ['pie', 'doughnut', 'pie3d', 'funnel', 'treemap'];
const NUMERIC_TYPE_HINTS = ['int', 'float', 'double', 'decimal', 'number', 'numeric'];

function isNumericField(fields: DashboardWidgetOutput['fields'], name: string): boolean {
  const type = fields.find(f => f.name === name)?.type?.toLowerCase() || '';
  return NUMERIC_TYPE_HINTS.some(hint => type.includes(hint));
}

export function VisualizePreviewModal({
  isOpen,
  onClose,
  output,
  sql,
  connectionId,
  database,
  bottomOffset
}: VisualizePreviewModalProps) {
  const computedTheme = useThemeBase();

  const fieldNames = useMemo(() => output.fields.map(f => f.name), [output.fields]);
  const numericFields = useMemo(
    () => fieldNames.filter(name => isNumericField(output.fields, name)),
    [fieldNames, output.fields]
  );

  const [type, setType] = useState<DashboardWidgetType>('auto');
  const [xAxisColumn, setXAxisColumn] = useState('');
  const [yAxisColumns, setYAxisColumns] = useState<string[]>([]);
  const [labelColumn, setLabelColumn] = useState('');
  const [valueColumn, setValueColumn] = useState('');
  const [showAddToDashboard, setShowAddToDashboard] = useState(false);

  // Re-derive the picks only when a fresh result opens the preview, not on every re-render.
  const [seededOutput, setSeededOutput] = useState<DashboardWidgetOutput | null>(null);
  const openOutput = isOpen ? output : null;
  if (seededOutput !== openOutput) {
    setSeededOutput(openOutput);
    if (openOutput) {
      setType(detectWidgetType(output));
      setXAxisColumn(fieldNames[0] || '');
      setLabelColumn(fieldNames[0] || '');
      const targetYs = numericFields.length > 0 ? numericFields : fieldNames.slice(1);
      setYAxisColumns(targetYs.slice(0, 3));
      setValueColumn(targetYs[0] || fieldNames[0] || '');
      setShowAddToDashboard(false);
    }
  }

  const columnOptions = useMemo(
    () => fieldNames.map(col => ({ value: col, label: col })),
    [fieldNames]
  );

  const previewWidget: DashboardWidget = useMemo(
    () => ({
      id: 'visualize-preview',
      title: 'Preview',
      type,
      sql,
      connectionId,
      database,
      xAxisColumn,
      yAxisColumns,
      labelColumn,
      valueColumn,
      x: 0,
      y: 0,
      w: 6,
      h: 3,
      options: { smooth: true, showLegend: true },
      output
    }),
    [type, sql, connectionId, database, xAxisColumn, yAxisColumns, labelColumn, valueColumn, output]
  );

  if (!isOpen) return null;

  return (
    <ResultDrawer isOpen={isOpen} onClose={onClose} width={720} bottomOffset={bottomOffset}>
      <ResultDrawer.Header onClose={onClose}>
        <span className="text-text-primary text-xs font-bold tracking-wide uppercase">
          Visualize result
        </span>
      </ResultDrawer.Header>

      <ResultDrawer.Body className="p-3">
        <div className="flex h-full gap-4">
          <div className="flex w-56 shrink-0 flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] uppercase">Chart type</label>
              <ChartTypePicker value={type} onChange={setType} />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] uppercase">
                X-Axis (Category / Time)
              </label>
              <Combobox options={columnOptions} value={xAxisColumn} onChange={setXAxisColumn} />
            </div>

            {PIE_LIKE_TYPES.includes(type) ? (
              <>
                <div className="flex flex-col gap-1">
                  <label className="text-text-muted text-[10px] uppercase">Label column</label>
                  <Combobox options={columnOptions} value={labelColumn} onChange={setLabelColumn} />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-text-muted text-[10px] uppercase">Value column</label>
                  <Combobox options={columnOptions} value={valueColumn} onChange={setValueColumn} />
                </div>
              </>
            ) : (
              <div className="flex flex-col gap-1">
                <label className="text-text-muted text-[10px] uppercase">
                  Y-Axis (Value series)
                </label>
                <MultiSelectCombobox
                  options={columnOptions}
                  selectedValues={yAxisColumns}
                  onChange={setYAxisColumns}
                  placeholder="Choose series columns..."
                />
              </div>
            )}
          </div>

          <div className="border-border bg-bg-base flex-1 overflow-hidden rounded border">
            <ChartRenderer widget={previewWidget} theme={computedTheme} />
          </div>
        </div>
      </ResultDrawer.Body>

      <ResultDrawer.Footer>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => setShowAddToDashboard(true)}>
          Add to Dashboard
        </Button>
      </ResultDrawer.Footer>

      <AddToDashboardPicker
        isOpen={showAddToDashboard}
        onClose={() => setShowAddToDashboard(false)}
        onAdded={onClose}
        seed={{
          type,
          title: 'Untitled Chart',
          sql,
          connectionId,
          database,
          xAxisColumn,
          yAxisColumns,
          labelColumn,
          valueColumn,
          output: null
        }}
      />
    </ResultDrawer>
  );
}
