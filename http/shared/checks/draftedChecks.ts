import { isRecord } from '@shared/utils/guards';
import type { DraftedCapture, DraftedCheck } from '../ai';
import type { KnownCapture, KnownCheck } from '../collection.types';
import { readCaptures, readChecks } from '../replyEntries';

/** The fields each kind has. Any other is a mistake the assistant hears of, rather than one that is dropped. */
const CHECK_FIELDS: Record<KnownCheck['kind'], { needs: string[]; may?: string[] }> = {
  status: { needs: ['operator', 'expected'] },
  time: { needs: ['expected'] },
  header: { needs: ['name', 'operator'], may: ['expected'] },
  body: { needs: ['path', 'operator'], may: ['expected'] },
  database: {
    needs: ['connectionId', 'query', 'measure', 'operator', 'expected'],
    may: ['database', 'waitMs']
  }
};
const CAPTURE_FIELDS: Record<KnownCapture['kind'], { needs: string[]; may?: string[] }> = {
  header: { needs: ['variable', 'name'] },
  body: { needs: ['variable', 'path'] }
};

const isFilled = (value: unknown): boolean =>
  typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null;

function fieldProblems(
  entry: Record<string, unknown>,
  at: string,
  { needs, may = [] }: { needs: string[]; may?: string[] }
): string[] {
  const known = new Set(['kind', ...needs, ...may]);
  return [
    ...needs
      .filter(name => !isFilled(entry[name]))
      .map(name => `${at}.${name}: required for the kind "${String(entry.kind)}"`),
    ...Object.keys(entry)
      .filter(name => !known.has(name) && isFilled(entry[name]))
      .map(name => `${at}.${name}: not a field of the kind "${String(entry.kind)}"`)
  ];
}

const recordsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const isKindOf = <K extends string>(fields: Record<K, unknown>, kind: unknown): kind is K =>
  typeof kind === 'string' && Object.hasOwn(fields, kind);

const checkOf = (id: string, { query, ...entry }: Record<string, unknown>) => ({
  ...entry,
  id,
  ...(query === undefined ? {} : { query: { text: query } })
});

/** What is wrong with proposed checks and captures beyond the types of their fields. */
export function draftProblems({ checks, captures }: Record<string, unknown>): string[] {
  const allChecks = recordsOf(checks);
  const allCaptures = recordsOf(captures);
  if (allChecks.length + allCaptures.length === 0) {
    return ['checks: give at least one check or capture'];
  }
  return [
    ...allChecks.flatMap((entry, index) => {
      const at = `checks[${index}]`;
      // The schema says which kinds there are.
      if (!isKindOf(CHECK_FIELDS, entry.kind)) return [];
      const problems = fieldProblems(entry, at, CHECK_FIELDS[entry.kind]);
      if (problems.length > 0) return problems;
      const [check] = readChecks([checkOf('draft', entry)]);
      if (check.kind === 'unsupported') {
        return [`${at}.operator: not one of the kind "${entry.kind}"`];
      }
      const needsValue = 'operator' in check && check.operator !== 'exists';
      return needsValue && check.expected === '' ? [`${at}.expected: required`] : [];
    }),
    ...allCaptures.flatMap((entry, index) =>
      isKindOf(CAPTURE_FIELDS, entry.kind)
        ? fieldProblems(entry, `captures[${index}]`, CAPTURE_FIELDS[entry.kind])
        : []
    )
  ];
}

/** The proposed checks and captures as a request holds them, read like those of a document. Throws what is wrong. */
export function draftedEntries(draft: {
  checks?: readonly DraftedCheck[];
  captures?: readonly DraftedCapture[];
}): { checks: KnownCheck[]; captures: KnownCapture[] } {
  const problems = draftProblems({ ...draft });
  if (problems.length > 0) throw new Error(problems.join('\n'));
  const { checks = [], captures = [] } = draft;
  return {
    checks: readChecks(checks.map(entry => checkOf(crypto.randomUUID(), { ...entry }))).filter(
      check => check.kind !== 'unsupported'
    ),
    captures: readCaptures(captures.map(entry => ({ ...entry, id: crypto.randomUUID() }))).filter(
      capture => capture.kind !== 'unsupported'
    )
  };
}
