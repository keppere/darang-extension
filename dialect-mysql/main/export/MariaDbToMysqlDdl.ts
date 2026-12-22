// ──────────────────────────────────────────────
// MariaDbToMysqlDdl.ts — make a MariaDB `SHOW CREATE TABLE` creatable on a MySQL server.
//
// A MariaDB 11 table carries MariaDB-only collations (`utf8mb4_uca1400_ai_ci` is the 11.x default, and
// `*_nopad_*` exists since 10.2). MySQL rejects them with ER_UNKNOWN_COLLATION, so a copy of an ordinary
// table failed on the target. They are replaced by the closest MySQL collation that the target has,
// keeping case and accent sensitivity: a case-sensitive column never falls back to a `_ci` collation.
//
// Only the collation named after a `COLLATE` keyword is rewritten, and never inside a string literal,
// a quoted identifier or a comment, so a column called `is_nopad_ci` or a default of
// 'utf8mb4_uca1400_ai_ci' is left alone.
// ──────────────────────────────────────────────

export interface CollationReplacement {
  from: string;
  to: string;
}

export interface AdaptedDdl {
  ddl: string;
  replaced: CollationReplacement[];
}

/** The MySQL collations to try for one MariaDB collation, best first. Empty when it exists on both. */
export function mysqlCandidatesFor(collation: string): string[] {
  const name = collation.toLowerCase();

  // utf8mb4_uca1400_german2_ai_ci -> charset utf8mb4, flags are the last two parts (or `bin`).
  const uca = /^([a-z0-9]+)_uca1400_([a-z0-9_]+)$/.exec(name);
  if (uca) {
    const charset = uca[1];
    const parts = uca[2].split('_');
    const last = parts[parts.length - 1];
    const flags = parts.slice(-2).join('_'); // ai_ci, as_cs, as_ci, ai_cs
    const caseSensitive = last === 'bin' || flags === 'as_cs' || flags === 'ai_cs';
    if (charset === 'utf8mb4') {
      if (last === 'bin') return ['utf8mb4_0900_bin', 'utf8mb4_bin'];
      if (caseSensitive) return ['utf8mb4_0900_as_cs', 'utf8mb4_bin'];
      return [
        flags === 'as_ci' ? 'utf8mb4_0900_as_ci' : 'utf8mb4_0900_ai_ci',
        'utf8mb4_unicode_ci',
        'utf8mb4_general_ci'
      ];
    }
    // utf8mb3 and friends have no UCA 14.0.0 collations.
    return caseSensitive ? [`${charset}_bin`] : [`${charset}_general_ci`, `${charset}_bin`];
  }

  // utf8mb4_general_nopad_ci, utf8mb4_unicode_520_nopad_ci, utf8mb4_nopad_bin, latin1_general_nopad_cs:
  // the same collation without NO PAD.
  const nopad = /^([a-z0-9_]+?)_nopad_(ci|cs|bin)$/.exec(name);
  // `utf8mb4_nopad_bin` -> `utf8mb4_bin`; `utf8mb4_general_nopad_ci` -> `utf8mb4_general_ci`.
  if (nopad) return [`${nopad[1]}_${nopad[2]}`];
  return [];
}

/**
 * Rewrites the MariaDB-only collations of a CREATE TABLE statement. `isAvailable` tells whether the
 * target server has a collation (compared in lower case); the first candidate it has is used, the
 * last one when it has none (or cannot be asked). Collations that exist on both servers are left alone.
 */
export function adaptMariaDbDdlForMysql(
  ddl: string,
  isAvailable: (collation: string) => boolean
): AdaptedDdl {
  const replaced: CollationReplacement[] = [];
  const pick = (from: string): string | undefined => {
    const candidates = mysqlCandidatesFor(from);
    if (candidates.length === 0) return undefined;
    const to =
      candidates.find(c => isAvailable(c.toLowerCase())) ?? candidates[candidates.length - 1];
    if (!replaced.some(r => r.from === from && r.to === to)) replaced.push({ from, to });
    return to;
  };

  let out = '';
  let i = 0;
  const n = ddl.length;
  while (i < n) {
    const ch = ddl[i];
    // Quoted text and comments are copied as they are.
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < n) {
        if (ddl[j] === '\\' && ch !== '`') j += 2;
        else if (ddl[j] === ch && ddl[j + 1] === ch) j += 2;
        else if (ddl[j] === ch) break;
        else j++;
      }
      out += ddl.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '/' && ddl[i + 1] === '*') {
      const end = ddl.indexOf('*/', i + 2);
      const j = end === -1 ? n : end + 2;
      out += ddl.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '-' && ddl[i + 1] === '-') {
      const end = ddl.indexOf('\n', i);
      const j = end === -1 ? n : end;
      out += ddl.slice(i, j);
      i = j;
      continue;
    }
    // A COLLATE keyword, then optionally `=`, then the collation name.
    const prev = i === 0 ? '' : ddl[i - 1];
    const collate =
      (ch === 'C' || ch === 'c') && !/[A-Za-z0-9_]/.test(prev)
        ? /^COLLATE(\s*=\s*|\s+)([A-Za-z0-9_]+)/i.exec(ddl.slice(i, i + 80))
        : null;
    if (collate) {
      const to = pick(collate[2]);
      out += to
        ? ddl.slice(i, i + 'COLLATE'.length) + collate[1] + to
        : ddl.slice(i, i + collate[0].length);
      i += collate[0].length;
      continue;
    }
    out += ch;
    i++;
  }
  return { ddl: out, replaced };
}
