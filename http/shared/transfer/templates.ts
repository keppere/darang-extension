import { isRecord } from '@shared/utils/guards';
import type {
  HttpAuth,
  HttpBody,
  HttpCollection,
  HttpField,
  HttpItem,
  HttpRequestTemplate
} from '@ext/http/shared/collection.types';
import { parseTemplate } from '@ext/http/shared/variables';

type Change = (template: string) => string;

const mapFields = (fields: readonly HttpField[], change: Change): HttpField[] =>
  fields.map(field => ({ ...field, name: change(field.name), value: change(field.value) }));

/** Every string of a value whose shape is not known. Import limits how deep one goes. */
function mapStrings(value: unknown, change: Change): unknown {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map(entry => mapStrings(entry, change));
  if (isRecord(value)) return mapRecord(value, change);
  return value;
}

const mapRecord = (record: Record<string, unknown>, change: Change): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, mapStrings(value, change)])
  );

function mapAuth(auth: HttpAuth, change: Change): HttpAuth {
  switch (auth.kind) {
    case 'none':
    case 'inherit':
      return auth;
    case 'basic':
    case 'digest':
      return { ...auth, username: change(auth.username), password: change(auth.password) };
    case 'ntlm':
      return {
        ...auth,
        username: change(auth.username),
        password: change(auth.password),
        domain: change(auth.domain)
      };
    case 'bearer':
      return { ...auth, token: change(auth.token) };
    case 'api-key':
      return { ...auth, name: change(auth.name), value: change(auth.value) };
    case 'oauth2':
      return {
        ...auth,
        authorizationUrl: change(auth.authorizationUrl),
        tokenUrl: change(auth.tokenUrl),
        clientId: change(auth.clientId),
        clientSecret: change(auth.clientSecret),
        scope: change(auth.scope),
        ...(auth.redirectUrl === undefined ? {} : { redirectUrl: change(auth.redirectUrl) })
      };
    case 'jwt':
      return {
        ...auth,
        key: change(auth.key),
        claims: change(auth.claims),
        ...(auth.header === undefined ? {} : { header: change(auth.header) })
      };
    case 'aws':
      return {
        ...auth,
        accessKeyId: change(auth.accessKeyId),
        secretAccessKey: change(auth.secretAccessKey),
        sessionToken: change(auth.sessionToken),
        region: change(auth.region),
        service: change(auth.service)
      };
    case 'oauth1':
      return {
        ...auth,
        consumerKey: change(auth.consumerKey),
        consumerSecret: change(auth.consumerSecret),
        token: change(auth.token),
        tokenSecret: change(auth.tokenSecret),
        ...(auth.realm === undefined ? {} : { realm: change(auth.realm) })
      };
    case 'unsupported':
      return { ...auth, original: mapRecord(auth.original, change) };
    default:
      return auth satisfies never;
  }
}

function mapBody(body: HttpBody, change: Change): HttpBody {
  switch (body.kind) {
    case 'json':
    case 'text':
      return { ...body, text: change(body.text) };
    case 'form':
      return { ...body, fields: mapFields(body.fields, change) };
    case 'multipart':
      return {
        ...body,
        parts: body.parts.map(part => {
          if (part.kind === 'unsupported') {
            return { ...part, original: mapRecord(part.original, change) };
          }
          const name = change(part.name);
          return part.kind === 'text'
            ? { ...part, name, value: change(part.value) }
            : { ...part, name };
        })
      };
    case 'file':
      return body;
    case 'unsupported':
      return { ...body, original: mapRecord(body.original, change) };
    default:
      return body satisfies never;
  }
}

/** Changes every place of a request that may hold `{{name}}`. */
export const mapRequestTemplates = (
  request: HttpRequestTemplate,
  change: Change
): HttpRequestTemplate => ({
  ...request,
  url: change(request.url),
  params: mapFields(request.params, change),
  headers: mapFields(request.headers, change),
  ...(request.body ? { body: mapBody(request.body, change) } : {}),
  ...(request.socket?.messages
    ? {
        socket: {
          ...request.socket,
          messages: request.socket.messages.map(message => ({
            ...message,
            text: change(message.text)
          }))
        }
      }
    : {}),
  ...(request.auth ? { auth: mapAuth(request.auth, change) } : {})
});

export const mapVariableTemplates = <T extends HttpField>(
  variables: readonly T[],
  change: Change
): T[] => variables.map(variable => ({ ...variable, value: change(variable.value) }));

/** Changes every place of a collection that may hold `{{name}}`. Names, notes and scripts are text, and stay. */
export function mapCollectionTemplates(collection: HttpCollection, change: Change): HttpCollection {
  const items = collection.items.map((item): HttpItem => {
    if (item.kind === 'request') {
      return {
        ...item,
        request: mapRequestTemplates(item.request, change),
        ...(item.environment?.values
          ? {
              environment: {
                ...item.environment,
                values: mapVariableTemplates(item.environment.values, change)
              }
            }
          : {}),
        checks: item.checks?.map(check =>
          check.kind === 'unsupported' ? check : { ...check, expected: change(check.expected) }
        )
      };
    }
    if (item.kind === 'folder' && item.auth) return { ...item, auth: mapAuth(item.auth, change) };
    return item;
  });
  return {
    ...collection,
    variables: mapVariableTemplates(collection.variables, change),
    ...(collection.auth ? { auth: mapAuth(collection.auth, change) } : {}),
    items
  };
}

function referencesIn(visit: (note: Change) => void): Set<string> {
  const names = new Set<string>();
  visit(template => {
    if (template.includes('{{')) {
      for (const part of parseTemplate(template)) {
        if (part.kind === 'variable') names.add(part.name);
      }
    }
    return template;
  });
  return names;
}

/** The names a request refers to. */
export const requestReferences = (request: HttpRequestTemplate): Set<string> =>
  referencesIn(note => mapRequestTemplates(request, note));

/** The names a collection refers to, in its requests, sign-ins and variables. */
export const collectionReferences = (collection: HttpCollection): Set<string> =>
  referencesIn(note => mapCollectionTemplates(collection, note));
