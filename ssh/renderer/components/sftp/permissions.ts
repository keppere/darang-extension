const RIGHTS = 'rwxrwxrwx';

/** A mode's permission bits as `ls -l` writes them, set-id and sticky bits included: `0o4755` is `rwsr-xr-x`. */
export function permissions(mode: number): string {
  const letters = [...RIGHTS].map((letter, i) => (mode & (1 << (8 - i)) ? letter : '-'));
  const special = [
    { bit: 0o4000, at: 2, letter: 's' },
    { bit: 0o2000, at: 5, letter: 's' },
    { bit: 0o1000, at: 8, letter: 't' }
  ];
  for (const { bit, at, letter } of special) {
    if (mode & bit) letters[at] = letters[at] === 'x' ? letter : letter.toUpperCase();
  }
  return letters.join('');
}
