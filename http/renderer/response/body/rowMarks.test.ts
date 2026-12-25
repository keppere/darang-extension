import { expect, it } from 'vitest';
import { rowMarks } from './rowMarks';

it('goes on in the next row where a long line was cut', () => {
  const rows = [
    { text: 'abcdef', isContinued: false },
    { text: 'ghi', isContinued: true }
  ];
  const cut = { pageStart: 0, row: 0, column: 4, length: 4 };
  const other = { pageStart: 0, row: 1, column: 2, length: 1 };
  expect([...rowMarks(rows, [cut, other], cut)]).toEqual([
    [0, [{ start: 4, end: 6, isCurrent: true }]],
    [
      1,
      [
        { start: 0, end: 2, isCurrent: true },
        { start: 2, end: 3, isCurrent: false }
      ]
    ]
  ]);
});
