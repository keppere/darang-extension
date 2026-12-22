/** Parses a Postgres `server_version` setting, e.g. "14.5", "9.6.24", "16.4". Only major.minor
 *  is meaningful for feature gating (PG's post-10 versioning dropped a third "feature" digit;
 *  9.x's third digit is a patch release, never a feature boundary this editor cares about). */
export function parsePostgresVersion(versionStr?: string): { major: number; minor: number } {
  const match = versionStr?.match(/^(\d+)\.(\d+)/);
  if (!match) return { major: 0, minor: 0 };
  return { major: parseInt(match[1], 10), minor: parseInt(match[2], 10) };
}

/**
 * Min-version table for Postgres table-editor features. Sources (verified, not guessed):
 * - Declarative `PARTITION BY` / `PARTITION OF`: added in PG 10.
 * - `GENERATED ALWAYS AS (...) STORED`: added in PG 12 (Postgres still has no VIRTUAL kind).
 * - Row-Level Security (`ENABLE ROW LEVEL SECURITY` / `CREATE POLICY`): added in PG 9.5.
 * - BRIN indexes (`USING brin`): added in PG 9.5 (not 9.4 — commonly misremembered).
 */
const POSTGRES_FEATURE_MIN_VERSIONS = {
  partitions: { major: 10, minor: 0 },
  generatedColumns: { major: 12, minor: 0 },
  rls: { major: 9, minor: 5 },
  brinIndex: { major: 9, minor: 5 }
} as const;

export type PostgresGatedFeature = keyof typeof POSTGRES_FEATURE_MIN_VERSIONS;

export function isPostgresFeatureSupported(
  feature: PostgresGatedFeature,
  versionStr?: string
): boolean {
  if (!versionStr) return true;
  const ver = parsePostgresVersion(versionStr);
  if (ver.major === 0 && ver.minor === 0) return true; // unparseable — don't block on it
  const min = POSTGRES_FEATURE_MIN_VERSIONS[feature];
  if (ver.major !== min.major) return ver.major > min.major;
  return ver.minor >= min.minor;
}
