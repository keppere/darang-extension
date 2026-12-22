import { describe, expect, it, vi } from 'vitest';
import { localSource, remoteSource, validName } from './fileSource';

const api = {
  home: vi.fn(),
  resolve: vi.fn(),
  list: vi.fn(),
  mkdir: vi.fn(),
  touch: vi.fn(),
  rename: vi.fn(),
  trash: vi.fn()
};

describe('fileSource paths', () => {
  it('joins and climbs POSIX paths on either side', () => {
    const remote = remoteSource(vi.fn());
    expect(remote.join('/', 'etc')).toBe('/etc');
    expect(remote.join('/var/log', 'app.log')).toBe('/var/log/app.log');
    expect(remote.parent('/var/log')).toBe('/var');
    expect(remote.parent('/var')).toBe('/');
    expect(localSource(api).join('/home/ada', 'x')).toBe('/home/ada/x');
  });

  it('keeps Windows paths in backslashes, and stops at the drive', () => {
    const local = localSource(api);
    expect(local.join('C:\\Users\\ada', 'notes.txt')).toBe('C:\\Users\\ada\\notes.txt');
    expect(local.join('C:\\', 'Users')).toBe('C:\\Users');
    expect(local.parent('C:\\Users\\ada')).toBe('C:\\Users');
    expect(local.parent('C:\\Users')).toBe('C:\\');
    // Typed with forward slashes, as Windows accepts.
    expect(local.parent('C:/Users/ada')).toBe('C:/Users');
    expect(local.join('C:/', 'Users')).toBe('C:/Users');
  });

  it('accepts one path component as a name', () => {
    expect(validName(' report.txt ')).toBe('report.txt');
    for (const bad of ['', '.', '..', 'a/b', 'a\\b']) expect(validName(bad)).toBeNull();
  });
});
