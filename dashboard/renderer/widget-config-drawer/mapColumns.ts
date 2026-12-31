import type { DashboardWidget, FieldInfo } from '@shared/types/query.types';
import { chartableFields } from '../utils/chartableFields';

export type ColumnMapping = Required<
  Pick<DashboardWidget, 'xAxisColumn' | 'yAxisColumns' | 'labelColumn' | 'valueColumn'>
>;

export const NO_COLUMNS: ColumnMapping = {
  xAxisColumn: '',
  yAxisColumns: [],
  labelColumn: '',
  valueColumn: ''
};

const NUMERIC_TYPE =
  /int|float|double|decimal|number|numeric|^(?:unsigned_|counter_)?long$|^(?:real|short|byte|money)$/i;
/** Types that only have the name of a number in theirs. */
const NOT_NUMERIC_TYPE = /interval|point|range|\[\]/i;

function isNumeric(
  { name, type = '' }: FieldInfo,
  rows: readonly Record<string, unknown>[]
): boolean {
  if (NUMERIC_TYPE.test(type) && !NOT_NUMERIC_TYPE.test(type)) return true;
  const values = rows.map(row => row[name]).filter(value => value !== null && value !== undefined);
  return values.length > 0 && values.every(value => typeof value === 'number');
}

/** Fills in the columns a chart needs that are not chosen, or are not in the rows any more. Chosen measures all stay. */
export function mapColumns(
  fields: readonly FieldInfo[],
  current: ColumnMapping,
  rows: readonly Record<string, unknown>[] = []
): ColumnMapping {
  if (fields.length === 0) return current;
  const present = new Set(fields.map(field => field.name));
  const candidates = chartableFields(fields, rows);
  const names = candidates.map(field => field.name);
  const numeric = candidates.filter(field => isNumeric(field, rows)).map(field => field.name);
  const measures = numeric.length > 0 ? numeric : names.slice(1);
  const kept = (column: string, otherwise: string) =>
    column && present.has(column) ? column : otherwise;
  const label = kept(current.labelColumn, names.find(name => !numeric.includes(name)) ?? names[0]);
  // The only measure is not drawn over itself.
  const isOnlyMeasure = numeric.length === 1 && numeric[0] === names[0];
  return {
    xAxisColumn: kept(current.xAxisColumn, isOnlyMeasure ? label : names[0]),
    labelColumn: label,
    yAxisColumns: current.yAxisColumns.length === 0 ? measures.slice(0, 3) : current.yAxisColumns,
    valueColumn: kept(
      current.valueColumn,
      measures.find(name => name !== label) ?? measures[0] ?? names[0]
    )
  };
}
