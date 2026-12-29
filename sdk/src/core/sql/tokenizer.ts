import type { DialectId } from '@shared/types/connection.types';
import { dialectRules } from '@host/shared/dialects/registry';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';
import { getParameterForms, type ParameterMode } from '@core/dialects/sql-syntax/parameterForms';
import { releaseStatementParameters } from './statementParameters';
import { blockCommentOptions, skipBlockComment } from './blockComment';
import { FALLBACK_DIALECT } from '@shared/utils/fallbackDialect';

export interface Token {
  type:
    | 'keyword'
    | 'identifier'
    | 'literal'
    | 'comment'
    | 'parameter'
    | 'operator'
    | 'punctuation'
    | 'whitespace';
  value: string;
  start: number;
  end: number;
}

// Highlighting keyword list — dialect-independent, so built once at module load
// rather than rebuilt on every `tokenize()` call.
const WHITESPACE_RE = /[\s\u200B\u2060\uFEFF]/;

const KEYWORDS = new Set([
  'select',
  'insert',
  'update',
  'delete',
  'from',
  'where',
  'join',
  'on',
  'and',
  'or',
  'limit',
  'offset',
  'create',
  'alter',
  'drop',
  'table',
  'view',
  'trigger',
  'procedure',
  'function',
  'index',
  'primary',
  'key',
  'group',
  'by',
  'order',
  'having',
  'union',
  'values',
  'set',
  'left',
  'right',
  'inner',
  'outer',
  'cross',
  'into',
  'as',
  'in',
  'is',
  'null',
  'not',
  'between',
  'like',
  'case',
  'when',
  'then',
  'else',
  'end',
  'desc',
  'asc',
  'with',
  'over',
  'partition',
  'truncate',
  'merge',
  'declare',
  'grant',
  'revoke',
  'replace',
  'upsert',
  'show',
  'explain',
  'use',
  'exec',
  'execute',
  'kill',
  'shutdown',
  'backup',
  'restore',
  'dbcc',
  'checkpoint',
  'print',
  'go'
]);

export interface TokenizeOptions {
  /** The editor's query mode. Only the placeholder grammar depends on it (ES|QL writes `?name`). */
  mode?: ParameterMode;
  /** Reads an executable comment as a server does that leaves it out: a plain comment, which its first end mark closes. */
  skipExecutableComments?: boolean;
}

/**
 * Parses a SQL string into a stream of typed tokens based on the dialect.
 * Comments, string literals, and identifiers are safely parsed.
 */
export function tokenize(
  sql: string,
  dialect: DialectId = FALLBACK_DIALECT,
  options: TokenizeOptions = {}
): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = sql.length;
  const caps = getSqlSyntaxCapabilities(dialect);
  const commentOpts = blockCommentOptions(
    options.skipExecutableComments ? { ...caps, executableComments: false } : caps
  );
  // What a person may type as a placeholder, per dialect and mode. See `parameterForms` in the
  // sql-syntax registry for why each dialect allows what it does (`@@x` is never a parameter).
  const forms = new Set(getParameterForms(dialect, options.mode));
  const allowQuestion =
    forms.has('question') || forms.has('question-numbered') || forms.has('question-named');
  const allowColon = forms.has('colon-named');
  const allowAt = forms.has('at-named');
  const allowDollarNamed = forms.has('dollar-named');
  const paramIsDollarPrefixed = allowDollarNamed || forms.has('dollar-numbered');
  // Open `[…]` in a dialect where brackets are array subscripts: `arr[1:2]` slices, so a `:`
  // directly inside one is not a parameter. `ARRAY[:a, :b]` is a constructor, whose elements are
  // ordinary expressions: its `:a` binds. `true` marks a subscript, `false` a constructor.
  const brackets: boolean[] = [];
  const modeLineComments = options.mode
    ? dialectRules(dialect).queryModeLineCommentPrefixes?.[options.mode]
    : undefined;

  while (i < len) {
    const char = sql[i];
    const next = sql[i + 1];

    // 1. Whitespace
    if (WHITESPACE_RE.test(char)) {
      const start = i;
      while (i < len && WHITESPACE_RE.test(sql[i])) i++;
      tokens.push({ type: 'whitespace', value: sql.substring(start, i), start, end: i });
      continue;
    }

    // 2. Comments
    if (char === '-' && next === '-') {
      const start = i;
      while (i < len && sql[i] !== '\n') i++;
      tokens.push({ type: 'comment', value: sql.substring(start, i), start, end: i });
      continue;
    }
    // Line comments only the query mode has (`DialectCore.queryModeLineCommentPrefixes`).
    if (modeLineComments?.some(prefix => sql.startsWith(prefix, i))) {
      const start = i;
      while (i < len && sql[i] !== '\n') i++;
      tokens.push({ type: 'comment', value: sql.substring(start, i), start, end: i });
      continue;
    }
    if (char === '/' && next === '*') {
      const start = i;
      const end = skipBlockComment(sql, i, commentOpts);
      i = end === -1 ? len : end;
      tokens.push({ type: 'comment', value: sql.substring(start, i), start, end: i });
      continue;
    }
    if (caps.extraLineCommentPrefixes.includes(char)) {
      const start = i;
      while (i < len && sql[i] !== '\n') i++;
      tokens.push({ type: 'comment', value: sql.substring(start, i), start, end: i });
      continue;
    }

    // 3. String Literals (standard '...', T-SQL N'...', and escape-string E'...' literals)
    const isUnicodeString = (char === 'N' || char === 'n') && next === "'";
    const isEscapeString =
      caps.supportsEscapeStrings && (char === 'E' || char === 'e') && next === "'";
    if (char === "'" || isUnicodeString || isEscapeString) {
      const start = i;
      const honourBackslash = isEscapeString || (char === "'" && caps.valueEscape.backslashEscapes);
      i += isUnicodeString || isEscapeString ? 2 : 1;
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2; // Escaped single quote
        } else if (honourBackslash && sql[i] === '\\') {
          i += 2; // Backslash escape (\' or \\ or \any)
        } else if (sql[i] === "'") {
          i++;
          break;
        } else {
          i++;
        }
      }
      tokens.push({ type: 'literal', value: sql.substring(start, i), start, end: i });
      continue;
    }

    // 4. Identifiers (Quoted)
    const extraQuotePair = caps.extraIdentifierQuotePairs.find(p => p.open === char);
    if (char === '"' || extraQuotePair) {
      const start = i;
      const endChar = extraQuotePair ? extraQuotePair.close : char;
      i++;
      while (i < len) {
        if (sql[i] === endChar && sql[i + 1] === endChar) {
          i += 2; // Escaped quote
        } else if (sql[i] === endChar) {
          i++;
          break;
        } else {
          i++;
        }
      }
      tokens.push({ type: 'identifier', value: sql.substring(start, i), start, end: i });
      continue;
    }

    // 4B. Dollar Quoting (dollar-quoted literal)
    if (caps.supportsDollarQuoting && char === '$') {
      const match = sql.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
      if (match) {
        const start = i;
        const tag = match[0];
        i += tag.length;
        while (i < len) {
          if (sql.slice(i, i + tag.length) === tag) {
            i += tag.length;
            break;
          }
          i++;
        }
        tokens.push({ type: 'literal', value: sql.substring(start, i), start, end: i });
        continue;
      }
    }

    // 4C. Temp table identifiers (#temp, ##global) in T-SQL/dialects where # is not a comment
    if (char === '#' && !caps.extraLineCommentPrefixes.includes(char)) {
      if (next === '#' && /[a-zA-Z0-9_]/.test(sql[i + 2])) {
        const start = i;
        i += 2;
        while (i < len && /[a-zA-Z0-9_]/.test(sql[i])) i++;
        tokens.push({ type: 'identifier', value: sql.substring(start, i), start, end: i });
        continue;
      }
      if (/[a-zA-Z0-9_]/.test(next)) {
        const start = i;
        i++;
        while (i < len && /[a-zA-Z0-9_]/.test(sql[i])) i++;
        tokens.push({ type: 'identifier', value: sql.substring(start, i), start, end: i });
        continue;
      }
    }

    // 5. Parameters
    if (caps.arraySubscripts) {
      if (char === '[') brackets.push(!/\barray\s*$/i.test(sql.slice(Math.max(0, i - 16), i)));
      else if (char === ']') brackets.pop();
    }
    if (
      (char === '?' && allowQuestion) ||
      (char === ':' && allowColon) ||
      (char === '@' && allowAt) ||
      (char === '$' && paramIsDollarPrefixed)
    ) {
      const start = i;
      const pushParameter = (length: number): void => {
        i += length;
        tokens.push({ type: 'parameter', value: sql.substring(start, i), start, end: i });
      };
      if (char === '$') {
        const match = sql.slice(i).match(allowDollarNamed ? /^\$[a-zA-Z0-9_]+\b/ : /^\$[0-9]+\b/);
        if (match) {
          pushParameter(match[0].length);
          continue;
        }
      } else if (char === ':') {
        const isPrevColon = sql[i - 1] === ':';
        const isNextColon = next === ':';
        if (!isPrevColon && !isNextColon && brackets[brackets.length - 1] !== true) {
          const match = sql.slice(i).match(/^:[a-zA-Z0-9_]+\b/);
          if (match) {
            pushParameter(match[0].length);
            continue;
          }
        }
      } else if (char === '@') {
        // `@@x` is a system variable (`@@version`, T-SQL `@@ROWCOUNT`) — never a parameter.
        const isPrevAt = sql[i - 1] === '@';
        const isNextAt = next === '@';
        if (!isPrevAt && !isNextAt) {
          const match = sql.slice(i).match(/^@[a-zA-Z0-9_]+\b/);
          if (match) {
            pushParameter(match[0].length);
            continue;
          }
        }
      } else if (char === '?') {
        const named =
          forms.has('question-named') && sql.slice(i).match(/^\?[a-zA-Z_][a-zA-Z0-9_]*\b/);
        const numbered = forms.has('question-numbered') && sql.slice(i).match(/^\?[0-9]+\b/);
        const match = named || numbered;
        if (match) {
          pushParameter(match[0].length);
          continue;
        }
        // A bare `?` glued to digits (`?1`) is not a placeholder in a dialect without numbered `?`:
        // emitting it would leave the digits behind, and the rewrite would turn `?1` into `@__p11`.
        if (forms.has('question') && !(next !== undefined && next >= '0' && next <= '9')) {
          pushParameter(1);
          continue;
        }
      }
    }

    // 6. Numbers (and currency literals in dialects like T-SQL where $ is not a parameter)
    const isCurrency =
      char === '$' &&
      !paramIsDollarPrefixed &&
      (/[0-9]/.test(next) || (next === '.' && /[0-9]/.test(sql[i + 2] ?? '')));
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(next)) || isCurrency) {
      const start = i;
      let hasDot = char === '.' || (isCurrency && next === '.');
      i++;
      if (isCurrency && char === '$' && next === '.') {
        i++;
      }
      while (i < len) {
        if (sql[i] === '.') {
          if (hasDot) break;
          hasDot = true;
        } else if (!/[0-9]/.test(sql[i])) {
          break;
        }
        i++;
      }
      tokens.push({ type: 'literal', value: sql.substring(start, i), start, end: i });
      continue;
    }

    // 7. Keywords & Unquoted Identifiers
    if (/[a-zA-Z_]/.test(char)) {
      const start = i;
      while (i < len && /[a-zA-Z0-9_]/.test(sql[i])) i++;
      const val = sql.substring(start, i);
      const isKeyword = KEYWORDS.has(val.toLowerCase());
      tokens.push({ type: isKeyword ? 'keyword' : 'identifier', value: val, start, end: i });
      continue;
    }

    // 8. Operators & Punctuation
    const isPunctuation = [';', ',', '(', ')'].includes(char);
    let opVal = char;
    if (!isPunctuation) {
      const twoChar = char + next;
      // `?|` / `?&` are Postgres jsonb / hstore key-existence operators; keep them whole so the
      // `?` isn't mistaken for anything else.
      if (['>=', '<=', '!=', '<>', '||', '::', '?|', '?&'].includes(twoChar)) {
        opVal = twoChar;
        i++; // consume the extra character
      }
    }
    tokens.push({
      type: isPunctuation ? 'punctuation' : 'operator',
      value: opVal,
      start: i - opVal.length + 1,
      end: i + 1
    });
    i++;
  }

  if (tokens.some(t => t.type === 'parameter')) releaseStatementParameters(tokens);
  return tokens;
}
