import type { HttpCollection, HttpExample, HttpRequestTemplate } from '../collection.types';
import { requestsInOrder, type PlannedRequest } from '../run/runPlan';
import { safeDecodeForm } from '../transfer/textHelpers';
import { cutPairs, cutUrl } from '../urlParams';
import { parseTemplate } from '../variables';
import type { MockExample, MockParameter, MockRoute } from './mock.types';
import { isServedStatus } from './mockLimits';

/** A request of the collection, and how it is answered. */
export interface MockPlanEntry extends PlannedRequest {
  /** Absent when it is not answered. */
  route?: MockRoute;
  /** It has examples, and none has a status that can be served. */
  hasOnlyOtherStatuses?: true;
}

/** The path of a URL template, without its origin or the variable that stands for one. */
export function pathTemplateOf(url: string): string {
  const parts = parseTemplate(cutUrl(url.trim()).beforeQuery);
  const isFromVariable = parts[0]?.kind === 'variable';
  // A name can hold a slash, which cuts nothing.
  const written = parts
    .slice(isFromVariable ? 1 : 0)
    .map(part => (part.kind === 'text' ? part.text : `{{${part.name.replaceAll('/', '_')}}}`))
    .join('');
  const scheme = isFromVariable ? /^:\/\//.exec(written) : /^[^/{]*:\/\//.exec(written);
  let path: string;
  if (scheme) path = afterHost(written.slice(scheme[0].length));
  // `{{host}}:8080/users`, `{{tenant}}.example.com/users` or, without any scheme, `example.com/users`.
  else if (isFromVariable ? /^[:.]/.test(written) : !written.startsWith('/')) {
    path = afterHost(written);
  } else path = written;
  return path.startsWith('/') ? path : `/${path}`;
}

function afterHost(text: string): string {
  const slash = text.indexOf('/');
  return slash === -1 ? '' : text.slice(slash);
}

/** The parameters of a request, those in its URL too, as a server reads them. */
function queryOf({ url, params }: HttpRequestTemplate): MockParameter[] {
  const own = cutPairs(cutUrl(url).query ?? '')
    .filter(piece => piece !== '')
    .map((piece): MockParameter => {
      const equals = piece.indexOf('=');
      const [name, value] =
        equals === -1 ? [piece, ''] : [piece.slice(0, equals), piece.slice(equals + 1)];
      return { name: safeDecodeForm(name), value: safeDecodeForm(value) };
    });
  const rows = params
    .filter(({ name, enabled }) => enabled !== false && name !== '')
    .map(({ name, value }) => ({ name, value }));
  return [...own, ...rows];
}

const exampleOf = ({ id, name, status, statusText, headers, body }: HttpExample): MockExample => ({
  id,
  name,
  status,
  statusText,
  headers: headers
    .filter(({ enabled }) => enabled !== false)
    .map(({ name: header, value }) => ({ name: header, value })),
  body
});

/** Every request of a collection, in its order, with its route. `exampleIds` has what was chosen, by request. */
export function planMock(
  collection: HttpCollection,
  exampleIds: Readonly<Record<string, string>>
): MockPlanEntry[] {
  return requestsInOrder(collection).map((planned): MockPlanEntry => {
    const { id, request, examples = [] } = planned.item;
    const served = examples.filter(({ status }) => isServedStatus(status));
    if (served.length === 0) {
      return examples.length > 0 ? { ...planned, hasOnlyOtherStatuses: true } : planned;
    }
    return {
      ...planned,
      route: {
        requestId: id,
        method: request.method.trim().toUpperCase(),
        path: pathTemplateOf(request.url),
        query: queryOf(request),
        examples: served.map(exampleOf),
        // An id from elsewhere can be the name of something every object has.
        exampleId: Object.hasOwn(exampleIds, id) ? exampleIds[id] : undefined
      }
    };
  });
}

export const routesOf = (plan: readonly MockPlanEntry[]): MockRoute[] =>
  plan.flatMap(({ route }) => route ?? []);
