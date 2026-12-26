import { describe, expect, it } from 'vitest';
import { decide } from '@shared/ai/policy/gate';
import { assistantSendTier } from './assistantPolicy';

const tier = (method: string, more: Partial<Parameters<typeof assistantSendTier>[0]> = {}) =>
  assistantSendTier({ method, headers: [], goesToKnownOrigin: true, ...more });

describe('what the assistant may send', () => {
  it('reads with methods that change nothing', () => {
    expect(['GET', 'head', ' options '].map(method => tier(method))).toEqual([
      'read',
      'read',
      'read'
    ]);
  });

  it('writes with every other one, and one nobody knows', () => {
    expect(['POST', 'PUT', 'PATCH', 'PURGE', 'TRACE'].map(method => tier(method))).toEqual(
      Array(5).fill('write')
    );
    expect(tier('delete')).toBe('destructive');
  });

  it('always asks for a server the environment does not name, and for a method in a header', () => {
    expect(tier('GET', { goesToKnownOrigin: false })).toBe('destructive');
    const input = { environment: 'staging', access: 'read-write', kind: 'http' } as const;
    expect(decide({ ...input, tier: 'destructive', mode: 'bypass' }).verdict).toBe('ask');
    expect(decide({ ...input, tier: 'destructive', mode: 'default' }).allowRemember).toBe(false);
    const headers = [{ name: ' X-HTTP-Method-Override ', value: 'DELETE' }];
    expect(tier('GET', { headers })).toBe('destructive');
  });
});
