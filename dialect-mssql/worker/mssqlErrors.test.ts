import { describe, it, expect } from 'vitest';
import { formatMssqlError, enrichMssqlError, explainLoginFailure } from './mssqlErrors';

describe('formatMssqlError', () => {
  it('formats full SQL Server error token in SSMS diagnostic format', () => {
    const token = {
      number: 208,
      class: 16,
      state: 1,
      lineNumber: 4,
      procName: 'usp_GetData',
      message: "Invalid object name 'non_existent_table'."
    };

    const formatted = formatMssqlError(token);
    expect(formatted).toBe(
      "Msg 208, Level 16, State 1, Procedure usp_GetData, Line 4\nInvalid object name 'non_existent_table'."
    );
  });

  it('formats minimal error token without optional fields', () => {
    const formatted = formatMssqlError({
      message: 'A connection error occurred.'
    });
    expect(formatted).toBe('A connection error occurred.');
  });

  it('omits lineNumber if 0 or undefined', () => {
    const token = {
      number: 18456,
      class: 14,
      state: 1,
      lineNumber: 0,
      message: "Login failed for user 'sa'."
    };
    const formatted = formatMssqlError(token);
    expect(formatted).toBe("Msg 18456, Level 14, State 1\nLogin failed for user 'sa'.");
  });
});

describe('enrichMssqlError', () => {
  it('enriches error object with code, lineNumber, and formatted message', () => {
    const raw = {
      number: 207,
      class: 16,
      state: 1,
      lineNumber: 12,
      message: "Invalid column name 'col_x'."
    };

    const enriched = enrichMssqlError(raw);
    expect(enriched).toBeInstanceOf(Error);
    expect(enriched.code).toBe('MSSQL_207');
    expect(enriched.lineNumber).toBe(12);
    expect(enriched.message).toContain('Msg 207, Level 16, State 1, Line 12');
    expect(enriched.message).toContain("Invalid column name 'col_x'.");
  });

  it('preserves string code if number is absent', () => {
    const raw = {
      code: 'ECONNREFUSED',
      message: 'Connection refused'
    };

    const enriched = enrichMssqlError(raw);
    expect(enriched.code).toBe('ECONNREFUSED');
    expect(enriched.lineNumber).toBeUndefined();
    expect(enriched.message).toBe('Connection refused');
  });

  it('handles null/undefined gracefully', () => {
    const enriched = enrichMssqlError(null);
    expect(enriched).toBeInstanceOf(Error);
    expect(enriched.message).toBe('Unknown SQL Server error');
  });
});

describe('explainLoginFailure', () => {
  const loginFailed = Object.assign(new Error("Login failed for user 'sa'."), { code: 'ELOGIN' });

  it('names the missing database instead of blaming the login', () => {
    const e = explainLoginFailure(loginFailed, [
      {
        number: 4060,
        class: 11,
        state: 1,
        message: 'Cannot open database "nope_xyz" requested by the login. The login failed.'
      },
      { number: 18456, class: 14, state: 1, message: "Login failed for user 'sa'." }
    ]);
    expect(e.code).toBe('MSSQL_4060');
    expect(e.message).toContain('Cannot open database "nope_xyz"');
  });

  it('keeps the login failure when the server gave no other reason', () => {
    const e = explainLoginFailure(loginFailed, [
      { number: 18456, class: 14, state: 1, message: "Login failed for user 'sa'." }
    ]);
    expect(e.code).toBe('ELOGIN');
    expect(e.message).toContain("Login failed for user 'sa'");
  });
});

describe('enrichMssqlError on a statement refused with several messages', () => {
  it('takes the code from the first server message', () => {
    const refused = new AggregateError([
      Object.assign(new Error('could not be exclusively locked'), {
        code: 'EREQUEST',
        number: 5030
      }),
      Object.assign(new Error('ALTER DATABASE failed.'), { code: 'EREQUEST', number: 5072 })
    ]);
    expect(enrichMssqlError(refused).code).toBe('MSSQL_5030');
  });

  it('keeps a code that says more than "a request failed"', () => {
    const cancelled = Object.assign(
      new AggregateError([Object.assign(new Error('Canceled.'), { number: 3621 })]),
      { code: 'ECANCEL' }
    );
    expect(enrichMssqlError(cancelled).code).toBe('ECANCEL');
  });
});
