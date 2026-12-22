import { a as WriteSessionOptions, D as DatabaseAdapter } from './types-BA5YAZz7.js';
import { DialectId } from '@shared/types/connection.types';
import { BackupCheckStep, BackupCheckState, ServerIdentity, BackupPreflight } from '@shared/types/backup.types';

/** A column as the mirror sees it: only the name and the declared type decide how it is hashed and copied. */
interface MirrorColumn {
    name: string;
    /** The column's declared type (e.g. `varchar(255)` or `format_type`). */
    type: string;
    /** An identity column that needs `OVERRIDING SYSTEM VALUE` to take a copied value. */
    identity?: boolean;
}
type KeyValues = unknown[];
interface KeyRange {
    /** Exclusive lower bound, or null for "from the start". */
    lo: KeyValues | null;
    /** Inclusive upper bound, or null for "to the end". */
    hi: KeyValues | null;
}
interface TableRef {
    database: string;
    /** The table's schema, for dialects with schemas within a database. */
    schema?: string;
    table: string;
}
/** What a row-hash query returns. Compared as text: 64-bit accumulators exceed 2^53. */
interface RangeHash {
    n: string;
    x: string;
    s: string;
}
declare function readRangeHash(row: Record<string, unknown> | undefined): RangeHash;
declare function sameHash(a: RangeHash, b: RangeHash): boolean;

/** Database object kinds across all supported backup dialects (docs/POSTGRES_BACKUP_PLAN.md 3.2). */
type ObjectKind = 'table' | 'view' | 'procedure' | 'function' | 'trigger' | 'event' | 'schema' | 'extension' | 'type' | 'sequence' | 'matview' | 'index' | 'constraint' | 'foreign_key' | 'policy' | 'comment';
interface ObjectRef {
    kind: ObjectKind;
    name: string;
    /** The schema the object lives in, for dialects with schemas inside a database. */
    schema?: string;
    /** What belongs to a table (trigger, index, constraint...): the table's id (`tableIdOf`). */
    table?: string;
    /** Overloaded functions and procedures: the identity arguments that tell overloads apart. */
    args?: string;
}
/** The name a table is known by in a run: `schema.name` when schema-qualified, else the plain name. */
declare function tableIdOf(ref: {
    schema?: string;
    name: string;
}): string;
/** One key per object, for the maps a run keeps. A table's children are scoped by their table. */
declare function refKey(ref: ObjectRef): string;
/** Tables, views and the like share one namespace (per schema when schema-qualified); routines of the two kinds do not. */
declare function namespaceKey(ref: ObjectRef): string;
declare function refLabel(ref: ObjectRef): string;
type EventStatus = 'ENABLE' | 'DISABLE' | 'DISABLE ON SLAVE';
interface ObjectDefinition {
    ref: ObjectRef;
    /** The statement that creates it on the destination. */
    ddl: string;
    /** Multi-statement definitions (e.g. multi-statement table DDL), in order; `ddl` is their text for comparing. */
    statements?: string[];
    /** Extra dialect metadata needed to alter an object in place (enum labels, sequence options...). */
    meta?: Record<string, unknown>;
    sqlMode?: string;
    timeZone?: string;
    /** Events: the status clause the source has, before mirroring. */
    eventStatus?: EventStatus;
    /** Equal on two sides exactly when the objects are in sync. */
    signature: string;
}

/** `detail` is a count while a step runs ("12 of 310 tables"), never a name, a version or an error text. */
type CheckReport = (step: BackupCheckStep, state: BackupCheckState, detail?: string) => void;
/** Runs one step: `running` before, `done` after, `failed` when it throws (the error still propagates). */
declare function checkStep<T>(report: CheckReport | undefined, step: BackupCheckStep, work: () => Promise<T>): Promise<T>;
/** Ends a step that already reported `done` as something the user should look at (it found a gap, not an error). */
declare function warnStep(report: CheckReport | undefined, step: BackupCheckStep): void;

interface SqlRows {
    rows: Record<string, unknown>[];
    affectedRows?: number;
}
/** Writes the destination on one private connection. */
interface TargetSession {
    query(sql: string, params?: unknown[]): Promise<SqlRows>;
    /** `START TRANSACTION` ... `COMMIT`, with a `ROLLBACK` when `fn` throws. */
    transaction<T>(fn: () => Promise<T>): Promise<T>;
}

type SqlQuery = (sql: string, params?: unknown[]) => Promise<SqlRows>;
interface Built {
    sql: string;
    params: unknown[];
}
type DefMap = Map<string, ObjectDefinition>;
/** The SQL a table's checksum diff is made of. Both servers run the same statement over the same key range. */
interface TableSql {
    /** `COUNT`, and the two accumulators, over a key range (a table without a key: the whole table). */
    rangeHash(args: {
        table: TableRef;
        columns: MirrorColumn[];
        keyCols: string[];
        keyTypes: Record<string, string>;
        range: KeyRange;
        q: (n: string) => string;
    }): Built;
    /** The key `offset` rows into a range, as the text the server prints. */
    boundary(args: {
        table: TableRef;
        keyColumns: MirrorColumn[];
        keyTypes: Record<string, string>;
        range: KeyRange;
        offset: number;
        q: (n: string) => string;
    }): Built;
    /** The keys at `step`, `2 * step`, ... rows of a range, in one query. */
    boundaries(args: {
        table: TableRef;
        keyColumns: MirrorColumn[];
        keyTypes: Record<string, string>;
        range: KeyRange;
        step: number;
        q: (n: string) => string;
    }): Built;
    /** The hashes of every bucket of a range (`bucket`, `n`, `x`, `s` per row). */
    bucketHash(args: {
        table: TableRef;
        columns: MirrorColumn[];
        keyColumns: MirrorColumn[];
        keyTypes: Record<string, string>;
        range: KeyRange;
        boundaries: KeyValues[];
        q: (n: string) => string;
    }): Built;
    /** The rows of a range in key order, read so that writing them back reproduces them exactly. */
    rangeRows(args: {
        table: TableRef;
        columns: MirrorColumn[];
        keyCols: string[];
        keyTypes: Record<string, string>;
        range: KeyRange;
        q: (n: string) => string;
    }): Built;
    rangeDelete(args: {
        table: TableRef;
        keyCols: string[];
        keyTypes: Record<string, string>;
        range: KeyRange;
        q: (n: string) => string;
    }): Built;
    /** A table with no key is read in pages; a page has to be stable inside one snapshot. */
    unkeyedPage(args: {
        table: TableRef;
        columns: MirrorColumn[];
        limit: number;
        offset: number;
        q: (n: string) => string;
    }): Built;
    /** Empties a table (inside the caller's transaction or not). */
    clearTable(session: TargetSession, table: TableRef, q: (n: string) => string): Promise<void>;
    normaliseRows(rows: Record<string, unknown>[], columns: MirrorColumn[]): void;
    /** Statements that insert the rows, each within the server's statement limits. */
    inserts(shape: {
        table: TableRef;
        columns: MirrorColumn[];
    }, rows: Record<string, unknown>[], ctx: {
        q: (n: string) => string;
        maxAllowedPacket?: number;
    }): Built[];
}
interface DatabaseInfo {
    /** What the destination database is created with (charset and collation, encoding and locale...). */
    properties: Record<string, unknown>;
}
interface TableShape {
    columns: MirrorColumn[];
    keyColumns: MirrorColumn[] | null;
}
interface FinalizeContext {
    source: SqlQuery;
    target: SqlQuery;
    database: string;
    q: (n: string) => string;
    sourceRefs: ObjectRef[];
    warn: (message: string) => void;
}
interface BackupDialect {
    readonly id: DialectId;
    /** Display name (e.g. the dialect name): for messages. */
    readonly label: string;
    /** Databases the picker never offers. */
    readonly systemDatabases: ReadonlySet<string>;
    /** The destination write session's settings. */
    readonly session: WriteSessionOptions;
    /** Kinds in the order they are dropped from the destination (the reverse of how they are created). */
    readonly dropOrder: readonly ObjectKind[];
    /**
     * Groups of kinds created before any table (a table's columns may name a type, a sequence or a function). Kinds of
     * one group are created together, so they may name each other.
     */
    readonly beforeTables: readonly (readonly ObjectKind[])[];
    /** Groups of kinds created once the tables and their data are in. */
    readonly afterTables: readonly (readonly ObjectKind[])[];
    /** Kinds that may name each other in any order: retried until a pass makes no progress. */
    readonly retryKinds: ReadonlySet<ObjectKind>;
    /** Kinds tried before the tables that may only work after them: a failure there is not reported (the later phase retries). */
    readonly lateKinds: ReadonlySet<ObjectKind>;
    /** The destination's triggers would fire on copied rows: drop them around a table's repairs. */
    readonly suspendsTriggers: boolean;
    /**
     * Triggers that still fire when `suspendsTriggers` is false (e.g. ENABLE ALWAYS / ENABLE REPLICA ones run even with
     * session_replication_role = replica): those alone are dropped around a table's repairs and put back.
     */
    suspendsTrigger?(def: ObjectDefinition): boolean;
    /** Rebuilding a table can take other objects with it (`DROP ... CASCADE`): list the destination again afterwards. */
    readonly rebuildCascades: boolean;
    readonly tableSql: TableSql;
    /**
     * An object every new database already has (e.g. an empty `public` schema). It says nothing about what the database
     * holds, so it does not count toward the drop guard's "the source is empty" or "most of the destination goes" tests.
     */
    isDefaultObject?(ref: ObjectRef): boolean;
    readIdentity(adapter: DatabaseAdapter): Promise<ServerIdentity>;
    checkCompatibility(source: ServerIdentity, target: ServerIdentity): string | null;
    versionNote(source: ServerIdentity, target: ServerIdentity): string | null;
    /** Features the source's definitions use that the destination's release lacks: one warning each. */
    fitWarnings?(source: ServerIdentity, target: ServerIdentity, defs: Iterable<ObjectDefinition>): string[];
    preflight(source: DatabaseAdapter, target: DatabaseAdapter, database: string, 
    /** Told as each step of the check starts and ends, so a window can show what is being checked. */
    report?: CheckReport): Promise<BackupPreflight>;
    /** The source database's properties, or null when it does not exist. */
    readDatabase(query: SqlQuery, database: string): Promise<DatabaseInfo | null>;
    /** Creates the destination database like the source when it is missing (and aligns what can be aligned). */
    ensureTargetDatabase(target: DatabaseAdapter, database: string, info: DatabaseInfo, q: (n: string) => string): Promise<void>;
    listObjects(query: SqlQuery, database: string): Promise<ObjectRef[]>;
    /** Every definition of `refs`; one that cannot be read is reported through `onUnreadable` and left out. */
    readDefinitions(query: SqlQuery, database: string, refs: ObjectRef[], side: 'source' | 'target', q: (n: string) => string, onUnreadable: (ref: ObjectRef, reason: string) => void): Promise<DefMap>;
    /** Tables the account lists but cannot read in full: labels of the ones a mirror could mistake for deleted. */
    findInaccessibleTables(query: SqlQuery, database: string, tables: ObjectRef[], q: (n: string) => string): Promise<string[]>;
    /** For a destination object the source does not list: is it proven gone (not merely hidden from the account)? */
    createDropProver(query: SqlQuery, database: string, q: (n: string) => string): (candidate: ObjectRef) => Promise<boolean>;
    /** Why unproven destination objects of `kind` were left in place, when `createDropProver` can return false. */
    unprovenDropWarning(kind: ObjectKind, count: number): string;
    dropStatement(ref: ObjectRef, q: (n: string) => string): string;
    /** Drops (when present) and creates one object on the destination. */
    create(query: SqlQuery, def: ObjectDefinition, q: (n: string) => string, existing?: ObjectDefinition): Promise<void>;
    /** Average row length per table id, to size chunks. */
    tableStats(query: SqlQuery, database: string): Promise<Map<string, number>>;
    readShape(query: SqlQuery, database: string, table: ObjectRef): Promise<TableShape>;
    /** Warnings after a table was (re)created from the source's definition. */
    afterTableCreated?(args: {
        target: SqlQuery;
        srcDef: ObjectDefinition;
        ref: ObjectRef;
        database: string;
        q: (n: string) => string;
        /** The two servers are the same release, so they should print a table alike. */
        sameRelease: boolean;
    }): Promise<string[]>;
    /** After a table's rows are level (e.g. an auto-increment counter). */
    afterTableSynced?(args: {
        target: SqlQuery;
        srcDef: ObjectDefinition;
        ref: ObjectRef;
        database: string;
        q: (n: string) => string;
    }): Promise<void>;
    /** After every object is mirrored (e.g. sequence values, objects that are not mirrored). */
    finalize?(ctx: FinalizeContext): Promise<void>;
}

export { checkStep as j, refKey as k, refLabel as l, namespaceKey as n, readRangeHash as r, sameHash as s, tableIdOf as t, warnStep as w };
export type { BackupDialect as B, CheckReport as C, DatabaseInfo as D, EventStatus as E, FinalizeContext as F, KeyRange as K, MirrorColumn as M, ObjectDefinition as O, RangeHash as R, SqlQuery as S, TableRef as T, Built as a, DefMap as b, KeyValues as c, ObjectKind as d, ObjectRef as e, SqlRows as f, TableShape as g, TableSql as h, TargetSession as i };
