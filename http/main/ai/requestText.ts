import { oneLine, redactSecrets } from '@host/main/aiTools';
import type { HttpCollection, HttpRequestItem } from '@ext/http/shared/collection.types';
import { ancestorIds } from '@ext/http/shared/collectionEdits';
import { originOf } from '@ext/http/shared/origins';
import { redirectStopText } from '@ext/http/shared/redirectStopText';
import { historyTemplate } from '@ext/http/shared/historyTemplate';
import type { HttpReply } from '@ext/http/shared/send.types';
import type { ShownRequest } from '../requestRunner';

/** Where a request is: `Orders / Refunds`. */
function folderPath(collection: HttpCollection, itemId: string): string {
  const names = new Map(collection.items.map(({ id, name }) => [id, name]));
  return ancestorIds(collection, itemId)
    .map(id => names.get(id) ?? '')
    .reverse()
    .join(' / ');
}

/** One line of a list. Its URL is cleaned like the whole request. */
export function requestLine(collection: HttpCollection, item: HttpRequestItem): string {
  const { method, url } = historyTemplate({ ...item.request, body: undefined }).template;
  const place = [folderPath(collection, item.id), item.name].filter(Boolean).join(' / ');
  return redactSecrets(
    `${item.id} | ${oneLine(method, 20)} ${oneLine(url, 300)} | ${oneLine(place)}`
  );
}

/** A saved request for the model: variables by name, and without the credentials that were typed into it. */
export function requestText({ id, name, request, docs }: HttpRequestItem): string {
  const { template, isBodyLeftOut } = historyTemplate(request);
  const rows = (fields: typeof template.params) =>
    fields
      .filter(({ enabled }) => enabled !== false)
      .map(({ name: field, value }) => ({ name: field, value }));
  const { method, url, params, headers, body, auth } = template;
  const shown = {
    id,
    name,
    method,
    url,
    params: rows(params),
    headers: rows(headers),
    body: isBodyLeftOut ? 'left out: it is long, or holds a credential' : body,
    signIn: auth?.kind ?? 'inherit',
    notes: docs?.markdown
  };
  return redactSecrets(JSON.stringify(shown, null, 2));
}

/** All that leaves, for the card on which the user approves it. */
export function operationText({ method, url, headers, body, secrets }: ShownRequest): string {
  return [
    `${method} ${url}`,
    ...headers.map(({ name, value }) => `${name}: ${value}`),
    ...(secrets.length > 0 ? [`(uses the secrets: ${secrets.join(', ')})`] : []),
    ...(body === undefined ? [] : ['', body])
  ].join('\n');
}

/** What says how a request went, and nothing a server could fill with data. */
export function replyFacts(reply: HttpReply): string[] {
  const { status, body, timings, stoppedRedirect } = reply;
  return [
    `status: ${status}`,
    `time: ${Math.round(timings.total)} ms`,
    `body: ${body.size} bytes${body.isText ? '' : ', not text'}`,
    ...(stoppedRedirect ? [`${redirectStopText(stoppedRedirect)}${redirectTarget(reply)}`] : [])
  ];
}

/** The server alone: a path can hold data. The headers have the whole address. */
function redirectTarget({ headers, hops }: HttpReply): string {
  const location = headers.find(({ name }) => name.toLowerCase() === 'location')?.value ?? '';
  const base = hops.at(-1)?.url;
  const origin = URL.canParse(location, base) ? originOf(new URL(location, base).href) : undefined;
  return origin === undefined ? '' : ` It leads to ${origin}.`;
}

const isCookie = ({ name }: { name: string }): boolean => /^set-cookie2?$/i.test(name);

export const replyHeaders = ({ headers }: HttpReply): string =>
  headers
    .filter(header => !isCookie(header))
    .map(({ name, value }) => `${name}: ${value}`)
    .join('\n');
