import { safeDecodeForm, safeDecodePercent } from '../transfer/textHelpers';
import type { MockExample, MockRoute } from './mock.types';
import {
  comparePaths,
  compilePath,
  compileText,
  matchesText,
  type TextPattern
} from './pathPattern';

export interface CompiledRoute {
  readonly route: MockRoute;
  readonly segments: readonly TextPattern[];
  readonly query: readonly { name: string; value: TextPattern }[];
}

export const compileRoutes = (routes: readonly MockRoute[]): CompiledRoute[] =>
  routes.map(route => ({
    route,
    segments: compilePath(route.path),
    query: route.query.map(({ name, value }) => ({ name, value: compileText(value) }))
  }));

/** The path of a request target as it came, and its query. */
export function splitTarget(target: string): { path: string; query: string } {
  const [url] = target.split('#', 1);
  const mark = url.indexOf('?');
  return mark === -1
    ? { path: url, query: '' }
    : { path: url.slice(0, mark), query: url.slice(mark + 1) };
}

function readQuery(query: string): Map<string, string[]> {
  const values = new Map<string, string[]>();
  for (const piece of query.split('&')) {
    if (piece === '') continue;
    const equals = piece.indexOf('=');
    const name = safeDecodeForm(equals === -1 ? piece : piece.slice(0, equals));
    const value = equals === -1 ? '' : safeDecodeForm(piece.slice(equals + 1));
    const known = values.get(name);
    if (known) known.push(value);
    else values.set(name, [value]);
  }
  return values;
}

/** The route for a request, or `undefined`. A HEAD request may get the one for GET. */
export function findRoute(
  routes: readonly CompiledRoute[],
  method: string,
  target: string
): MockRoute | undefined {
  const { path, query } = splitTarget(target);
  if (!path.startsWith('/')) return undefined;
  const segments = path.slice(1).split('/').map(safeDecodePercent);
  const values = readQuery(query);
  const matching = ({ query: wanted }: CompiledRoute): number =>
    wanted.filter(({ name, value }) => values.get(name)?.some(text => matchesText(value, text)))
      .length;

  const bestOf = (wantedMethod: string): MockRoute | undefined => {
    let best: { compiled: CompiledRoute; found: number } | undefined;
    for (const compiled of routes) {
      const { route, segments: patterns } = compiled;
      if (route.method !== wantedMethod || patterns.length !== segments.length) continue;
      if (!patterns.every((pattern, index) => matchesText(pattern, segments[index]))) continue;
      const found = matching(compiled);
      const isBetter =
        !best ||
        (comparePaths(patterns, best.compiled.segments) ||
          best.found - found ||
          // As many match: the one that asks for fewer others is nearer.
          compiled.query.length - best.compiled.query.length) < 0;
      if (isBetter) best = { compiled, found };
    }
    return best?.compiled.route;
  };
  return bestOf(method) ?? (method === 'HEAD' ? bestOf('GET') : undefined);
}

/** What the caller asks for with a header, as it came. */
export interface WantedExample {
  name?: string;
  status?: string;
}

/** The example to answer with, or `undefined` when the request has none like the one the caller asks for. */
export function chooseExample(
  { examples, exampleId }: MockRoute,
  { name, status }: WantedExample
): MockExample | undefined {
  const chosen = examples.find(({ id }) => id === exampleId) ?? examples[0];
  if (name === undefined && status === undefined) return chosen;
  const isWanted = (example: MockExample): boolean =>
    (status === undefined || String(example.status) === status.trim()) &&
    // A header holds only plain characters, so others come encoded.
    (name === undefined || [name.trim(), safeDecodePercent(name.trim())].includes(example.name));
  return isWanted(chosen) ? chosen : examples.find(isWanted);
}

const MAX_LOGGED_PATH = 500;

/** The path for the log, with the names of its query and none of the values, which can be credentials. */
export function loggedPath(target: string): string {
  const { path, query } = splitTarget(target);
  // Without `=`, it could be a value.
  const names = query
    .split('&')
    .map(piece => (piece.includes('=') ? `${piece.slice(0, piece.indexOf('='))}=…` : '…'));
  const shown = query === '' ? path : `${path}?${names.join('&')}`;
  return shown.length > MAX_LOGGED_PATH ? `${shown.slice(0, MAX_LOGGED_PATH)}…` : shown;
}
