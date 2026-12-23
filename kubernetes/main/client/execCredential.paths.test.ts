import { describe, it, expect } from 'vitest';
import { baseEnvironment, pluginPath } from './execCredential';

describe('where a credential plugin or kubectl is looked for', () => {
  it('adds ~/.local/bin on Windows, where the install panel tells a person to put kubectl (UAT W-3)', () => {
    const path = pluginPath('C:\\Users\\pat', 'C:\\Windows', 'win32');
    expect(path).toMatch(/C:\\Windows.+pat.+\.local[\\/]bin$/);
    // None of the POSIX places.
    expect(path).not.toContain('homebrew');
  });

  it('keeps the usual places on other systems', () => {
    expect(pluginPath('/home/pat', '/usr/bin', 'linux')).toContain('/home/pat/.local/bin');
    expect(pluginPath('/home/pat', '/usr/bin', 'linux')).toContain('/opt/homebrew/bin');
  });

  it('passes the variables PowerShell and cmd need on Windows (UAT W-5)', () => {
    const env = baseEnvironment(
      {
        SystemDrive: 'C:',
        PSModulePath: 'C:\\Modules',
        ComSpec: 'C:\\Windows\\system32\\cmd.exe',
        PATHEXT: '.COM;.EXE',
        windir: 'C:\\Windows',
        SECRET_TOKEN: 'no'
      },
      '/home/pat'
    );
    expect(env).toMatchObject({
      SystemDrive: 'C:',
      PSModulePath: 'C:\\Modules',
      ComSpec: 'C:\\Windows\\system32\\cmd.exe',
      PATHEXT: '.COM;.EXE',
      windir: 'C:\\Windows'
    });
    expect(env.SECRET_TOKEN).toBeUndefined();
  });
});
