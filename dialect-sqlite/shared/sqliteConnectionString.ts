import type { ParsedConnectionInfo } from '@host/shared/dialects/core';

export function parseSqliteUri(val: string): ParsedConnectionInfo | null {
  if (val.startsWith('sqlite://') || val.startsWith('sqlite:')) {
    let path = val.substring(val.startsWith('sqlite://') ? 9 : 7);
    if (/^\/[a-zA-Z]:/i.test(path)) {
      path = path.substring(1);
    }
    if (path.startsWith('//') && !/^[a-zA-Z]:/i.test(path.substring(2))) {
      path = path.substring(1);
    }
    return {
      dialect: 'sqlite',
      filePath: path
    };
  }

  return null;
}

/** A bare `.db` / `.sqlite` / `.sqlite3` path, or `:memory:`. */
export function parseSqlitePath(val: string): ParsedConnectionInfo | null {
  if ((/\.(db|sqlite|sqlite3)$/i.test(val) || val === ':memory:') && !val.includes('://')) {
    return {
      dialect: 'sqlite',
      filePath: val
    };
  }

  return null;
}
