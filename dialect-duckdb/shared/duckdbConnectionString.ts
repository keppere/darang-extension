import type { ParsedConnectionInfo } from '@host/shared/dialects/core';
import type { DuckdbOptions } from './duckdbConfig';

function parseDuckdbQueryParams(query: string): DuckdbOptions | undefined {
  const params = new URLSearchParams(query);
  const opts: DuckdbOptions = {};

  for (const [rawKey, rawVal] of params.entries()) {
    const key = rawKey.toLowerCase();
    const val = rawVal.trim();
    if (!val) continue;

    if (key === 'access_mode') {
      const v = val.toLowerCase();
      if (v === 'read_only' || v === 'readonly') opts.readOnly = true;
      else if (v === 'read_write' || v === 'readwrite') opts.readOnly = false;
    } else if (key === 'read_only' || key === 'readonly') {
      const v = val.toLowerCase();
      if (v === 'true' || v === '1') opts.readOnly = true;
      else if (v === 'false' || v === '0') opts.readOnly = false;
    } else if (key === 'threads') {
      const n = parseInt(val, 10);
      if (!Number.isNaN(n) && n > 0) opts.threads = n;
    } else if (key === 'memory_limit' || key === 'memorylimit') {
      opts.memoryLimit = val;
    } else if (
      key === 'storage_version' ||
      key === 'storage_compatibility_version' ||
      key === 'storageversion'
    ) {
      opts.storageVersion = val;
    } else if (key === 'file_must_exist' || key === 'filemustexist') {
      const v = val.toLowerCase();
      if (v === 'true' || v === '1') opts.fileMustExist = true;
      else if (v === 'false' || v === '0') opts.fileMustExist = false;
    } else if (key === 'allow_extension_install' || key === 'allowextensioninstall') {
      const v = val.toLowerCase();
      if (v === 'true' || v === '1') opts.allowExtensionInstall = true;
      else if (v === 'false' || v === '0') opts.allowExtensionInstall = false;
    }
  }

  return Object.keys(opts).length ? opts : undefined;
}

/** Parses a `duckdb:` / `duckdb://` URI. */
export function parseDuckdbUri(val: string): ParsedConnectionInfo | null {
  if (val.startsWith('duckdb://') || val.startsWith('duckdb:')) {
    let path = val.substring(val.startsWith('duckdb://') ? 9 : 7);
    let duckdbOptions: DuckdbOptions | undefined;
    const qIdx = path.indexOf('?');
    if (qIdx !== -1) {
      duckdbOptions = parseDuckdbQueryParams(path.substring(qIdx + 1));
      path = path.substring(0, qIdx);
    }
    if (/^\/[a-zA-Z]:/i.test(path)) {
      path = path.substring(1);
    }
    // A URI percent-encodes a space (`%20`); a bare path is taken literally. A stray `%` that is not
    // an escape stays as typed.
    try {
      path = decodeURIComponent(path);
    } catch {
      /* keep the text as typed */
    }
    return {
      dialect: 'duckdb',
      filePath: path,
      ...(duckdbOptions ? { duckdbOptions } : {})
    };
  }

  return null;
}

/** Parses a bare `.duckdb` / `.ddb` path (`.db` stays SQLite). */
export function parseDuckdbPath(val: string): ParsedConnectionInfo | null {
  if (/\.(duckdb|ddb)$/i.test(val) && !val.includes('://')) {
    return { dialect: 'duckdb', filePath: val };
  }

  return null;
}
