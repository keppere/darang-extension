import { describe, expect, it } from 'vitest';
import { assessKubeOperation } from './kubePolicy';

describe('assessKubeOperation', () => {
  it('lets reads and dry-runs through, asks for writes, always asks for deletes', () => {
    expect(assessKubeOperation({ op: 'logs' }).tier).toBe('read');
    expect(assessKubeOperation({ op: 'apply', dryRun: true }).tier).toBe('read');
    expect(assessKubeOperation({ op: 'apply' }).tier).toBe('write');
    expect(assessKubeOperation({ op: 'scale' }).tier).toBe('write');
    expect(assessKubeOperation({ op: 'drain' }).tier).toBe('destructive');
  });

  it('never treats exec as a read, and raises it for a destructive command', () => {
    expect(assessKubeOperation({ op: 'exec', command: 'ls /' }).tier).toBe('write');
    expect(assessKubeOperation({ op: 'exec', command: 'rm -rf /data' }).tier).toBe('destructive');
  });
});
