/**
 * Chooses the shell to run for a terminal. Pure and testable; all I/O is injected.
 * @param platform  process.platform
 * @param env       process.env
 * @param exists    a sync predicate that returns true when an absolute path points to an executable
 */
export function chooseShell(
  platform: string,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean
): string {
  if (platform === 'win32') {
    // Prefer PowerShell 7+; fall back to Windows PowerShell.
    const windowsPath = env.PATH ?? env.Path ?? '';
    const pwsh = findOnPath('pwsh.exe', windowsPath, exists, '\\');
    if (pwsh) return pwsh;
    const powershell = findOnPath('powershell.exe', windowsPath, exists, '\\');
    if (powershell) return powershell;
    return 'powershell.exe';
  }

  // POSIX: prefer the user's login shell if it is absolute and on disk.
  const shellEnv = env.SHELL;
  if (shellEnv && shellEnv.startsWith('/') && exists(shellEnv)) {
    return shellEnv;
  }

  if (exists('/bin/bash')) return '/bin/bash';
  return '/bin/sh';
}

/**
 * Walks PATH entries looking for `name`; returns the first full path where `exists` is true.
 * Handles both Windows (`;` separator, `\`) and POSIX (`:` separator, `/`).
 */
function findOnPath(
  name: string,
  pathVar: string,
  exists: (p: string) => boolean,
  sep: string
): string | undefined {
  // The separator follows the platform (the caller passes the path separator it joins with), never the content: a
  // one-folder `C:\\Tools` has no `;` and must not be split at the drive letter's colon.
  const pathSep = sep === '\\' ? ';' : ':';
  for (const rawDir of pathVar.split(pathSep)) {
    const dir = rawDir.replace(/^"|"$/g, '').trim();
    if (!dir) continue;
    const full = `${dir}${sep}${name}`;
    if (exists(full)) return full;
  }
  return undefined;
}
