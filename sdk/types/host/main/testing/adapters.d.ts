import { DatabaseAdapter } from '../backup.js';
import { DialectId } from '@shared/types/connection.types';
import { ColumnInfo, IndexInfo, ForeignKeyInfo, ViewDefinition, TriggerDefinition, FunctionInfo, SequenceInfo, EventDefinition } from '@shared/types/query.types';
import '@host/shared/dialects/queryExecution';
import '@shared/types/export.types';
import '@shared/types/import.types';

interface FakeTable {
    schema: string;
    name: string;
    kind?: 'table' | 'view' | 'materialized_view';
    columns?: ColumnInfo[];
    indexes?: IndexInfo[];
    foreignKeys?: ForeignKeyInfo[];
    checks?: {
        name: string;
        expression: string;
    }[];
    primaryKeys?: string[];
    rows?: Record<string, unknown>[];
    view?: ViewDefinition;
}
interface CatalogRule {
    match: RegExp;
    rows: Record<string, unknown>[] | ((params: unknown[]) => Record<string, unknown>[]);
}
interface FakeFixture {
    dialect: DialectId;
    database: string;
    schemas?: string[];
    tables?: FakeTable[];
    triggers?: {
        schema: string;
        def: TriggerDefinition;
    }[];
    functions?: {
        schema: string;
        info: FunctionInfo;
    }[];
    procedures?: {
        schema: string;
        info: FunctionInfo;
    }[];
    sequences?: {
        schema: string;
        info: SequenceInfo;
    }[];
    events?: EventDefinition[];
    catalog?: CatalogRule[];
    /** SQL patterns whose execution throws (to pin warn-and-continue paths). */
    failQueries?: RegExp[];
    /** Adapter methods that throw when called. */
    failMethods?: string[];
    isMariaDB?: boolean;
    version?: string;
    /** Give the adapter createMaterializedView / refreshMaterializedView / dropMaterializedView (PostgreSQL). */
    materializedViews?: boolean;
    /** Give the adapter beginReadSnapshot / querySnapshot / endReadSnapshot. */
    snapshot?: boolean;
}
interface CallRecord {
    method: string;
    args: unknown[];
}
declare function createFakeAdapter(fixture: FakeFixture, log: CallRecord[]): DatabaseAdapter;

/** A column with the defaults most fixtures want (nullable, not a key). */
declare function col(name: string, type: string, extra?: Partial<ColumnInfo>): ColumnInfo;
/** A NOT NULL primary-key column. */
declare function pk(name: string, type: string, extra?: Partial<ColumnInfo>): ColumnInfo;

export { col, createFakeAdapter, pk };
export type { CallRecord, CatalogRule, FakeFixture, FakeTable };
