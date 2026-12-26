import { fillProblemText } from '@ext/http/shared/fillProblemText';
import type { RequestProblem } from '@ext/http/shared/send.types';

export type SectionId =
  | 'params'
  | 'headers'
  | 'body'
  /** Of a WebSocket, in place of the body. */
  | 'messages'
  | 'sign-in'
  | 'environment'
  | 'checks'
  | 'captures'
  | 'scripts'
  | 'examples'
  | 'settings'
  | 'docs';

/** Where in the editor a problem is put right: a section, or the row with the URL. */
export function sectionOf({ place, fieldId }: RequestProblem): SectionId | 'url' {
  switch (place) {
    case 'method':
      return 'url';
    case 'environment':
      return fieldId === undefined ? 'url' : 'environment';
    case 'url':
      return fieldId === undefined ? 'url' : 'params';
    case 'header':
      return 'headers';
    case 'body':
      return 'body';
    case 'sign-in':
      return 'sign-in';
    case 'settings':
      return 'settings';
    default:
      return place satisfies never;
  }
}

/** What is wrong in a section, by the field it is in. What is about all of it is under `undefined`. */
export function problemsIn(
  problems: readonly RequestProblem[],
  section: SectionId | 'url'
): ReadonlyMap<string | undefined, string> {
  const texts = new Map<string | undefined, string>();
  for (const problem of problems) {
    if (sectionOf(problem) !== section) continue;
    const text = fillProblemText(problem);
    const before = texts.get(problem.fieldId);
    if (before === undefined) texts.set(problem.fieldId, text);
    else if (!before.includes(text)) texts.set(problem.fieldId, `${before} ${text}`);
  }
  return texts;
}
