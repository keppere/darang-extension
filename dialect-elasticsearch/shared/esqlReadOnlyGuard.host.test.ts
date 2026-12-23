import { describe, it, expect } from 'vitest';
import { assessEsqlReadOnly } from './esqlReadOnlyGuard';

describe('assessEsqlReadOnly', () => {
  it('accepts a source command with or without a pipeline', () => {
    expect(assessEsqlReadOnly('FROM a | LIMIT 5', 'elasticsearch').allowed).toBe(true);
    expect(assessEsqlReadOnly('ROW x = 1', 'elasticsearch').allowed).toBe(true);
    expect(assessEsqlReadOnly('SHOW INFO', 'elasticsearch').allowed).toBe(true);
    expect(
      assessEsqlReadOnly(
        'FROM logs | WHERE @timestamp > "2025-06-01T10:00:00Z" | STATS c = COUNT(*) BY host | LIMIT 100',
        'elasticsearch'
      ).allowed
    ).toBe(true);
  });

  it('accepts a trailing semicolon and comments of both styles', () => {
    expect(assessEsqlReadOnly('FROM a | LIMIT 5;', 'elasticsearch').allowed).toBe(true);
    expect(assessEsqlReadOnly('// note\nFROM a | LIMIT 5', 'elasticsearch').allowed).toBe(true);
    expect(assessEsqlReadOnly('/* note */ FROM a | LIMIT 5', 'elasticsearch').allowed).toBe(true);
    expect(assessEsqlReadOnly('FROM a | LIMIT 5 // trailing', 'elasticsearch').allowed).toBe(true);
  });

  it('refuses two statements chained with a semicolon', () => {
    expect(assessEsqlReadOnly('FROM a | LIMIT 5; FROM b', 'elasticsearch').reason).toContain(
      'single query'
    );
    expect(assessEsqlReadOnly('FROM a; DROP TABLE x', 'elasticsearch').allowed).toBe(false);
    expect(assessEsqlReadOnly('ROW x = 1; ROW y = 2', 'elasticsearch').allowed).toBe(false);
  });

  it('refuses SQL writes and anything that does not start with a source command', () => {
    expect(assessEsqlReadOnly('DELETE FROM a', 'elasticsearch').reason).toContain('DELETE');
    expect(assessEsqlReadOnly('insert into a values (1)', 'elasticsearch').reason).toContain(
      'INSERT'
    );
    expect(assessEsqlReadOnly('SELECT * FROM a', 'elasticsearch').allowed).toBe(false);
    expect(assessEsqlReadOnly('| LIMIT 5', 'elasticsearch').allowed).toBe(false);
  });

  it('is not fooled by a comment or a string hiding the leader', () => {
    expect(assessEsqlReadOnly('/* FROM a */ DELETE FROM a', 'elasticsearch').allowed).toBe(false);
    expect(assessEsqlReadOnly('ROW s = "; DROP TABLE a"', 'elasticsearch').allowed).toBe(true);
  });

  it('allows an empty query', () => {
    expect(assessEsqlReadOnly('', 'elasticsearch').allowed).toBe(true);
    expect(assessEsqlReadOnly('  \n ', 'elasticsearch').allowed).toBe(true);
  });
});
