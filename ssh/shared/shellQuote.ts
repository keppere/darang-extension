/**
 * `cd` into `dir` as a line typed into a login shell, or null when that can't
 * be done safely. Single quotes stop every shell expansion (`$()`, backticks,
 * globs), but not a newline: typed into a pty, a newline is Enter, so a folder
 * name holding one would run whatever follows it. Any control character refuses.
 */
export function cdLine(dir: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (!dir || /[\x00-\x1f\x7f]/.test(dir)) return null;
  // A Windows server (OpenSSH shows its drives as /C:/…) may run cmd.exe or
  // PowerShell, where single quotes don't quote: better no cd than a wrong one.
  if (/^\/?[A-Za-z]:([\\/]|$)/.test(dir)) return null;
  return `cd -- '${dir.replace(/'/g, `'\\''`)}'\r`;
}
