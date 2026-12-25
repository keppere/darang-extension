// ──────────────────────────────────────────────
// importDocument.ts: one record of a file as a document, or the reason why it cannot be one.
// ──────────────────────────────────────────────

import { bsonByteLength } from '../bsonSize';
import { EjsonError } from '../mongoEjson';
import type { MongoObject, MongoValue } from '../mongoValue';
import { csvDocument } from './csvColumns';
import { readCsvRecord, withoutFormulaGuard } from './csvText';
import { readFileDocument } from './fileEjson';
import type { MongoFileLayout } from './ops';
import type { FileRecord } from './recordSplitter';

export type ReadDocument =
  | { readonly ok: true; readonly line: number; readonly document: MongoObject }
  | { readonly ok: false; readonly line: number; readonly reason: string };

const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
/** The most the server stores. Some 20 levels more and it refuses the whole batch, not just the document. */
export const MAX_NESTING = 180;

/** Half of a surrogate pair: UTF-8, and so BSON, cannot hold it. */
const LONE_SURROGATE_RE = /\p{Surrogate}/u;
const isWellFormed = (text: string) => !LONE_SURROGATE_RE.test(text);

function hasWellFormedText(value: MongoValue): boolean {
  switch (value.kind) {
    case 'string':
    case 'symbol':
      return isWellFormed(value.value);
    case 'code':
      return isWellFormed(value.code);
    case 'regex':
      return isWellFormed(value.pattern);
    default:
      return true;
  }
}

/** What the driver or the server would refuse together with the rest of the batch, or change without a word. */
function valueProblem(value: MongoValue, depth: number): string | undefined {
  if (!hasWellFormedText(value))
    return 'It has text with half a character in it (an unpaired \\ud…).';
  if (value.kind === 'undefined' || value.kind === 'dbPointer') {
    return `It has a value of the old BSON type ${value.kind}, which can no longer be written.`;
  }
  const scope = value.kind === 'code' ? value.scope : undefined;
  if (value.kind !== 'object' && value.kind !== 'array' && !scope) return undefined;
  if (depth > MAX_NESTING) return `It is nested deeper than ${MAX_NESTING} levels, the limit.`;
  if (value.kind === 'array') return firstProblem(value.items, depth);
  const { entries } = scope ?? (value as MongoObject);
  const names = new Set<string>();
  for (const [key] of entries) {
    if (key.includes('\0')) return 'It has a field name with a zero byte in it.';
    if (!isWellFormed(key)) return 'It has a field name with half a character in it.';
    if (names.has(key)) return `It has the field "${key}" twice.`;
    names.add(key);
  }
  return firstProblem(
    entries.map(([, field]) => field),
    depth
  );
}

function firstProblem(values: readonly MongoValue[], depth: number): string | undefined {
  for (const value of values) {
    const problem = valueProblem(value, depth + 1);
    if (problem) return problem;
  }
  return undefined;
}

export function documentProblem(document: MongoObject): string | undefined {
  const problem = valueProblem(document, 1);
  if (problem) return problem;
  return bsonByteLength(document) > MAX_DOCUMENT_BYTES
    ? 'It is larger than 16 MB, the limit for a document.'
    : undefined;
}

/** The place of an error in words: the character on its line, and the line where the document has several. */
function placeOf(text: string, offset: number, firstLine: number): string {
  const before = text.slice(0, offset);
  const lineStart = before.lastIndexOf('\n') + 1;
  const character = `character ${offset - lineStart + 1}`;
  if (!text.includes('\n')) return character;
  return `line ${firstLine + before.split('\n').length - 1}, ${character}`;
}

function parsed(
  text: string,
  line: number,
  layout: MongoFileLayout
): { document: MongoObject } | { reason: string } {
  if (layout.kind === 'csv') {
    const record = readCsvRecord(text, layout.delimiter);
    if (!record.ok) return { reason: record.problem };
    const cells = layout.isUnguarding ? record.cells.map(withoutFormulaGuard) : record.cells;
    const made = csvDocument(cells, layout.columns, layout.emptyCells);
    return made.ok ? { document: made.document } : { reason: made.problem };
  }
  try {
    return { document: readFileDocument(text) };
  } catch (err) {
    if (!(err instanceof EjsonError)) throw err;
    return { reason: `${err.problem} (${placeOf(text, err.offset, line)}).` };
  }
}

export function readImportDocument(record: FileRecord, layout: MongoFileLayout): ReadDocument {
  const { line } = record;
  if ('problem' in record) return { ok: false, line, reason: record.problem };
  const result = parsed(record.text, line, layout);
  if ('reason' in result) return { ok: false, line, reason: result.reason };
  const problem = documentProblem(result.document);
  return problem ? { ok: false, line, reason: problem } : { ok: true, line, ...result };
}
