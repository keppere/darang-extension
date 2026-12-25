import { describe, expect, it } from 'vitest';
import { mapColumns } from './mapColumns';

const NONE = { xAxisColumn: '', yAxisColumns: [], labelColumn: '', valueColumn: '' };
const field = (name: string, type = '') => ({ name, type, nullable: true });
const fields = [field('day', 'text'), field('visits', 'number'), field('errors', 'BIGINT')];

describe('mapColumns', () => {
  it('charts the numbers over the first column', () => {
    expect(mapColumns(fields, NONE)).toEqual({
      xAxisColumn: 'day',
      labelColumn: 'day',
      yAxisColumns: ['visits', 'errors'],
      valueColumn: 'visits'
    });
  });

  it('keeps what was chosen and is still there', () => {
    const chosen = {
      xAxisColumn: 'visits',
      labelColumn: 'gone',
      yAxisColumns: ['errors'],
      valueColumn: 'errors'
    };
    expect(mapColumns(fields, chosen)).toEqual({ ...chosen, labelColumn: 'day' });
    expect(mapColumns([], chosen)).toBe(chosen);
  });

  it('takes the other columns when none is a number', () => {
    expect(mapColumns([field('a'), field('b')], NONE).yAxisColumns).toEqual(['b']);
    expect(mapColumns([field('a')], NONE).valueColumn).toBe('a');
  });
});
