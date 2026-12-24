// ──────────────────────────────────────────────
// jsonSchemaDraft.ts: a `$jsonSchema` validator that every document the schema was read from meets.
// ──────────────────────────────────────────────

import {
  MONGO_NULL,
  mongoArray,
  mongoObject,
  mongoString,
  type MongoEntry,
  type MongoObject,
  type MongoValueKind
} from './mongoValue';
import type { InferredField, InferredNode, InferredSchema, PathChoices } from './schemaAnalyser';
import { validatorRefusal } from './validationOps';

/** The server nests BSON 200 levels deep at most, and each level of a document takes two in a schema. */
const MAX_DEPTH = 40;

/** What `bsonType` calls a kind, where that is not its own name. */
const BSON_TYPES: Partial<Record<MongoValueKind, readonly string[]>> = {
  binary: ['binData'],
  code: ['javascript', 'javascriptWithScope']
};

export interface DraftOptions {
  /** Fields that hold only a few different texts, to be limited to those. Left out unless the user asked for it. */
  readonly choices?: readonly PathChoices[];
}

export function draftValidator(
  { fields, isTruncated }: InferredSchema,
  { choices = [] }: DraftOptions = {}
): MongoObject {
  const choicesAt = new Map(choices.map(({ path, values }) => [path, values]));

  function valueSchema(node: InferredNode, depth: number): MongoObject {
    const seen = node.types.filter(({ count }) => count > 0);
    // A field that only the present validator names keeps the types it has there.
    const kinds = (seen.length > 0 ? seen : node.types).map(({ type }) => type);
    const entries: MongoEntry[] = [];
    if (kinds.length > 0) entries.push(['bsonType', bsonTypes(kinds)]);
    const values = choicesAt.get(node.path);
    if (values) {
      const texts = values.map(mongoString);
      entries.push(['enum', mongoArray(kinds.includes('null') ? [...texts, MONGO_NULL] : texts)]);
    }
    if (depth >= MAX_DEPTH) return mongoObject(entries);
    entries.push(...objectRules(node.fields, depth));
    if (node.items) entries.push(['items', valueSchema(node.items, depth + 1)]);
    return mongoObject(entries);
  }

  function objectRules(fields: readonly InferredField[], depth: number): MongoEntry[] {
    const named = fields.filter(field => !field.isDataKey && canBeNamed(field.name));
    const required = named.filter(({ count, outOf }) => count > 0 && count === outOf);
    const properties = named
      .filter(({ name }) => canBeKey(name))
      .map((field): MongoEntry => [field.name, valueSchema(field, depth + 1)]);
    const rules: MongoEntry[] = [];
    if (required.length > 0) {
      rules.push(['required', mongoArray(required.map(({ name }) => mongoString(name)))]);
    }
    if (properties.length > 0) rules.push(['properties', mongoObject(properties)]);
    const [first] = fields;
    // Next to other fields, one that has no rule here would be judged as if it were one of these keys.
    if (first?.isDataKey && fields.length === 1 && !isTruncated) {
      rules.push(['additionalProperties', valueSchema(first, depth + 1)]);
    }
    return rules;
  }

  return mongoObject([
    ['$jsonSchema', mongoObject([['bsonType', mongoString('object')], ...objectRules(fields, 0)])]
  ]);
}

/** The server reads a name in a schema as a path, so it finds no field called `a.b` and refuses `$a` and an empty one. */
function canBeNamed(name: string): boolean {
  return name !== '' && !name.includes('.') && !name.startsWith('$');
}

/** Some names cannot be keys of rules here, whatever they mean there. Such a field can still be required. */
function canBeKey(name: string): boolean {
  return validatorRefusal(mongoObject([[name, MONGO_NULL]])) === undefined;
}

function bsonTypes(kinds: readonly MongoValueKind[]) {
  const names = kinds.flatMap(kind => BSON_TYPES[kind] ?? [kind]).map(mongoString);
  return names.length === 1 ? names[0] : mongoArray(names);
}
