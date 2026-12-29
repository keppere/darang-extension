import { describe, expect, it } from 'vitest';
import { buildMysqlCall } from './mysqlRoutineParams';

describe('buildMysqlCall', () => {
  it.each([
    ['', 'CALL `p`();'],
    ["days INT, kind ENUM('a,b'), price DECIMAL(10,2)", 'CALL `p`(:days, :kind, :price);'],
    ['days INT, OUT total INT', 'CALL `p`(:days, @total);\nSELECT @total;'],
    ['INOUT n INT, OUT m INT', 'SET @n = :n;\nCALL `p`(@n, @m);\nSELECT @n, @m;'],
    ['`from day` INT', 'CALL `p`(:arg1);']
  ])('writes the arguments %j', (argTypes, sql) => {
    expect(buildMysqlCall('`p`', argTypes)).toBe(sql);
  });
});
