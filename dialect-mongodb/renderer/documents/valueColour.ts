import type { MongoValueKind } from '@ext/dialect-mongodb/shared/mongoValue';

/** The editor's own colours for literals, so a value looks the same here as in a query. */
export function valueColour(kind: MongoValueKind): string {
  switch (kind) {
    case 'string':
    case 'symbol':
    case 'regex':
      return 'text-sql-string';
    case 'int':
    case 'long':
    case 'double':
    case 'decimal':
      return 'text-sql-number';
    case 'bool':
    case 'null':
    case 'undefined':
    case 'minKey':
    case 'maxKey':
      return 'text-sql-keyword';
    case 'object':
    case 'array':
      return 'text-text-secondary';
    case 'date':
    case 'objectId':
    case 'binary':
    case 'timestamp':
    case 'code':
    case 'dbPointer':
      return 'text-sql-function';
    default:
      return kind satisfies never;
  }
}
