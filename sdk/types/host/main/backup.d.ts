export { D as DatabaseAdapter, a as WriteSessionOptions } from '../../chunks/types-BA5YAZz7.js';
import { O as ObjectDefinition } from '../../chunks/dialect-ayL2CvSz.js';
export { B as BackupDialect, a as Built, C as CheckReport, D as DatabaseInfo, b as DefMap, E as EventStatus, F as FinalizeContext, K as KeyRange, c as KeyValues, M as MirrorColumn, d as ObjectKind, e as ObjectRef, R as RangeHash, S as SqlQuery, f as SqlRows, T as TableRef, g as TableShape, h as TableSql, i as TargetSession, j as checkStep, n as namespaceKey, r as readRangeHash, k as refKey, l as refLabel, s as sameHash, t as tableIdOf, w as warnStep } from '../../chunks/dialect-ayL2CvSz.js';
import { ServerIdentity } from '@shared/types/backup.types';
export { BackupPreflight, ServerFlavor, ServerIdentity } from '@shared/types/backup.types';
import '@shared/types/connection.types';
import '@host/shared/dialects/queryExecution';
import '@shared/types/export.types';
import '@shared/types/import.types';
import '@shared/types/query.types';

interface FitRule {
    /** What the user reads: the feature and the release it arrived with. */
    feature: string;
    /** Matches a definition that uses it. */
    uses: RegExp;
    /** Only these kinds of object are scanned (default: all). */
    kinds?: readonly string[];
    /** Outcome clause when the object is copied rather than left out (e.g. "the column is an ordinary visible column there"). */
    outcome?: string;
    /** True when `target` does not have the feature. */
    missingOn(target: ServerIdentity): boolean;
}
/** The release is older than `major.minor.patch` (a number-aware compare: 10.11 is newer than 10.4). */
declare const releaseBefore: (id: ServerIdentity, major: number, minor?: number, patch?: number) => boolean;
/**
 * One warning per feature that the source's definitions use and the destination's release lacks. Empty when the two are
 * the same release, or when the destination is newer in every way the rules know.
 */
declare function fitWarnings(rules: readonly FitRule[], source: ServerIdentity, target: ServerIdentity, defs: Iterable<Pick<ObjectDefinition, 'ref' | 'ddl' | 'statements'>>): string[];

/** A statement gave up waiting for a lock: errno 1205 (metadata locks too), SQLSTATE 55P03 (`lock_timeout`). */
declare function isLockTimeout(err: unknown): boolean;
/** A lost connection ends the run; a table-level error only fails that table. */
declare function isFatal(err: unknown): boolean;

export { ObjectDefinition, fitWarnings, isFatal, isLockTimeout, releaseBefore };
export type { FitRule };
