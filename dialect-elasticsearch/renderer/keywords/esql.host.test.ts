import { describe, it, expect } from 'vitest';
import { ESQL_COMMANDS, ESQL_KEYWORDS, ESQL_FUNCTIONS } from './esql';

describe('ES|QL Keywords Catalog', () => {
  it('contains essential ES|QL commands', () => {
    const commandNames = ESQL_COMMANDS.map(c => c.name);
    expect(commandNames).toContain('FROM');
    expect(commandNames).toContain('WHERE');
    expect(commandNames).toContain('EVAL');
    expect(commandNames).toContain('STATS');
    expect(commandNames).toContain('SORT');
    expect(commandNames).toContain('LIMIT');
    expect(commandNames).toContain('KEEP');
    expect(commandNames).toContain('DROP');
    expect(commandNames).toContain('RENAME');
    expect(commandNames).toContain('DISSECT');
    expect(commandNames).toContain('GROK');
    expect(commandNames).toContain('ENRICH');
  });

  it('provides documentation and snippet placeholders for commands', () => {
    const fromCmd = ESQL_COMMANDS.find(c => c.name === 'FROM');
    expect(fromCmd?.doc).toBeDefined();
    expect(fromCmd?.snippet).toContain('FROM');

    const statsCmd = ESQL_COMMANDS.find(c => c.name === 'STATS');
    expect(statsCmd?.snippet).toContain('STATS');
    expect(statsCmd?.snippet).toContain('BY');
  });

  it('contains expected aggregation and scalar functions', () => {
    const fnNames = ESQL_FUNCTIONS.map(f => f.name);
    // Aggregations
    expect(fnNames).toContain('COUNT');
    expect(fnNames).toContain('AVG');
    expect(fnNames).toContain('SUM');
    expect(fnNames).toContain('MIN');
    expect(fnNames).toContain('MAX');
    expect(fnNames).toContain('MEDIAN');
    expect(fnNames).toContain('PERCENTILE');
    expect(fnNames).toContain('TOP');

    // Math & String & Date
    expect(fnNames).toContain('ROUND');
    expect(fnNames).toContain('CONCAT');
    expect(fnNames).toContain('TOLOWER');
    expect(fnNames).toContain('DATE_TRUNC');
    expect(fnNames).toContain('NOW');
  });

  it('contains auxiliary ES|QL keywords', () => {
    expect(ESQL_KEYWORDS).toContain('ASC');
    expect(ESQL_KEYWORDS).toContain('DESC');
    expect(ESQL_KEYWORDS).toContain('AND');
    expect(ESQL_KEYWORDS).toContain('OR');
    expect(ESQL_KEYWORDS).toContain('NOT');
    expect(ESQL_KEYWORDS).toContain('LIKE');
    expect(ESQL_KEYWORDS).toContain('IN');
  });
});
