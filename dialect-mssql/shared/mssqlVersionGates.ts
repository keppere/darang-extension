// ──────────────────────────────────────────────
// mssqlVersionGates.ts — version-gate checks keyed on SQL Server ProductMajorVersion.
//
// Major version mappings:
// 13 = SQL Server 2016 (SP1 adds CREATE OR ALTER)
// 14 = SQL Server 2017 (adds STRING_AGG)
// 15 = SQL Server 2019 (adds UTF-8 collations)
// 16 = SQL Server 2022 (adds ledger tables, GREATEST/LEAST)
// 17 = SQL Server 2025 (adds native JSON and VECTOR types)
// ──────────────────────────────────────────────

const MARKETING_YEARS: Record<number, number> = {
  2008: 10,
  2012: 11,
  2014: 12,
  2016: 13,
  2017: 14,
  2019: 15,
  2022: 16,
  2025: 17
};

/**
 * Extracts integer ProductMajorVersion from a number, semver string, or product version string.
 * e.g. 16, "16.0.1000", "15.0.2000 (RTM)", "2019", etc.
 */
export function parseProductMajorVersion(version: number | string | undefined | null): number {
  if (typeof version === 'number') {
    if (isNaN(version)) return 0;
    const floored = Math.floor(version);
    return MARKETING_YEARS[floored] ?? floored;
  }
  if (!version || typeof version !== 'string') {
    return 0;
  }
  const match = version.trim().match(/^(\d+)/);
  if (!match) return 0;
  const num = parseInt(match[1], 10);
  return MARKETING_YEARS[num] ?? num;
}

export const mssqlVersionGates = {
  supportsCreateOrAlter: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 13,
  supportsDropIfExists: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 13,
  supportsStringAgg: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 14,
  supportsUtf8Collations: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 15,
  supportsLedger: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 16,
  supportsGreatestLeast: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 16,
  supportsJsonType: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 17,
  supportsVectorType: (v: number | string | undefined | null): boolean =>
    parseProductMajorVersion(v) >= 17
};
