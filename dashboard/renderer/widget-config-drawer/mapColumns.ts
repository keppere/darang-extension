import type { DashboardWidget, FieldInfo } from '@shared/types/query.types';

export type ColumnMapping = Required<
  Pick<DashboardWidget, 'xAxisColumn' | 'yAxisColumns' | 'labelColumn' | 'valueColumn'>
>;

const NUMERIC_TYPE = /int|float|double|decimal|number|numeric/i;

/** Fills in the columns a chart needs that are not chosen, or are not in the rows any more. Chosen measures all stay. */
export function mapColumns(fields: readonly FieldInfo[], current: ColumnMapping): ColumnMapping {
  if (fields.length === 0) return current;
  const names = fields.map(field => field.name);
  const numeric = fields.filter(field => NUMERIC_TYPE.test(field.type ?? '')).map(f => f.name);
  const measures = numeric.length > 0 ? numeric : names.slice(1);
  const kept = (column: string, otherwise: string) =>
    column && names.includes(column) ? column : otherwise;
  return {
    xAxisColumn: kept(current.xAxisColumn, names[0]),
    labelColumn: kept(current.labelColumn, names[0]),
    yAxisColumns: current.yAxisColumns.length === 0 ? measures.slice(0, 3) : current.yAxisColumns,
    valueColumn: kept(current.valueColumn, measures[0] || names[0])
  };
}
