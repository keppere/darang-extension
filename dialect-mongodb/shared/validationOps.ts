// ──────────────────────────────────────────────
// validationOps.ts: the validation rules of a collection, what the ops on them take and give, and the limits of a check.
// ──────────────────────────────────────────────

import { storedValueRefusal } from './mongoGuard';
import type { MongoValue } from './mongoValue';
import type { MongoCollectionTarget } from './ops';

export const VALIDATION_LEVELS = ['strict', 'moderate', 'off'] as const;
export type MongoValidationLevel = (typeof VALIDATION_LEVELS)[number];

export const VALIDATION_ACTIONS = ['error', 'warn', 'errorAndLog'] as const;
export type MongoValidationAction = (typeof VALIDATION_ACTIONS)[number];

export interface MongoValidationRules {
  /** Absent when the collection has no rules. */
  readonly validatorEjson?: string;
  readonly level: MongoValidationLevel;
  readonly action: MongoValidationAction;
}

/** What the server does when nobody chose anything. */
export const NO_RULES: MongoValidationRules = { level: 'strict', action: 'error' };

/** An empty validator lets everything through, and without one the level and action mean nothing. */
export function normalRules(rules: MongoValidationRules): MongoValidationRules {
  const { validatorEjson, level, action } = rules;
  return validatorEjson === undefined || validatorEjson === '{}'
    ? NO_RULES
    : { validatorEjson, level, action };
}

export function sameRules(left: MongoValidationRules, right: MongoValidationRules): boolean {
  const [a, b] = [normalRules(left), normalRules(right)];
  return a.validatorEjson === b.validatorEjson && a.level === b.level && a.action === b.action;
}

/** Why a validator cannot be sent to the server; absent when it can. The server runs it with every write. */
export function validatorRefusal(validator: MongoValue): string | undefined {
  if (validator.kind !== 'object') return 'Validation rules must be an object.';
  return storedValueRefusal(validator)
    ? 'Validation rules cannot hold JavaScript ($where, $function, $accumulator, mapReduce), $out or $merge, not even as the name of a field: they would run with every write.'
    : undefined;
}

export interface MongoValidation {
  readonly rules: MongoValidationRules;
  /** Why this can have no rules at all, as a view; absent when it can. */
  readonly unsupported?: string;
  /** Why the rules cannot be saved over this connection; absent when they can. */
  readonly saveRefusal?: string;
  /** The server can both refuse a document and log it. */
  readonly hasErrorAndLog: boolean;
}

export interface MongoSetValidatorRequest extends MongoCollectionTarget {
  /** The rules as they were read. Others that are there now are never overwritten. */
  readonly loaded: MongoValidationRules;
  readonly rules: MongoValidationRules;
}

export type MongoSetValidatorResult =
  | { readonly kind: 'saved'; readonly rules: MongoValidationRules }
  /** Nothing was saved: someone else changed the rules, and `current` is what is there now. */
  | { readonly kind: 'conflict'; readonly current: MongoValidationRules };

export interface MongoTestValidatorRequest extends MongoCollectionTarget {
  readonly validatorEjson: string;
}

export interface MongoFailedRule {
  /** `address.city`, `items[].sku`; empty for the whole document. */
  readonly path: string;
  /** Goes on from the path: `is required`, `must be int`. */
  readonly rule: string;
}

export interface MongoFailingDocument {
  readonly idEjson: string;
  /** Absent for a document too large to show in a list. */
  readonly documentEjson?: string;
  /** Empty when the server did not say. */
  readonly failed: readonly MongoFailedRule[];
}

export interface MongoValidatorTest {
  readonly checked: number;
  /** How many of the checked documents break the rules. */
  readonly failing: number;
  /** The first of them, by `_id`. */
  readonly first: readonly MongoFailingDocument[];
  /** The server's own estimate of the documents there are. */
  readonly total: number;
  /** The limit that ended the check before the last document. */
  readonly endedBy?: 'count' | 'time';
}

export interface ValidatorTestBudget {
  readonly documents: number;
  readonly maxTimeMs: number;
  readonly firstChunk: number;
}

export const VALIDATOR_TEST_BUDGET: ValidatorTestBudget = {
  documents: 1_000_000,
  maxTimeMs: 30_000,
  firstChunk: 1_000
};
