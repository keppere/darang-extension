export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  isMariaDB: boolean;
}

/**
 * Parses MySQL and MariaDB version strings.
 * Example MySQL: "8.0.25", "5.7.34-log"
 * Example MariaDB: "10.4.19-MariaDB", "5.5.5-10.6.4-MariaDB"
 */
export function parseMySQLVersion(versionStr?: string, comment?: string): SemVer {
  if (!versionStr) {
    return { major: 0, minor: 0, patch: 0, isMariaDB: false };
  }

  const normalized = `${versionStr} ${comment ?? ''}`.toLowerCase();
  const isMariaDB = normalized.includes('mariadb');

  // MariaDB sometimes prefixes version with "5.5.5-", e.g. "5.5.5-10.6.4-MariaDB"
  let cleanVersion = versionStr;
  if (isMariaDB && versionStr.startsWith('5.5.5-')) {
    cleanVersion = versionStr.substring(6);
  }

  const match = cleanVersion.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (match) {
    return {
      major: parseInt(match[1], 10),
      minor: parseInt(match[2], 10),
      patch: parseInt(match[3], 10),
      isMariaDB
    };
  }

  return { major: 0, minor: 0, patch: 0, isMariaDB };
}

interface MinVersion {
  major: number;
  minor: number;
  patch: number;
}

interface MySQLFeatureRequirement {
  mysql: MinVersion;
  mariadb?: MinVersion;
}

/**
 * Min-version table for MySQL/MariaDB table-editor features that genuinely vary by server
 * version. Deliberately NOT exhaustive of every MySQL version difference in existence — only
 * features this editor actually offers in the UI and needs to gate so an old server doesn't
 * get handed DDL it will reject.
 */
const MYSQL_FEATURE_MIN_VERSIONS = {
  // CHECK expressions: supported in MySQL 8.0.16+, MariaDB 10.2.1+
  checkConstraints: {
    mysql: { major: 8, minor: 0, patch: 16 },
    mariadb: { major: 10, minor: 2, patch: 1 }
  },
  // CHECK ... [NOT] ENFORCED syntax: MySQL 8.0.16+, false on MariaDB
  checkConstraintsEnforcement: {
    mysql: { major: 8, minor: 0, patch: 16 }
  },
  // Column-level SRID attribute: MySQL 8.0.0+, false on MariaDB
  spatialSridSupported: {
    mysql: { major: 8, minor: 0, patch: 0 }
  },
  // GENERATED ALWAYS AS (...) VIRTUAL/STORED
  generatedColumns: {
    mysql: { major: 5, minor: 7, patch: 6 },
    mariadb: { major: 10, minor: 2, patch: 0 }
  },
  // JSON column type. MariaDB's "JSON" is a LONGTEXT alias with a JSON_VALID() check constraint
  // (added for MySQL dump/replication compatibility), not a native type — but it's accepted as
  // a column type from the same version, which is all this gate needs to know.
  jsonType: { mysql: { major: 5, minor: 7, patch: 8 }, mariadb: { major: 10, minor: 2, patch: 7 } }
} satisfies Record<string, MySQLFeatureRequirement>;

export type MySQLGatedFeature = keyof typeof MYSQL_FEATURE_MIN_VERSIONS;

function meetsMinVersion(ver: SemVer, min: MinVersion): boolean {
  if (ver.major !== min.major) return ver.major > min.major;
  if (ver.minor !== min.minor) return ver.minor > min.minor;
  return ver.patch >= min.patch;
}

/** No version loaded yet, or an unparseable one (adapters can report the literal string
 *  "Unknown") — default to "supported" rather than hiding everything on a parsing failure. */
export function isMySQLFeatureSupported(feature: MySQLGatedFeature, versionStr?: string): boolean {
  if (!versionStr) return true;
  const ver = parseMySQLVersion(versionStr);
  if (ver.major === 0 && ver.minor === 0 && ver.patch === 0) return true;
  if (ver.isMariaDB) {
    const min = (MYSQL_FEATURE_MIN_VERSIONS[feature] as MySQLFeatureRequirement).mariadb;
    if (!min) return false;
    return meetsMinVersion(ver, min);
  }
  const min = MYSQL_FEATURE_MIN_VERSIONS[feature].mysql;
  return meetsMinVersion(ver, min);
}
