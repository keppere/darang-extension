import { describe, expect, it } from 'vitest';
import { permissions } from './permissions';

describe('permissions', () => {
  it.each([
    [0o755, 'rwxr-xr-x'],
    [0o640, 'rw-r-----'],
    [0, '---------'],
    [0o4755, 'rwsr-xr-x'],
    [0o2644, 'rw-r-Sr--'],
    [0o1777, 'rwxrwxrwt']
  ])('writes %o as ls does', (mode, text) => {
    expect(permissions(mode)).toBe(text);
  });
});
