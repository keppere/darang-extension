import { describe, expect, it } from 'vitest';
import { gridModel, type RowMark } from './gridModel';

const field = (name: string) => ({ name, type: 'string', nullable: true });

function modelOf(names: string[], marks: (RowMark | undefined)[]) {
  return gridModel({
    fields: names.map(field),
    rows: marks.map((_mark, at) => ({ [names[0]]: `value ${at}` })),
    keys: marks.map((_mark, at) => `k${at}`),
    markOf: at => marks[at]
  });
}

describe('gridModel', () => {
  it('names each row in a hidden column, whatever the others are called', () => {
    const model = modelOf(['row', 'row_'], [undefined, undefined]);
    expect(model.rows.map(model.rowKey)).toEqual(['k0', 'k1']);
    expect(model.fields.map(({ name }) => name)).toEqual(['row', 'row_']);
    expect(model.fieldsWith(model.fields).at(-1)).toMatchObject({ name: 'row__', hidden: true });
  });

  it('marks changed cells and deleted rows by the key of their row', () => {
    const model = modelOf(['a', 'b'], ['deleted', ['b'], undefined]);
    expect(model.deletes.map(({ rowKey }) => rowKey)).toEqual(['{"row":"k0"}']);
    expect(model.edits.map(({ rowKey, field: name }) => [rowKey, name])).toEqual([
      ['{"row":"k1"}', 'b']
    ]);
  });

  it('keeps a column between its smallest and its largest width', () => {
    const { widths } = gridModel({
      fields: [field('n'), field('text')],
      rows: [{ n: 1, text: 'x'.repeat(5_000) }],
      keys: ['k'],
      markOf: () => undefined
    });
    expect(widths).toEqual({ n: 108, text: 320 });
  });
});
