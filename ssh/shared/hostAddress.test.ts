import { describe, expect, it } from 'vitest';
import { hostAndPort } from './hostAddress';

describe('hostAndPort', () => {
  it('names the port only when it is not 22', () => {
    expect(hostAndPort({ host: 'web.example', port: 22 })).toBe('web.example');
    expect(hostAndPort({ host: 'web.example' })).toBe('web.example');
    expect(hostAndPort({ host: 'web.example', port: 2201 })).toBe('web.example:2201');
  });

  it('puts an IPv6 address in brackets before its port', () => {
    expect(hostAndPort({ host: '::1', port: 2201 })).toBe('[::1]:2201');
    expect(hostAndPort({ host: '::1', port: 22 })).toBe('::1');
  });
});
