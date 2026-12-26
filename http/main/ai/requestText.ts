import { oneLine, redactSecrets } from '@host/main/aiTools';
import type { HttpCollection, HttpRequestItem } from '@ext/http/shared/collection.types';
import { ancestorIds } from '@ext/http/shared/collectionEdits';
import { redirectStopText } from '@ext/http/shared/redirectStopText';
import { historyTemplate, historyValues } from '@ext/http/shared/historyTemplate';
import type { HttpReply } from '@ext/http/shared/send.types';
import { methodLabelOf, socketUrl } from '@ext/http/shared/socketRequest';
import type { ShownRequest } from '../requestRunner';

/** Where a request or folder is: `Orders / Refunds`. */
export function folderPath(collection: HttpCollection, itemId: string): string {
  const names = new Map(collection.items.map(({ id, name }) => [id, name]));
  return ancestorIds(collection, itemId)
    .map(id => names.get(id) ?? '')
    .reverse()
    .join(' / ');
}

/** One line of a list. Its URL is cleaned like the whole request. */
export function requestLine(collection: HttpCollection, item: HttpRequestItem): string {
  const { template } = historyTemplate({ ...item.request, body: undefined });
  const method = methodLabelOf(template);
  const url = template.socket ? socketUrl(template.url) : template.url;
  const place = [folderPath(collection, item.id), item.name].filter(Boolean).join(' / ');
  return redactSecrets(
    `${item.id} | ${oneLine(method, 20)} ${oneLine(url, 300)} | ${oneLine(place)}`
  );
}

/** A saved request for the model: variables by name, and without the credentials that were typed into it. */
export function requestText(
  { id, name, request, docs, environment }: HttpRequestItem,
  ownEnvironmentId?: string
): string {
  const { template, isBodyLeftOut } = historyTemplate(request);
  const rows = (fields: typeof template.params) =>
    fields
      .filter(({ enabled }) => enabled !== false)
      .map(({ name: field, value }) => ({ name: field, value }));
  const { method, url, params, headers, body, auth } = template;
  const { socket } = request;
  const shown = {
    id,
    name,
    ...(socket ? { kind: 'WebSocket', url: socketUrl(url) } : { method, url }),
    params: rows(params),
    headers: rows(headers),
    ...(socket
      ? { messages: (socket.messages ?? []).map(message => message.name) }
      : { body: isBodyLeftOut ? 'left out: it is long, or holds a credential' : body }),
    signIn: auth?.kind ?? 'inherit',
    // Only what differs from the environment it is sent in.
    environment: ownEnvironmentId,
    values: environment?.values?.length ? rows(historyValues(environment.values)) : undefined,
    notes: docs?.markdown
  };
  return redactSecrets(JSON.stringify(shown, null, 2));
}

/** All that leaves, for the card on which the user approves it. */
export function operationText({
  method,
  url,
  headers,
  body,
  secrets,
  goesToKnownOrigin
}: ShownRequest): string {
  return [
    `${method} ${url}`,
    ...headers.map(({ name, value }) => `${name}: ${value}`),
    ...(secrets.length > 0 ? [`(uses the secrets: ${secrets.join(', ')})`] : []),
    ...(goesToKnownOrigin ? ['(with the cookies the environment has for this server)'] : []),
    ...(body === undefined ? [] : ['', body])
  ].join('\n');
}

/** Why the model does not get what a server said, and what to do about it. */
export const NOT_SHARED =
  'the user does not share the content of this environment with the model. They can allow it in Settings > AI assistant > Permissions & privacy ("Share with the model" for this environment). Tell them so';

/** What says how a request went, and nothing a server could fill with data. */
export function replyFacts({ status, body, timings, stoppedRedirect }: HttpReply): string[] {
  return [
    `status: ${status}`,
    `time: ${Math.round(timings.total)} ms`,
    `body: ${body.size} bytes${body.isText ? '' : ', not text'}`,
    ...(stoppedRedirect ? [redirectStopText(stoppedRedirect)] : [])
  ];
}

const isCookie = ({ name }: { name: string }): boolean => /^set-cookie2?$/i.test(name);

export const replyHeaders = ({ headers }: HttpReply): string =>
  headers
    .filter(header => !isCookie(header))
    .map(({ name, value }) => `${name}: ${value}`)
    .join('\n');
