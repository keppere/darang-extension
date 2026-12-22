import { describe, expect, it } from 'vitest';
import { level, longBytes, rate, shortBytes, uptime } from './monitorFormat';

describe('monitorFormat', () => {
  it('writes sizes like df -h', () => {
    expect(shortBytes(494 * 1024 ** 2)).toBe('494M');
    expect(shortBytes(9.6 * 1024 ** 3)).toBe('9.6G');
    expect(shortBytes(25 * 1024 ** 3)).toBe('25G');
    expect(shortBytes(512)).toBe('512B');
  });

  it('writes totals and rates with a decimal', () => {
    expect(longBytes(768.7 * 1024 ** 3)).toBe('768.7 GB');
    expect(rate(1.8 * 1024)).toBe('1.8 KB/s');
    expect(rate(0)).toBe('0 B/s');
  });

  it('writes uptime in days once past two, else hours and minutes', () => {
    expect(uptime(862 * 86400 + 5000)).toBe('862 days');
    expect(uptime(3 * 3600 + 7 * 60)).toBe('3 h 7 m');
    expect(uptime(90)).toBe('1 m');
  });

  it('grades usage', () => {
    expect(level(50)).toBe('ok');
    expect(level(70)).toBe('high');
    expect(level(95)).toBe('critical');
  });
});
