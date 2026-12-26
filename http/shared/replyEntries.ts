import { isRecord } from '@shared/utils/guards';
import type {
  BodyOperator,
  DatabaseMeasure,
  DatabaseOperator,
  HeaderOperator,
  HttpCapture,
  HttpCheck,
  HttpExample,
  HttpScript,
  HttpScripts,
  StatusOperator
} from './collection.types';
import { assignIds, readFields, readOptionalText, readRecords, readText } from './fieldReader';

type JsonRecord = Record<string, unknown>;

export const STATUS_OPERATORS: readonly StatusOperator[] = ['equals', 'one-of', 'in-range'];
export const HEADER_OPERATORS: readonly HeaderOperator[] = [
  'exists',
  'equals',
  'contains',
  'matches'
];
export const BODY_OPERATORS: readonly BodyOperator[] = [
  'exists',
  'equals',
  'not-equals',
  'contains',
  'greater',
  'less',
  'type',
  'length'
];

export const DATABASE_MEASURES: readonly DatabaseMeasure[] = ['row-count', 'first-value'];
export const DATABASE_OPERATORS: readonly DatabaseOperator[] = [
  'equals',
  'not-equals',
  'greater',
  'less',
  'contains'
];
/** Longer, and a run of many requests would stand still. */
export const MAX_DATABASE_WAIT_MS = 60_000;

const readWait = (value: unknown): number | undefined =>
  typeof value === 'number' && value > 0
    ? Math.min(Math.round(value), MAX_DATABASE_WAIT_MS)
    : undefined;

const unsupported = (id: string, original: JsonRecord) =>
  ({ kind: 'unsupported', id, original }) as const;

/**
 * The checks of a request. One this version does not know stays as it is, and so does one whose operator does not
 * belong to its kind, which a merge can make: guessing another could turn it into a check that passes.
 */
export function readChecks(value: unknown): HttpCheck[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'check');
  return records.map((record, index): HttpCheck => {
    const id = ids[index];
    const common = {
      ...record,
      id,
      enabled: record.enabled === false ? false : undefined,
      expected: readText(record.expected)
    };
    switch (record.kind) {
      case 'status': {
        const operator = STATUS_OPERATORS.find(known => known === record.operator);
        return operator ? { ...common, kind: 'status', operator } : unsupported(id, record);
      }
      case 'time':
        return { ...common, kind: 'time' };
      case 'header': {
        const operator = HEADER_OPERATORS.find(known => known === record.operator);
        return operator
          ? { ...common, kind: 'header', operator, name: readText(record.name) }
          : unsupported(id, record);
      }
      case 'body': {
        const operator = BODY_OPERATORS.find(known => known === record.operator);
        return operator
          ? { ...common, kind: 'body', operator, path: readText(record.path) }
          : unsupported(id, record);
      }
      case 'database': {
        const measure = DATABASE_MEASURES.find(known => known === record.measure);
        const operator = DATABASE_OPERATORS.find(known => known === record.operator);
        if (!measure || !operator) return unsupported(id, record);
        const query = isRecord(record.query) ? record.query : {};
        return {
          ...common,
          kind: 'database',
          connectionId: readText(record.connectionId),
          database: readOptionalText(record.database),
          query: { ...query, text: readText(query.text) },
          measure,
          operator,
          waitMs: readWait(record.waitMs)
        };
      }
      default:
        return unsupported(id, record);
    }
  });
}

export function readCaptures(value: unknown): HttpCapture[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'capture');
  return records.map((record, index): HttpCapture => {
    const id = ids[index];
    const common = {
      ...record,
      id,
      enabled: record.enabled === false ? false : undefined,
      variable: readText(record.variable)
    };
    switch (record.kind) {
      case 'header':
        return { ...common, kind: 'header', name: readText(record.name) };
      case 'body':
        return { ...common, kind: 'body', path: readText(record.path) };
      default:
        return unsupported(id, record);
    }
  });
}

const readScript = (value: unknown): HttpScript | undefined =>
  isRecord(value) ? { ...value, text: readText(value.text) } : undefined;

export function readScripts(value: unknown): HttpScripts {
  const scripts = isRecord(value) ? value : {};
  return { ...scripts, before: readScript(scripts.before), after: readScript(scripts.after) };
}

const readStatus = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999 ? value : 0;

export function readExamples(value: unknown): HttpExample[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'example');
  return records.map((record, index) => ({
    ...record,
    id: ids[index],
    name: readText(record.name) || 'Untitled',
    status: readStatus(record.status),
    statusText: readText(record.statusText),
    headers: readFields(record.headers),
    body: readOptionalText(record.body),
    isCut: record.isCut === true ? true : undefined
  }));
}
