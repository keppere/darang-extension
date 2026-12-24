// ──────────────────────────────────────────────
// validationText.ts: levels, actions and the result of a check in words.
// ──────────────────────────────────────────────

import { shortCount } from '@ext/dialect-mongodb/shared/schemaRows';
import {
  VALIDATOR_TEST_BUDGET,
  type MongoValidationAction,
  type MongoValidationLevel,
  type MongoValidationRules,
  type MongoValidatorTest
} from '@ext/dialect-mongodb/shared/validationOps';

export const LEVEL_LABELS: Readonly<Record<MongoValidationLevel, string>> = {
  strict: 'Strict',
  moderate: 'Moderate',
  off: 'Off'
};

export const ACTION_LABELS: Readonly<Record<MongoValidationAction, string>> = {
  error: 'Refuse',
  warn: 'Accept and log',
  errorAndLog: 'Refuse and log'
};

const CHECKED: Readonly<Record<MongoValidationLevel, string>> = {
  strict: 'Every new and changed document is checked.',
  moderate:
    'New documents are checked, and changes to documents that meet the rules. Documents that already break them are skipped.',
  off: 'Nothing is checked. The rules are only kept.'
};

const DONE: Readonly<Record<MongoValidationAction, string>> = {
  error: 'A write that breaks the rules is refused.',
  warn: "A write that breaks the rules is accepted and noted in the server's log.",
  errorAndLog: "A write that breaks the rules is refused and noted in the server's log."
};

/** What the server does with these settings. */
export function settingsText(level: MongoValidationLevel, action: MongoValidationAction): string {
  return level === 'off' ? CHECKED.off : `${CHECKED[level]} ${DONE[action]}`;
}

/** What becomes of the documents that already break the rules once these are saved. */
export function failingText({ level, action }: MongoValidationRules): string {
  const stay = 'Saving does not change them.';
  switch (level) {
    case 'off':
      return `${stay} Nothing is checked while the level is Off.`;
    case 'moderate':
      return `${stay} The server skips them: they can still be changed, and are checked once they meet the rules.`;
    case 'strict':
      return action === 'warn'
        ? `${stay} A change that leaves one breaking the rules is accepted and noted in the server's log.`
        : `${stay} A change that leaves one breaking the rules is refused, whatever field it is about.`;
    default:
      return level satisfies never;
  }
}

const exact = (count: number) => count.toLocaleString('en-US');
const documents = (count: number) => `${exact(count)} document${count === 1 ? '' : 's'}`;

/** `12 of 1,200 documents break the rules.` */
export function checkText({ checked, failing, endedBy, total }: MongoValidatorTest): string {
  if (checked === 0) {
    return endedBy
      ? 'No document could be checked in the time there was.'
      : 'There are no documents to check.';
  }
  const breaks = failing === 1 ? 'breaks' : 'break';
  if (endedBy) {
    const some = failing === 0 ? 'None' : exact(failing);
    const all = total > checked ? ` of about ${shortCount(total)}` : '';
    return `${some} of the first ${documents(checked)}${all} ${breaks} the rules.`;
  }
  if (failing > 0) return `${exact(failing)} of ${documents(checked)} ${breaks} the rules.`;
  return checked === 1
    ? 'The only document meets the rules.'
    : `All ${documents(checked)} meet the rules.`;
}

/** Why the count is only partial; absent when it is not. */
export function partialText({ endedBy }: MongoValidatorTest): string | undefined {
  switch (endedBy) {
    case undefined:
      return undefined;
    case 'time':
      return `The check ended after ${VALIDATOR_TEST_BUDGET.maxTimeMs / 1000} seconds, so more documents can break them.`;
    case 'count':
      return `The check ends at ${documents(VALIDATOR_TEST_BUDGET.documents)}, so more can break them.`;
    default:
      return endedBy satisfies never;
  }
}
