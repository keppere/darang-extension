import { posix } from 'path';
import { describe, expect, it } from 'vitest';
import { remoteResolve } from './paths';
import { partPathFor, readable } from './TransferQueue';

describe('remoteResolve', () => {
  it('reads ~ from home and everything relative from the folder shown', () => {
    expect(remoteResolve('/home/ada', '~/x', '/srv')).toBe('/home/ada/x');
    expect(remoteResolve('/home/ada', '..', '/srv/app')).toBe('/srv');
    expect(remoteResolve('/home/ada', 'logs', '/srv/app')).toBe('/srv/app/logs');
    expect(remoteResolve('/home/ada', '/etc', '/srv/app')).toBe('/etc');
  });
});

describe('partPathFor', () => {
  it('puts .darang-part beside the target, or a short hidden name when that would be too long', () => {
    expect(partPathFor('/d/a.txt', posix)).toBe('/d/a.txt.darang-part');
    const long = partPathFor(`/d/${'n'.repeat(250)}.txt`, posix);
    expect(long).toMatch(/^\/d\/\.[0-9a-f]{8}\.darang-part$/);
  });
});

describe('readable', () => {
  it('names the error, and never the internal part file', () => {
    const eacces = Object.assign(new Error("EACCES: permission denied, open '/x/a.darang-part'"), {
      code: 'EACCES'
    });
    expect(readable(eacces)).toBe('Permission denied');
    expect(readable({ message: 'Permission denied', code: 3 })).toBe('Permission denied');
    const other = new Error("EIO: i/o error, open '/x/a.txt.darang-part'");
    expect(readable(other, '/x/a.txt.darang-part', '/x/a.txt')).toBe("i/o error, open '/x/a.txt'");
  });
});
