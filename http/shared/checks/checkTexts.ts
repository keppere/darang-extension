import type {
  BodyOperator,
  DatabaseOperator,
  HeaderOperator,
  KnownCapture,
  KnownCheck,
  StatusOperator
} from '../collection.types';
import { isCredentialHeader } from '../headers';
import { isCredentialName } from '../transfer/credentialNames';
import { hasLiteralText } from '../variables';

/** Read after what is checked: "Status is 200". */
export const STATUS_OPERATOR_TEXTS: Record<StatusOperator, string> = {
  equals: 'is',
  'one-of': 'is one of',
  'in-range': 'is in the range'
};
export const HEADER_OPERATOR_TEXTS: Record<HeaderOperator, string> = {
  exists: 'exists',
  equals: 'is',
  contains: 'contains',
  matches: 'matches'
};
export const BODY_OPERATOR_TEXTS: Record<BodyOperator, string> = {
  exists: 'exists',
  equals: 'is',
  'not-equals': 'is not',
  contains: 'contains',
  greater: 'is greater than',
  less: 'is less than',
  type: 'is of type',
  length: 'has the length'
};

export const DATABASE_OPERATOR_TEXTS: Record<DatabaseOperator, string> = {
  equals: 'is',
  'not-equals': 'is not',
  greater: 'is greater than',
  less: 'is less than',
  contains: 'contains'
};

/** What a check looks at. */
export function checkSubject(check: KnownCheck): string {
  switch (check.kind) {
    case 'status':
      return 'Status';
    case 'time':
      return 'Time';
    case 'header':
      return `Header ${check.name.trim() || '(no name)'}`;
    case 'body':
      return check.path.trim() || '(no path)';
    case 'database':
      return check.measure === 'row-count' ? 'Rows in the database' : 'Value in the database';
    default:
      return check satisfies never;
  }
}

/** What it wants, with the expected value as it may be shown. */
export function checkDemand(check: KnownCheck, expected: string): string {
  switch (check.kind) {
    case 'status':
      return `${STATUS_OPERATOR_TEXTS[check.operator]} ${expected}`;
    case 'time':
      return `is below ${expected} ms`;
    case 'header':
    case 'body': {
      const texts: Record<string, string> =
        check.kind === 'header' ? HEADER_OPERATOR_TEXTS : BODY_OPERATOR_TEXTS;
      const operator = texts[check.operator];
      return check.operator === 'exists' ? operator : `${operator} ${expected}`;
    }
    case 'database': {
      const demand = `${DATABASE_OPERATOR_TEXTS[check.operator]} ${expected}`;
      return check.waitMs ? `${demand} within ${check.waitMs / 1000} s` : demand;
    }
    default:
      return check satisfies never;
  }
}

/** What a captured value is, and where it goes. */
export function captureText(capture: KnownCapture): string {
  const source =
    capture.kind === 'header'
      ? `the header ${capture.name.trim() || '(no name)'}`
      : `${capture.path.trim() || '(no path)'} of the JSON body`;
  return `Save ${source} as {{${capture.variable.trim() || '(no name)'}}}`;
}

/** Whether what a check expects is a credential itself, which would be saved and synced as plain text. */
export function expectsTypedCredential(check: KnownCheck): boolean {
  if (check.kind !== 'header' && check.kind !== 'body') return false;
  if (!['equals', 'not-equals', 'contains', 'matches'].includes(check.operator)) return false;
  if (!hasLiteralText(check.expected)) return false;
  if (check.kind === 'header') {
    return isCredentialHeader(check.name) || isCredentialName(check.name, check.expected);
  }
  const lastName = /([\w-]+)["'\]\s]*$/.exec(check.path)?.[1] ?? '';
  return isCredentialName(lastName, check.expected);
}
