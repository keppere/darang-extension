import { describe, expect, it } from 'vitest';
import { fullTableOf, isServerFull } from './fullTable';

describe('a full table', () => {
  it('is named by the error', () => {
    const err = Object.assign(new Error("The table 'big' is full (ER_RECORD_FILE_FULL, 1114)"), {
      code: 'ER_RECORD_FILE_FULL'
    });
    expect(fullTableOf(err)).toBe('big');
    const quoted = Object.assign(new Error("The table 'user's_log' is full (1114)"), {
      code: 'ER_RECORD_FILE_FULL'
    });
    expect(fullTableOf(quoted)).toBe("user's_log");
    expect(
      fullTableOf(Object.assign(new Error("Duplicate 'x'"), { code: 'ER_DUP_ENTRY' }))
    ).toBeNull();
  });

  it('means a full server, unless the table is one in memory at its own limit', () => {
    expect(isServerFull('InnoDB')).toBe(true);
    expect(isServerFull('MEMORY')).toBe(false);
  });

  it("means a full server when it is not one of the database's tables", () => {
    expect(isServerFull(undefined)).toBe(true);
  });
});
