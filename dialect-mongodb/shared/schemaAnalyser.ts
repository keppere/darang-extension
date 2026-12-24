// ──────────────────────────────────────────────
// schemaAnalyser.ts: the fields of a collection, inferred from some of its documents and its `$jsonSchema` validator.
//
// Example values are document data, so they come apart from the fields: a caller that may not pass row values on, such
// as the assistant's, leaves them out.
// ──────────────────────────────────────────────

import { shellText } from './mongoShellText';
import { objectEntry, type MongoObject, type MongoValue, type MongoValueKind } from './mongoValue';

/** Fields and array items together, per collection. */
export const MAX_SCHEMA_PATHS = 1000;
const MAX_EXAMPLES = 3;
const MAX_EXAMPLE_LENGTH = 40;
/** A field with more different texts than this holds free text, not one of a few choices. */
const MAX_CHOICES = 12;
const MAX_CHOICE_LENGTH = 100;

export interface InferredType {
  readonly type: MongoValueKind;
  /** How many values had it; 0 when only the validator names it. */
  readonly count: number;
}

export interface InferredNode {
  /** `address.city`, `items[].sku`; a name that is no plain word is quoted, as in `prices["a.b"]`. Unique. */
  readonly path: string;
  /** The most frequent first. */
  readonly types: readonly InferredType[];
  /** The fields of the values that are objects. */
  readonly fields: readonly InferredField[];
  /** The items of the values that are arrays, all together. */
  readonly items?: InferredNode;
}

export interface InferredField extends InferredNode {
  /** `<key>` when it stands for all the keys of a nested object that look like data. */
  readonly name: string;
  readonly isDataKey: boolean;
  /** How many of the `outOf` objects around it have the field; 0 when only the validator names it. */
  readonly count: number;
  readonly outOf: number;
}

export interface InferredSchema {
  readonly documentCount: number;
  readonly fields: readonly InferredField[];
  /** There are more paths than `MAX_SCHEMA_PATHS`; the others are left out. */
  readonly isTruncated: boolean;
}

export interface PathExamples {
  readonly path: string;
  /** Shell text, cut when it is long. */
  readonly values: readonly string[];
}

/** Every value a field had, where it held only texts, and few different ones that came back. */
export interface PathChoices {
  readonly path: string;
  readonly values: readonly string[];
}

export interface SchemaAnalyser {
  add(documents: readonly MongoObject[]): void;
  /** What the documents so far say. More can be added afterwards. */
  schema(): InferredSchema;
  examples(): readonly PathExamples[];
  choices(): readonly PathChoices[];
}

/**
 * `validator` is the collection's validator, `{ $jsonSchema: … }`. It is read first, so that its fields are there even
 * when the documents alone reach the path limit.
 */
export function createSchemaAnalyser(validator?: MongoObject): SchemaAnalyser {
  return new Analyser(validator);
}

const DATA_KEY = '<key>';

/** Keys that are values: digits, dates, ObjectIds, UUIDs, other long hexadecimal ids, e-mail addresses. */
const DATA_KEY_RE =
  /^(?:\d+|\d{4}-\d{2}(?:-\d{2}(?:[T ].*)?)?|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?=.*\d)[0-9a-f]{16,}|[^@\s]+@[^@\s]+\.[^@\s]+)$/i;

/** What is known of the values at one path. */
interface PathNode {
  readonly path: string;
  readonly types: Map<MongoValueKind, number>;
  readonly fields: Map<string, FieldNode>;
  /** The one entry for all the keys that look like data. */
  dataKeys?: FieldNode;
  items?: PathNode;
  readonly examples: Set<string>;
  /** The different texts, as long as they can be a few choices. */
  texts?: Set<string>;
}

interface FieldNode extends PathNode {
  readonly name: string;
  count: number;
  /** The last object it was counted in: several keys of one object can lead to the same `<key>`. */
  lastObject?: number;
  /** When a document had it first, for the order of the fields. */
  firstSeen: number;
}

function pathNode(path: string): PathNode {
  return { path, types: new Map(), fields: new Map(), examples: new Set(), texts: new Set() };
}

/** Without a document that has it, a field comes after all that have one. */
function fieldNode(path: string, name: string): FieldNode {
  return { ...pathNode(path), name, count: 0, firstSeen: Number.MAX_SAFE_INTEGER };
}

export function childPath(parent: string, name: string): string {
  if (!/^[\p{L}_$][\p{L}\p{N}_$-]*$/u.test(name)) return `${parent}[${JSON.stringify(name)}]`;
  return parent === '' ? name : `${parent}.${name}`;
}

class Analyser implements SchemaAnalyser {
  private readonly root = pathNode('');
  private documentCount = 0;
  private pathCount = 0;
  /** Numbers the objects read and the fields first seen. */
  private clock = 0;
  private isTruncated = false;

  constructor(validator: MongoObject | undefined) {
    if (validator) this.readValidator(validator);
  }

  add(documents: readonly MongoObject[]): void {
    this.documentCount += documents.length;
    for (const document of documents) this.readFields(this.root, document);
  }

  schema(): InferredSchema {
    return {
      documentCount: this.documentCount,
      fields: inferredFields(this.root, this.documentCount),
      isTruncated: this.isTruncated
    };
  }

  examples(): PathExamples[] {
    const found: PathExamples[] = [];
    const visit = (node: PathNode) => {
      if (node.examples.size > 0) found.push({ path: node.path, values: [...node.examples] });
      childrenOf(node).forEach(visit);
      if (node.items) visit(node.items);
    };
    visit(this.root);
    return found;
  }

  choices(): PathChoices[] {
    const found: PathChoices[] = [];
    const visit = (node: PathNode) => {
      const count = node.types.get('string') ?? 0;
      const hasOnlyTexts = [...node.types].every(
        ([type, seen]) => seen === 0 || type === 'string' || type === 'null'
      );
      const texts = node.texts ?? new Set();
      if (hasOnlyTexts && texts.size > 0 && count >= 2 * texts.size) {
        found.push({ path: node.path, values: [...texts].sort() });
      }
      childrenOf(node).forEach(visit);
      if (node.items) visit(node.items);
    };
    visit(this.root);
    return found;
  }

  // ── Documents ──

  private readFields(node: PathNode, object: MongoObject): void {
    const serial = ++this.clock;
    for (const [name, value] of object.entries) {
      const field = node.fields.get(name) ?? this.fieldFor(node, name);
      if (!field) continue;
      if (field.count === 0) field.firstSeen = ++this.clock;
      if (field.lastObject !== serial) field.count++;
      field.lastObject = serial;
      this.readValue(field, value);
    }
  }

  private readValue(node: PathNode, value: MongoValue): void {
    node.types.set(value.kind, (node.types.get(value.kind) ?? 0) + 1);
    if (value.kind === 'string') noteText(node, value.value);
    if (value.kind === 'object') {
      this.readFields(node, value);
    } else if (value.kind === 'array') {
      if (value.items.length === 0) return;
      const items = this.itemsOf(node);
      if (items) for (const item of value.items) this.readValue(items, item);
    } else if (node.examples.size < MAX_EXAMPLES) {
      const example = exampleText(value);
      if (example !== undefined) node.examples.add(example);
    }
  }

  // ── Paths ──

  private fieldFor(node: PathNode, name: string): FieldNode | undefined {
    // The fields at the top are the columns of the table view, whatever they are called.
    const isDataKey = node !== this.root && DATA_KEY_RE.test(name);
    return isDataKey ? this.dataKeysOf(node) : this.namedField(node, name);
  }

  private namedField(node: PathNode, name: string): FieldNode | undefined {
    const known = node.fields.get(name);
    if (known || !this.takePath()) return known;
    const field = fieldNode(childPath(node.path, name), name);
    node.fields.set(name, field);
    return field;
  }

  private dataKeysOf(node: PathNode): FieldNode | undefined {
    if (node.dataKeys || !this.takePath()) return node.dataKeys;
    const path = node.path === '' ? DATA_KEY : `${node.path}.${DATA_KEY}`;
    node.dataKeys = fieldNode(path, DATA_KEY);
    return node.dataKeys;
  }

  private itemsOf(node: PathNode): PathNode | undefined {
    if (node.items || !this.takePath()) return node.items;
    node.items = pathNode(`${node.path}[]`);
    return node.items;
  }

  private takePath(): boolean {
    if (this.pathCount >= MAX_SCHEMA_PATHS) {
      this.isTruncated = true;
      return false;
    }
    this.pathCount++;
    return true;
  }

  // ── The validator ──

  /** `$jsonSchema` can stand next to query operators, also inside `$and`. */
  private readValidator(validator: MongoObject): void {
    const schema = objectEntry(validator, '$jsonSchema');
    if (schema) this.readJsonSchema(this.root, schema);
    for (const part of arrayItems(objectEntry(validator, '$and'))) {
      if (part.kind === 'object') this.readValidator(part);
    }
  }

  private readJsonSchema(node: PathNode, schema: MongoValue): void {
    if (schema.kind !== 'object') return;
    for (const type of schemaTypes(schema)) {
      if (!node.types.has(type)) node.types.set(type, 0);
    }
    for (const [name, property] of objectEntries(objectEntry(schema, 'properties'))) {
      const field = this.namedField(node, name);
      if (field) this.readJsonSchema(field, property);
    }
    for (const [, property] of objectEntries(objectEntry(schema, 'patternProperties'))) {
      const field = this.dataKeysOf(node);
      if (field) this.readJsonSchema(field, property);
    }
    const items = objectEntry(schema, 'items');
    const itemSchemas = items?.kind === 'object' ? [items] : arrayItems(items);
    const itemsNode = itemSchemas.length > 0 ? this.itemsOf(node) : undefined;
    if (itemsNode) for (const item of itemSchemas) this.readJsonSchema(itemsNode, item);
    for (const combined of ['allOf', 'anyOf', 'oneOf']) {
      for (const part of arrayItems(objectEntry(schema, combined))) this.readJsonSchema(node, part);
    }
  }
}

function noteText(node: PathNode, text: string): void {
  if (!node.texts || node.texts.has(text)) return;
  if (node.texts.size === MAX_CHOICES || text.length > MAX_CHOICE_LENGTH) node.texts = undefined;
  else node.texts.add(text);
}

function objectEntries(value: MongoValue | undefined): MongoObject['entries'] {
  return value?.kind === 'object' ? value.entries : [];
}

function arrayItems(value: MongoValue | undefined): readonly MongoValue[] {
  return value?.kind === 'array' ? value.items : [];
}

const NUMBER_KINDS: readonly MongoValueKind[] = ['int', 'long', 'double', 'decimal'];

/** The names `bsonType` and `type` use, where they are not the kind's own. */
const SCHEMA_TYPES: ReadonlyMap<string, readonly MongoValueKind[]> = new Map([
  ['number', NUMBER_KINDS],
  ['boolean', ['bool']],
  ['binData', ['binary']],
  ['javascript', ['code']],
  ['javascriptWithScope', ['code']],
  ...(
    [
      'object',
      'array',
      'string',
      'bool',
      'null',
      'undefined',
      'minKey',
      'maxKey',
      'int',
      'long',
      'double',
      'decimal',
      'date',
      'objectId',
      'regex',
      'timestamp',
      'symbol',
      'dbPointer'
    ] as const
  ).map((kind): [string, MongoValueKind[]] => [kind, [kind]])
]);

/** Without a type, the values an `enum` lists tell it. */
function schemaTypes(schema: MongoObject): MongoValueKind[] {
  const declared = objectEntry(schema, 'bsonType') ?? objectEntry(schema, 'type');
  if (!declared) return arrayItems(objectEntry(schema, 'enum')).map(value => value.kind);
  const names = declared.kind === 'array' ? declared.items : [declared];
  return names.flatMap(name =>
    name.kind === 'string' ? (SCHEMA_TYPES.get(name.value) ?? []) : []
  );
}

// ── Results ──

function childrenOf(node: PathNode): FieldNode[] {
  return node.dataKeys ? [...node.fields.values(), node.dataKeys] : [...node.fields.values()];
}

/** In the order of the documents, then the fields that only the validator names. */
function inferredFields(node: PathNode, outOf: number): InferredField[] {
  const children = childrenOf(node).sort((left, right) => left.firstSeen - right.firstSeen);
  return children.map(field => ({
    ...inferredNode(field),
    name: field.name,
    isDataKey: field === node.dataKeys,
    count: field.count,
    outOf
  }));
}

function inferredNode(node: PathNode): InferredNode {
  return {
    path: node.path,
    types: [...node.types]
      .map(([type, count]) => ({ type, count }))
      .sort((left, right) => right.count - left.count),
    fields: inferredFields(node, node.types.get('object') ?? 0),
    ...(node.items ? { items: inferredNode(node.items) } : {})
  };
}

/** Undefined for a value that its type already says. */
function exampleText(value: MongoValue): string | undefined {
  if (['null', 'undefined', 'minKey', 'maxKey'].includes(value.kind)) return undefined;
  const text = shellText(value);
  if (text.length <= MAX_EXAMPLE_LENGTH) return text;
  // Not between the two halves of a character outside the basic plane.
  return `${text.slice(0, MAX_EXAMPLE_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…`;
}
