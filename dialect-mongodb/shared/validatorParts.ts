// ──────────────────────────────────────────────
// validatorParts.ts: a validator taken apart into its single rules. A document meets the validator exactly when it meets
// every part, so the server can be asked which of them a document breaks. It says so itself only for a refused write.
// ──────────────────────────────────────────────

import { shellKey, shellText } from './mongoShellText';
import {
  mongoArray,
  mongoObject,
  objectEntry,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from './mongoValue';
import { childPath } from './schemaAnalyser';
import type { MongoFailedRule } from './validationOps';
import { clipText } from './valueText';

export interface ValidatorPart extends MongoFailedRule {
  /** A validator with this rule alone. */
  readonly validator: MongoObject;
}

const MAX_RULE_TEXT = 200;

const only = (key: string, value: MongoValue): MongoObject => mongoObject([[key, value]]);

const ruleText = (key: string, value: MongoValue) =>
  clipText(`${shellKey(key)}: ${shellText(value)}`, MAX_RULE_TEXT);

/** Query operators next to each other all have to match, as do the items of `$and`. */
export function validatorParts(validator: MongoObject): ValidatorPart[] {
  return validator.entries.flatMap(([key, value]): ValidatorPart[] => {
    if (key === '$jsonSchema' && value.kind === 'object') {
      return schemaParts(value, '', schema => only('$jsonSchema', schema));
    }
    if (key === '$and' && value.kind === 'array' && value.items.every(isObject)) {
      return value.items.flatMap(validatorParts);
    }
    if (key === '$comment') return [];
    const [path, rule] = key.startsWith('$')
      ? ['', `must match ${ruleText(key, value)}`]
      : [key, `must match ${clipText(shellText(value), MAX_RULE_TEXT)}`];
    return [{ path, rule, validator: only(key, value) }];
  });
}

const isObject = (value: MongoValue): value is MongoObject => value.kind === 'object';

/** Puts a schema for the values at a path into a validator for the whole document. */
type Wrap = (schema: MongoObject) => MongoObject;

/** Keywords that say nothing about a document. */
const DESCRIPTIONS: ReadonlySet<string> = new Set(['title', 'description']);

/** A keyword whose meaning depends on others next to it, which then stay in its part. */
const TOGETHER: ReadonlyMap<string, readonly string[]> = new Map([
  ['minimum', ['exclusiveMinimum']],
  ['maximum', ['exclusiveMaximum']],
  ['additionalItems', ['items']]
]);
const DEPENDENT: ReadonlySet<string> = new Set(['exclusiveMinimum', 'exclusiveMaximum']);

function schemaParts(schema: MongoObject, path: string, wrap: Wrap): ValidatorPart[] {
  return schema.entries.flatMap(([keyword, value]): ValidatorPart[] => {
    if (DESCRIPTIONS.has(keyword)) return [];
    if (DEPENDENT.has(keyword) && objectEntry(schema, baseOf(keyword))) return [];
    switch (keyword) {
      case 'required':
        if (value.kind !== 'array') break;
        return value.items.map(name => ({
          path: name.kind === 'string' ? childPath(path, name.value) : path,
          rule: 'is required',
          validator: wrap(only('required', mongoArray([name])))
        }));
      case 'properties':
        if (!isObject(value) || !value.entries.every(([, property]) => isObject(property))) break;
        return value.entries.flatMap(([name, property]) =>
          isObject(property)
            ? schemaParts(property, childPath(path, name), inner =>
                wrap(only('properties', only(name, inner)))
              )
            : []
        );
      case 'items':
        if (!isObject(value)) break;
        return schemaParts(value, `${path}[]`, inner => wrap(only('items', inner)));
      case 'additionalProperties':
        return [
          {
            path,
            rule: value.kind === 'bool' ? 'has a field the rules do not name' : keywordRule(value),
            validator: wrap(mongoObject([...namedProperties(schema), [keyword, value]]))
          }
        ];
      case 'additionalItems':
        // Without a list of schemas for the first items, the server ignores it.
        if (objectEntry(schema, 'items')?.kind !== 'array') return [];
        break;
      case 'bsonType':
      case 'type':
        return [
          { path, rule: `must be ${typeNames(value)}`, validator: wrap(only(keyword, value)) }
        ];
      default:
    }
    const others = (TOGETHER.get(keyword) ?? []).flatMap((name): MongoEntry[] => {
      const other = objectEntry(schema, name);
      return other ? [[name, other]] : [];
    });
    const rule = [[keyword, value] as MongoEntry, ...others]
      .map(([name, own]) => ruleText(name, own))
      .join(', ');
    const validator = wrap(mongoObject([[keyword, value], ...others]));
    return [{ path, rule: `must match ${clipText(rule, MAX_RULE_TEXT)}`, validator }];
  });
}

const baseOf = (keyword: string) => (keyword === 'exclusiveMinimum' ? 'minimum' : 'maximum');

const keywordRule = (value: MongoValue) =>
  `must match ${ruleText('additionalProperties', value)} in every field the rules do not name`;

/** The fields that are not additional, without their own rules. */
function namedProperties(schema: MongoObject): MongoEntry[] {
  return ['properties', 'patternProperties'].flatMap((keyword): MongoEntry[] => {
    const named = objectEntry(schema, keyword);
    if (named?.kind !== 'object') return [];
    return [[keyword, mongoObject(named.entries.map(([name]) => [name, mongoObject()]))]];
  });
}

function typeNames(value: MongoValue): string {
  const names = value.kind === 'array' ? value.items : [value];
  return names.map(name => (name.kind === 'string' ? name.value : shellText(name))).join(' or ');
}
