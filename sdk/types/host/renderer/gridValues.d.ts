import { DialectId } from '@shared/types/connection.types';
import '../../chunks/core-CeT0ajQV.js';
import '@shared/types/query.types';
import '../../chunks/tabs.types-B7_XyxD7.js';
import '@host/shared/dialects/queryExecution';
import '@shared/types/document.types';
import '@shared/types/planDiff.types';
import '@host/renderer/tabKinds';

/**
 * Returns true when the declared field type is an integer type
 * (TINYINT, SMALLINT, MEDIUMINT, INT, INTEGER, BIGINT, INT2, INT4, INT8,
 * HUGEINT, UHUGEINT, UBIGINT, UINTEGER, USMALLINT, UTINYINT,
 * and BIT when the dialect's `bitIsInteger` capability is set) with optional decoration (length, UNSIGNED, ZEROFILL).
 * Does not match array types such as INTEGER[].
 */
declare function isIntegerField(fieldType?: string, dialect?: DialectId): boolean;
/**
 * Resolve a BIT value: if it is a Buffer/Uint8Array (from older adapters), convert
 * to an unsigned integer (number or digit string); otherwise return untouched.
 */
declare function resolveBitValue(value: unknown, fieldType?: string): unknown;

export { isIntegerField, resolveBitValue };
