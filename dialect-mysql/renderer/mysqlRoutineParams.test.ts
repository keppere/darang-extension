import { describe, expect, it } from 'vitest';
import { buildMysqlCall } from './mysqlRoutineParams';

describe('buildMysqlCall', () => {
  it.each([
    ['', 'CALL `p`();'],
    ["days INT, kind ENUM('a,b'), price DECIMAL(10,2)", 'CALL `p`(:days, :kind, :price);'],
    ['days INT, OUT total INT', 'CALL `p`(:days, @total);\nSELECT @total;'],
    ['INOUT n INT, OUT m INT', 'SET @n = :n;\nCALL `p`(@n, @m);\nSELECT @n, @m;'],
    ['`from day` INT', 'CALL `p`(:arg1);'],
    ['`from day` INT, arg1 INT', 'CALL `p`(:arg1, :arg2);'],
    ['OUT arg2 INT, OUT `to day` INT', 'CALL `p`(@arg2, @arg3);\nSELECT @arg2, @arg3;'],
    [
      'INOUT `from day` INT, OUT ARG1 INT',
      'SET @arg1 = :arg1;\nCALL `p`(@arg1, @arg2);\nSELECT @arg1, @arg2;'
    ],
    ['"from day" INT, OUT "total" INT', 'CALL `p`(:arg1, @total);\nSELECT @total;']
  ])('writes the arguments %j', (argTypes, sql) => {
    expect(buildMysqlCall('`p`', argTypes)).toBe(sql);
  });
});
