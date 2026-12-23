import { describe, it, expect } from 'vitest';
import { formatForwardPairs, parseForwardPairs } from './forwardPairs';

describe('parseForwardPairs', () => {
  it('reads the forms people type', () => {
    expect(parseForwardPairs('8080:80').pairs).toEqual([{ local: 8080, remote: 80 }]);
    expect(parseForwardPairs('80').pairs).toEqual([{ local: 80, remote: 80 }]);
    expect(parseForwardPairs(':80').pairs).toEqual([{ local: 0, remote: 80 }]);
    expect(parseForwardPairs('0:80').pairs).toEqual([{ local: 0, remote: 80 }]);
    expect(parseForwardPairs('8080:http').pairs).toEqual([{ local: 8080, remote: 'http' }]);
    expect(parseForwardPairs('8080:80, 9000:metrics  :443').pairs).toEqual([
      { local: 8080, remote: 80 },
      { local: 9000, remote: 'metrics' },
      { local: 0, remote: 443 }
    ]);
  });

  it('says what is wrong', () => {
    expect(parseForwardPairs('').error).toMatch(/Type a port/);
    expect(parseForwardPairs('a:80').error).toMatch(/not a local port/);
    expect(parseForwardPairs('70000:80').error).toMatch(/not a local port/);
    expect(parseForwardPairs('1:2:3').error).toMatch(/not a port pair/);
    expect(parseForwardPairs('8080:0').error).toMatch(/not a port/);
    expect(parseForwardPairs('8080:').error).toMatch(/needs a port/);
  });

  it('round-trips', () => {
    const text = '8080:80, :9000, 5432:postgres';
    expect(formatForwardPairs(parseForwardPairs(text).pairs)).toBe('8080:80, :9000, 5432:postgres');
  });
});
