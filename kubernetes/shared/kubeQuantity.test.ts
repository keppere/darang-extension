import { describe, it, expect } from 'vitest';
import { cpuMilli, formatCpu, formatMemory, memoryBytes, parseQuantity } from './kubeQuantity';

describe('parseQuantity', () => {
  it('reads the suffixes a cluster uses', () => {
    expect(parseQuantity('250m')).toBeCloseTo(0.25);
    expect(parseQuantity('1500000n')).toBeCloseTo(0.0015);
    expect(parseQuantity('2500u')).toBeCloseTo(0.0025);
    expect(parseQuantity('2')).toBe(2);
    expect(parseQuantity('0.5')).toBe(0.5);
    expect(parseQuantity('129M')).toBe(129e6);
    expect(parseQuantity('128974848')).toBe(128974848);
    expect(parseQuantity('123Mi')).toBe(123 * 2 ** 20);
    expect(parseQuantity('1Gi')).toBe(2 ** 30);
    expect(parseQuantity('1Ti')).toBe(2 ** 40);
    expect(parseQuantity('1k')).toBe(1000);
  });

  it('reads an exponent, and tells it from the exa suffix', () => {
    expect(parseQuantity('12e6')).toBe(12e6);
    expect(parseQuantity('1E')).toBe(1e18);
    expect(parseQuantity('1E3')).toBe(1000);
  });

  it('is NaN for what is not a quantity', () => {
    for (const bad of ['', 'abc', '12 Mi', '1Zi', '12e6M', null, undefined, {}]) {
      expect(parseQuantity(bad), String(bad)).toBeNaN();
    }
  });

  it('rounds to millicores and bytes', () => {
    expect(cpuMilli('250m')).toBe(250);
    expect(cpuMilli('0.25')).toBe(250);
    expect(cpuMilli('3')).toBe(3000);
    expect(cpuMilli('1500000n')).toBe(2);
    expect(memoryBytes('1Ki')).toBe(1024);
  });
});

describe('formatting', () => {
  it('prints CPU as kubectl top does', () => {
    expect(formatCpu(250)).toBe('250m');
    expect(formatCpu(2000)).toBe('2');
    expect(formatCpu(1500)).toBe('1.50');
    expect(formatCpu(Number.NaN)).toBe('–');
  });

  it('rolls over at the edge of a unit', () => {
    expect(formatMemory(1048200)).toBe('1Mi');
    expect(formatMemory(1023 * 1024)).toBe('1023Ki');
  });

  it('prints memory in binary units', () => {
    expect(formatMemory(512)).toBe('512B');
    expect(formatMemory(2 ** 20 * 128)).toBe('128Mi');
    expect(formatMemory(2 ** 30 * 1.5)).toBe('1.5Gi');
    expect(formatMemory(Number.NaN)).toBe('–');
  });
});
