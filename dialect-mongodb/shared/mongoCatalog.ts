// ──────────────────────────────────────────────
// mongoCatalog.ts: the operators completion offers, with a line on each. The parser accepts any operator, so a name
// missing here can still be written.
// ──────────────────────────────────────────────

export type OperatorDocs = Readonly<Record<string, string>>;

/** At the top of a filter. */
export const FILTER_OPERATORS: OperatorDocs = {
  $and: 'Every condition matches: [{…}, {…}]',
  $or: 'At least one condition matches: [{…}, {…}]',
  $nor: 'No condition matches: [{…}, {…}]',
  $expr: 'An aggregation expression, to compare fields with each other',
  $text: 'Text search: { $search: "…" }, needs a text index',
  $jsonSchema: 'The document matches a JSON schema'
};

/** On one field of a filter. */
export const FIELD_OPERATORS: OperatorDocs = {
  $eq: 'Equal to the value',
  $ne: 'Not equal to the value, or missing',
  $gt: 'Greater than the value',
  $gte: 'Greater than or equal to the value',
  $lt: 'Less than the value',
  $lte: 'Less than or equal to the value',
  $in: 'One of the values: […]',
  $nin: 'None of the values: […]',
  $exists: 'The field is there (true) or missing (false)',
  $type: 'Has this BSON type, such as "string" or "date"',
  $regex: 'Matches the pattern',
  $not: 'Does not match the condition: {…}',
  $all: 'The array has all of these values',
  $elemMatch: 'One array item matches every condition: {…}',
  $size: 'The array has this many items',
  $mod: 'The remainder of a division: [divisor, remainder]',
  $near: 'Near a point, nearest first',
  $geoWithin: 'Inside a shape',
  $geoIntersects: 'Touches a shape',
  $bitsAllSet: 'These bits are all 1'
};

export const UPDATE_OPERATORS: OperatorDocs = {
  $set: 'Set fields: { field: value }',
  $unset: 'Remove fields: { field: "" }',
  $inc: 'Add to numbers: { field: 1 }',
  $mul: 'Multiply numbers: { field: 2 }',
  $min: 'Set when the new value is smaller',
  $max: 'Set when the new value is larger',
  $rename: 'Rename fields: { old: "new" }',
  $currentDate: 'Set to the current date: { field: true }',
  $setOnInsert: 'Set only when an upsert inserts',
  $push: 'Append to an array: { field: value }',
  $addToSet: 'Append to an array unless it is there',
  $pull: 'Remove matching items of an array',
  $pullAll: 'Remove these items of an array',
  $pop: 'Remove the last (1) or first (-1) item of an array',
  $bit: 'Bitwise and, or, xor'
};

/** The stages with a starter body are in `pipelineStages.ts`; these are the others worth a suggestion. */
export const STAGE_DOCS: OperatorDocs = {
  $match: 'Keep the documents that match a filter',
  $project: 'Choose and compute fields',
  $group: 'One document per group: { _id: "$field", n: { $sum: 1 } }',
  $sort: 'Order the documents: { field: -1 }',
  $limit: 'Pass on this many documents',
  $skip: 'Leave out the first documents',
  $unwind: 'One document per array item: "$items"',
  $lookup: 'Join another collection',
  $addFields: 'Add computed fields',
  $set: 'Add computed fields',
  $unset: 'Remove fields',
  $count: 'The number of documents, as this field',
  $facet: 'Several pipelines over the same documents',
  $bucket: 'Group into ranges you give',
  $bucketAuto: 'Group into this many even ranges',
  $sortByCount: 'Group by a value, the most frequent first',
  $sample: 'Random documents: { size: 10 }',
  $replaceRoot: 'Make a field the whole document',
  $replaceWith: 'Make an expression the whole document',
  $setWindowFields: 'Running totals, ranks and other window functions',
  $unionWith: 'Append the documents of another collection',
  $graphLookup: 'Follow references recursively',
  $geoNear: 'Order by distance from a point (first stage)',
  $densify: 'Fill gaps in a range of values',
  $fill: 'Fill missing values',
  $redact: 'Leave out parts of a document by a condition',
  $search: 'Full-text search in a search index (first stage)',
  $searchMeta: 'Counts and facets of a search (first stage)',
  $vectorSearch: 'The nearest vectors in a vector index (first stage)',
  $indexStats: 'How often each index is used',
  $collStats: 'Statistics of the collection',
  $out: 'Replace a collection with the result (writes)',
  $merge: 'Merge the result into a collection (writes)'
};

export const EXPRESSION_OPERATORS: OperatorDocs = {
  $sum: 'Sum of the values',
  $avg: 'Average of the values',
  $min: 'Smallest value',
  $max: 'Largest value',
  $first: 'First value',
  $last: 'Last value',
  $push: 'All values, as an array',
  $addToSet: 'The distinct values, as an array',
  $count: 'Number of documents in the group: {}',
  $add: 'Add numbers, or milliseconds to a date',
  $subtract: 'Subtract: [a, b]',
  $multiply: 'Multiply: [a, b]',
  $divide: 'Divide: [a, b]',
  $round: 'Round: [value, places]',
  $eq: 'a = b: [a, b]',
  $ne: 'a ≠ b: [a, b]',
  $gt: 'a > b: [a, b]',
  $gte: 'a ≥ b: [a, b]',
  $lt: 'a < b: [a, b]',
  $lte: 'a ≤ b: [a, b]',
  $and: 'All are true: […]',
  $or: 'One is true: […]',
  $not: 'Is not true: [a]',
  $cond: 'If, then, else: [condition, a, b]',
  $ifNull: 'The first value that is not null: [a, b]',
  $switch: 'The first branch whose case is true',
  $in: 'The value is in the array: [value, array]',
  $concat: 'Join strings: ["$a", " ", "$b"]',
  $toLower: 'In lower case',
  $toUpper: 'In upper case',
  $split: 'Split a string: ["$a", ","]',
  $substrCP: 'Part of a string: [text, start, length]',
  $size: 'Number of items in an array',
  $arrayElemAt: 'Item of an array: [array, index]',
  $filter: 'Keep the array items that match a condition',
  $map: 'Compute a value for every array item',
  $reduce: 'Combine the array items into one value',
  $mergeObjects: 'Merge documents, the last one wins',
  $dateTrunc: 'Round a date down: { date: "$at", unit: "day" }',
  $dateToString: 'A date as text: { date: "$at", format: "%Y-%m-%d" }',
  $dateDiff: 'Time between two dates',
  $year: 'Year of a date',
  $month: 'Month of a date',
  $dayOfMonth: 'Day of a date',
  $toString: 'As a string',
  $toInt: 'As a 32-bit integer',
  $toDouble: 'As a double',
  $toDecimal: 'As a decimal',
  $toDate: 'As a date',
  $type: 'The BSON type of the value',
  $literal: 'The value as it is, not as an expression'
};

/** Stages whose fields hold expressions. */
export const EXPRESSION_STAGES: ReadonlySet<string> = new Set([
  '$project',
  '$group',
  '$addFields',
  '$set',
  '$replaceRoot',
  '$replaceWith',
  '$setWindowFields',
  '$bucket',
  '$bucketAuto',
  '$sortByCount',
  '$redact'
]);

/** Snippets for a value, with `$0` where the cursor goes. */
export const VALUE_SNIPPETS: Readonly<Record<string, string>> = {
  ObjectId: 'ObjectId("$0")',
  ISODate: 'ISODate("$0")',
  NumberLong: 'NumberLong("$0")',
  NumberDecimal: 'NumberDecimal("$0")',
  NumberInt: 'NumberInt($0)',
  UUID: 'UUID("$0")',
  Timestamp: 'Timestamp({ t: $1, i: $0 })',
  true: 'true',
  false: 'false',
  null: 'null'
};

export interface MethodDoc {
  readonly signature: string;
  readonly summary: string;
  /** What to insert, with `$0` where the cursor goes. */
  readonly snippet: string;
}

const method = (signature: string, summary: string, snippet: string): MethodDoc => ({
  signature,
  summary,
  snippet
});

const FILTER_SNIPPET = '({ $0 })';
const UPDATE_SNIPPET = '({ $1 }, { \\$set: { $0 } })';

export const COLLECTION_METHOD_DOCS: Readonly<Record<string, MethodDoc>> = {
  find: method('find(filter, projection)', 'The documents that match', FILTER_SNIPPET),
  findOne: method('findOne(filter, projection)', 'The first document that matches', FILTER_SNIPPET),
  aggregate: method('aggregate(pipeline)', 'Run a pipeline', '([\n  { $0 }\n])'),
  countDocuments: method('countDocuments(filter)', 'Count the matches', FILTER_SNIPPET),
  estimatedDocumentCount: method(
    'estimatedDocumentCount()',
    'The size of the collection from its metadata, at once',
    '()'
  ),
  distinct: method('distinct(field, filter)', 'The different values of a field', '("$0")'),
  insertOne: method('insertOne(document)', 'Insert a document', FILTER_SNIPPET),
  insertMany: method('insertMany([documents])', 'Insert several documents', '([\n  { $0 }\n])'),
  updateOne: method('updateOne(filter, update)', 'Change the first match', UPDATE_SNIPPET),
  updateMany: method('updateMany(filter, update)', 'Change every match', UPDATE_SNIPPET),
  replaceOne: method('replaceOne(filter, document)', 'Replace the first match', '({ $1 }, { $0 })'),
  deleteOne: method('deleteOne(filter)', 'Delete the first match', FILTER_SNIPPET),
  deleteMany: method('deleteMany(filter)', 'Delete every match', FILTER_SNIPPET),
  findOneAndUpdate: method(
    'findOneAndUpdate(filter, update, options)',
    'Change a document and return it',
    UPDATE_SNIPPET
  ),
  findOneAndReplace: method(
    'findOneAndReplace(filter, document, options)',
    'Replace a document and return it',
    '({ $1 }, { $0 })'
  ),
  findOneAndDelete: method(
    'findOneAndDelete(filter, options)',
    'Delete a document and return it',
    FILTER_SNIPPET
  ),
  bulkWrite: method('bulkWrite([operations])', 'Several writes in one call', '([\n  { $0 }\n])'),
  createIndex: method('createIndex(keys, options)', 'Create an index', '({ $0: 1 })'),
  createIndexes: method(
    'createIndexes([keys], options)',
    'Create several indexes',
    '([{ $0: 1 }])'
  ),
  getIndexes: method('getIndexes()', 'The indexes of the collection', '()'),
  dropIndex: method('dropIndex(name)', 'Drop an index', '("$0")'),
  dropIndexes: method('dropIndexes()', 'Drop every index but the one on _id', '($0)'),
  hideIndex: method('hideIndex(name)', 'Hide an index from the query planner', '("$0")'),
  unhideIndex: method('unhideIndex(name)', 'Show an index to the query planner', '("$0")'),
  renameCollection: method('renameCollection(name)', 'Rename the collection', '("$0")'),
  drop: method('drop()', 'Drop the collection', '()'),
  explain: method('explain(verbosity).find(…)', 'The plan of the call that follows', '().$0')
};

export const DATABASE_METHOD_DOCS: Readonly<Record<string, MethodDoc>> = {
  getCollection: method('getCollection(name)', 'A collection by any name', '("$0")'),
  aggregate: method('aggregate(pipeline)', 'A pipeline without a collection', '([\n  { $0 }\n])'),
  runCommand: method('runCommand(command)', 'Send a command to this database', FILTER_SNIPPET),
  adminCommand: method('adminCommand(command)', 'Send a command to admin', FILTER_SNIPPET),
  getCollectionNames: method('getCollectionNames()', 'The names of the collections', '()'),
  getCollectionInfos: method(
    'getCollectionInfos(filter)',
    'The collections and their options',
    '()'
  ),
  createCollection: method('createCollection(name, options)', 'Create a collection', '("$0")'),
  createView: method(
    'createView(name, source, pipeline)',
    'Create a view',
    '("$1", "$2", [\n  { $0 }\n])'
  ),
  dropDatabase: method('dropDatabase()', 'Drop this database', '()'),
  killOp: method('killOp(opid)', 'Stop an operation on the server', '($0)')
};

export const CURSOR_METHOD_DOCS: Readonly<Record<string, MethodDoc>> = {
  sort: method('sort(keys)', 'Order: 1 up, -1 down', '({ $0: -1 })'),
  limit: method('limit(count)', 'At most this many documents', '(${0:20})'),
  skip: method('skip(count)', 'Leave out the first documents', '($0)'),
  hint: method('hint(index)', 'Use this index', '("$0")'),
  collation: method('collation(options)', 'Compare text by a language', '({ locale: "${0:en}" })'),
  min: method('min(keys)', 'Start of an index range', FILTER_SNIPPET),
  max: method('max(keys)', 'End of an index range', FILTER_SNIPPET),
  maxTimeMS: method('maxTimeMS(ms)', 'Stop on the server after this time', '($0)'),
  allowDiskUse: method('allowDiskUse()', 'Let a large sort use the disk', '()'),
  batchSize: method('batchSize(count)', 'Documents per network round trip', '($0)'),
  explain: method(
    'explain(verbosity)',
    'The plan instead of the documents',
    '("${0:executionStats}")'
  )
};
