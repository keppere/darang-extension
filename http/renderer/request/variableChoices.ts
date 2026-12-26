import type { ListSection } from '@host/renderer/ui';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { captureProblem } from '@ext/http/shared/checks/prepareChecks';
import type { Stretch } from '@ext/http/shared/headers';
import {
  BUILT_IN_NAMES,
  createVariableScope,
  parseTemplate,
  type VariableScope
} from '@ext/http/shared/variables';
import { variableDetail, type VariableDetail, type VariablePlaces } from './variableDetails';
import { sourcesInWindow } from './variableMarks';

/** Where a box can be, and what may not stand in it. */
export interface ChoiceLimits {
  /** Where a secret or a captured value is refused: in a host, or in the name of a header. */
  refusesSecrets?: boolean;
  /** The variable whose value it is, which cannot be made of itself. */
  ownName?: string;
}

const HEADINGS = {
  secret: 'Secrets',
  reply: 'Captured from replies',
  environment: 'Environment',
  collection: 'Collection',
  request: 'This request',
  'built-in': 'Built in'
} as const;
type Group = keyof typeof HEADINGS;
const GROUPS = ['secret', 'reply', 'environment', 'collection', 'request', 'built-in'] as const;

/** The names that requests of a collection capture a value for. */
export function namesToCapture(
  { items, variables }: Pick<HttpCollection, 'items' | 'variables'>,
  { environment, values }: Pick<VariablePlaces, 'environment' | 'values'>
): string[] {
  return items
    .flatMap(item => (item.kind === 'request' ? (item.captures ?? []) : []))
    .flatMap(capture => {
      if (capture.kind === 'unsupported' || capture.enabled === false) return [];
      const place = { environment, collectionVariables: variables, values };
      return captureProblem(capture.variable, place) ? [] : [capture.variable.trim()];
    });
}

function groupOf({ origin, isSecret }: VariableDetail): Group | undefined {
  if (isSecret) return 'secret';
  return origin === 'nowhere' ? undefined : origin;
}

/** Whether a secret or a captured value is in what a name stands for, through other variables too. */
function holdsSecret(name: string, scope: VariableScope, seen = new Set<string>()): boolean {
  if (seen.has(name)) return false;
  seen.add(name);
  const variable = scope(name);
  if (variable?.kind === 'secret' || variable?.kind === 'captured') return true;
  return (
    variable?.kind === 'template' &&
    parseTemplate(variable.value).some(
      part => part.kind === 'variable' && holdsSecret(part.name, scope, seen)
    )
  );
}

/** Whether `{{name}}` is read as that name. */
const canBeWritten = (name: string): boolean => {
  const [part, ...others] = parseTemplate(`{{${name}}}`);
  return others.length === 0 && part?.kind === 'variable' && part.name === name;
};

/**
 * Every name a box can hold, by where it gets its value. A name that several places have is listed once, as what it stands for:
 * `variableDetail` decides, and says what is shown of it.
 */
export function variableChoices(
  places: VariablePlaces,
  toCapture: readonly string[],
  { refusesSecrets = false, ownName }: ChoiceLimits = {}
): ListSection[] {
  const { environment, collectionVariables, captured, values = [] } = places;
  const scope = createVariableScope(
    sourcesInWindow(environment, collectionVariables, captured, values)
  );
  const named = [
    ...(environment?.secrets ?? []),
    ...captured,
    { name: 'baseUrl' },
    ...(environment?.variables ?? []),
    ...collectionVariables,
    ...values
  ].map(({ name }) => name.trim());
  const names = new Set([...named, ...toCapture, ...BUILT_IN_NAMES]);
  const found = new Map(GROUPS.map(group => [group, [] as { name: string; detail: string }[]]));
  for (const name of names) {
    if (name === ownName?.trim() || !canBeWritten(name)) continue;
    const detail = variableDetail(name, places);
    const group = groupOf(detail);
    if (group) {
      if (refusesSecrets && holdsSecret(name, scope)) continue;
      found.get(group)?.push({ name, detail: detail.text });
    } else if (toCapture.includes(name) && !refusesSecrets) {
      found.get('reply')?.push({ name, detail: 'Not captured yet' });
    }
  }
  return GROUPS.map(group => ({
    heading: HEADINGS[group],
    options: (found.get(group) ?? []).map(({ name, detail }) => ({
      value: name,
      label: name,
      detail
    }))
  })).filter(({ options }) => options.length > 0);
}

/** Why a box is offered only the names that are always there. `undefined` when it is offered others. */
export function emptyReason(
  places: VariablePlaces,
  toCapture: readonly string[],
  limits: ChoiceLimits
): 'none' | 'refused' | 'only-itself' | undefined {
  const isEmpty = (under: ChoiceLimits) =>
    variableChoices(places, toCapture, under).every(
      ({ heading }) => heading === HEADINGS['built-in']
    );
  if (!isEmpty(limits)) return undefined;
  if (!isEmpty({ ...limits, refusesSecrets: false })) return 'refused';
  return isEmpty({}) ? 'none' : 'only-itself';
}

export interface Edited {
  text: string;
  /** Where the cursor goes: behind the name. */
  cursor: number;
}

/** Puts `{{name}}` over a stretch of a text. Braces that were opened there by hand are used, not doubled. */
export function withReference(text: string, name: string, { start, end }: Stretch): Edited {
  const opened = /\{\{[^{}]*$/.exec(text.slice(0, start));
  const before = opened ? text.slice(0, opened.index) : text.slice(0, start);
  const after = opened ? text.slice(end).replace(/^[^{}]*\}\}/, '') : text.slice(end);
  const written = `${before}{{${name}}}`;
  return { text: written + after, cursor: written.length };
}
