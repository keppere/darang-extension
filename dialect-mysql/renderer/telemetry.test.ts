import { describe, expect, it } from 'vitest';
import { MySQLProvider } from './telemetry';

describe('MySQLProvider logs', () => {
  const provider = new MySQLProvider();

  it('names the client of each statement as the general log has it', () => {
    expect(provider.getLogsQuery()).toContain('user_host as host');
    expect(provider.getLogsQuery()).not.toContain('mysqld.service');
  });

  it('leaves out what a log row does not say', () => {
    expect(provider.parseLogs([{ message: 'SELECT 1' }])).toEqual([
      { time: '', host: '', message: 'SELECT 1' }
    ]);
  });
});
