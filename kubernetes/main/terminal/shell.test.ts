import { describe, it, expect } from 'vitest';
import { chooseShell } from './shell';

describe('chooseShell', () => {
  it('returns SHELL env var when it is absolute and exists (linux)', () => {
    expect(chooseShell('linux', { SHELL: '/usr/bin/zsh' }, p => p === '/usr/bin/zsh')).toBe(
      '/usr/bin/zsh'
    );
  });

  it('returns SHELL env var when it is absolute and exists (darwin)', () => {
    expect(chooseShell('darwin', { SHELL: '/bin/zsh' }, p => p === '/bin/zsh')).toBe('/bin/zsh');
  });

  it('falls back to /bin/bash when SHELL is missing and bash exists (linux)', () => {
    expect(chooseShell('linux', {}, p => p === '/bin/bash')).toBe('/bin/bash');
  });

  it('falls back to /bin/sh when SHELL is missing and bash is missing', () => {
    expect(chooseShell('linux', {}, () => false)).toBe('/bin/sh');
  });

  it('ignores a SHELL env var that is not absolute', () => {
    expect(chooseShell('linux', { SHELL: 'bash' }, p => p === '/bin/bash')).toBe('/bin/bash');
  });

  it('ignores a SHELL env var that does not exist on disk', () => {
    expect(chooseShell('linux', { SHELL: '/usr/local/bin/fish' }, p => p === '/bin/bash')).toBe(
      '/bin/bash'
    );
  });

  it('returns path to pwsh.exe on win32 when it is on PATH and exists', () => {
    // PATH uses semicolons on Windows; findOnPath joins dir + \\ + name
    const env = { PATH: 'C:\\Program Files\\PowerShell\\7;C:\\Windows' };
    const result = chooseShell(
      'win32',
      env,
      p => p === 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    );
    expect(result).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
  });

  it('returns path to powershell.exe on win32 when pwsh.exe is not on PATH but powershell.exe is', () => {
    const env = { PATH: 'C:\\Windows\\System32;C:\\Windows' };
    const result = chooseShell('win32', env, p => p === 'C:\\Windows\\System32\\powershell.exe');
    expect(result).toBe('C:\\Windows\\System32\\powershell.exe');
  });

  it('returns bare powershell.exe as last resort on win32 with empty PATH', () => {
    expect(chooseShell('win32', { PATH: '' }, () => false)).toBe('powershell.exe');
  });

  it('finds PowerShell in a one-folder Windows PATH, and under the name Path', () => {
    const dir = 'C:\\Program Files\\PowerShell\\7';
    const exists = (p: string) => p === `${dir}\\pwsh.exe`;
    expect(chooseShell('win32', { PATH: dir }, exists)).toBe(`${dir}\\pwsh.exe`);
    expect(chooseShell('win32', { Path: `"${dir}"` }, exists)).toBe(`${dir}\\pwsh.exe`);
    expect(chooseShell('win32', { PATH: 'C:\\a;C:\\b' }, () => false)).toBe('powershell.exe');
  });
});
