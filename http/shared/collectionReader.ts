import { isRecord } from '@shared/utils/guards';
import type {
  HttpAuth,
  HttpBody,
  HttpDocs,
  HttpItem,
  HttpPart,
  HttpRequestEnvironment,
  HttpRequestSettings,
  HttpRequestTemplate,
  HttpSocket
} from './collection.types';
import { assignIds, readFields, readOptionalText, readRecords, readText } from './fieldReader';
import { readCaptures, readChecks, readExamples, readScripts } from './replyEntries';
import { JWT_ALGORITHMS, OAUTH1_SIGNATURE_METHODS } from './signing';

const UNTITLED = 'Untitled';

function readParts(value: unknown): HttpPart[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'part');
  return records.map((record, index): HttpPart => {
    const id = ids[index];
    const common = {
      ...record,
      id,
      name: readText(record.name),
      contentType: readOptionalText(record.contentType),
      enabled: record.enabled === false ? false : undefined
    };
    switch (record.kind) {
      case 'text':
        return { ...common, kind: 'text', value: readText(record.value) };
      case 'file':
        return { ...common, kind: 'file', path: readText(record.path) };
      default:
        return { kind: 'unsupported', id, original: record };
    }
  });
}

/** A merge can pair one device's `kind` with the other's fields, so each kind fills in what it lacks. */
function readBody(value: unknown): HttpBody | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.kind) {
    case 'json':
      return { ...value, kind: 'json', text: readText(value.text) };
    case 'text':
      return {
        ...value,
        kind: 'text',
        text: readText(value.text),
        contentType: readOptionalText(value.contentType)
      };
    case 'form':
      return { ...value, kind: 'form', fields: readFields(value.fields) };
    case 'multipart':
      return { ...value, kind: 'multipart', parts: readParts(value.parts) };
    case 'file':
      return {
        ...value,
        kind: 'file',
        path: readText(value.path),
        contentType: readOptionalText(value.contentType)
      };
    default:
      return { kind: 'unsupported', original: value };
  }
}

export function readAuth(value: unknown): HttpAuth | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.kind) {
    case 'none':
    case 'inherit':
      return { ...value, kind: value.kind };
    case 'basic':
      return {
        ...value,
        kind: 'basic',
        username: readText(value.username),
        password: readText(value.password)
      };
    case 'bearer':
      return { ...value, kind: 'bearer', token: readText(value.token) };
    case 'api-key':
      if (value.placement !== 'header' && value.placement !== 'query') break;
      return {
        ...value,
        kind: 'api-key',
        placement: value.placement,
        name: readText(value.name),
        value: readText(value.value)
      };
    case 'oauth2':
      if (value.grant !== 'authorization-code' && value.grant !== 'client-credentials') break;
      return {
        ...value,
        kind: 'oauth2',
        grant: value.grant,
        authorizationUrl: readText(value.authorizationUrl),
        tokenUrl: readText(value.tokenUrl),
        clientId: readText(value.clientId),
        clientSecret: readText(value.clientSecret),
        scope: readText(value.scope),
        clientAuthentication:
          value.clientAuthentication === 'body' || value.clientAuthentication === 'header'
            ? value.clientAuthentication
            : undefined,
        redirectUrl: readOptionalText(value.redirectUrl)
      };
    case 'digest':
      return {
        ...value,
        kind: 'digest',
        username: readText(value.username),
        password: readText(value.password)
      };
    case 'ntlm':
      return {
        ...value,
        kind: 'ntlm',
        username: readText(value.username),
        password: readText(value.password),
        domain: readText(value.domain)
      };
    case 'jwt': {
      const algorithm = JWT_ALGORITHMS.find(known => known === value.algorithm);
      if (!algorithm) break;
      const { lifetimeSeconds } = value;
      return {
        ...value,
        kind: 'jwt',
        algorithm,
        key: readText(value.key),
        isKeyBase64: value.isKeyBase64 === true ? true : undefined,
        claims: readText(value.claims),
        header: readOptionalText(value.header),
        lifetimeSeconds:
          typeof lifetimeSeconds === 'number' &&
          lifetimeSeconds > 0 &&
          Number.isFinite(lifetimeSeconds)
            ? lifetimeSeconds
            : undefined
      };
    }
    case 'aws':
      return {
        ...value,
        kind: 'aws',
        accessKeyId: readText(value.accessKeyId),
        secretAccessKey: readText(value.secretAccessKey),
        sessionToken: readText(value.sessionToken),
        region: readText(value.region),
        service: readText(value.service)
      };
    case 'oauth1': {
      const signatureMethod = OAUTH1_SIGNATURE_METHODS.find(
        known => known === value.signatureMethod
      );
      if (!signatureMethod || (value.placement !== 'header' && value.placement !== 'query')) break;
      return {
        ...value,
        kind: 'oauth1',
        signatureMethod,
        placement: value.placement,
        consumerKey: readText(value.consumerKey),
        consumerSecret: readText(value.consumerSecret),
        token: readText(value.token),
        tokenSecret: readText(value.tokenSecret),
        realm: readOptionalText(value.realm)
      };
    }
  }
  return { kind: 'unsupported', original: value };
}

function readSettings(value: unknown): HttpRequestSettings | undefined {
  if (!isRecord(value)) return undefined;
  const { timeoutMs, followRedirects } = value;
  return {
    ...value,
    timeoutMs:
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? timeoutMs
        : undefined,
    followRedirects: typeof followRedirects === 'boolean' ? followRedirects : undefined
  };
}

/** Damaged messages and protocols go, the rest stays. */
function readSocket(value: unknown): HttpSocket | undefined {
  if (!isRecord(value)) return undefined;
  const { protocols, messages } = value;
  const records = readRecords(messages);
  const ids = assignIds(records, 'message');
  return {
    ...value,
    protocols: Array.isArray(protocols)
      ? protocols.filter(protocol => typeof protocol === 'string')
      : undefined,
    messages:
      messages === undefined
        ? undefined
        : records.map((record, index) => ({
            ...record,
            id: ids[index],
            name: readText(record.name),
            text: readText(record.text)
          }))
  };
}

function readRequest(value: unknown): HttpRequestTemplate {
  const { socket: writtenSocket, ...record } = isRecord(value) ? value : {};
  const socket = readSocket(writtenSocket);
  return {
    ...record,
    method: readText(record.method).trim() || 'GET',
    url: readText(record.url),
    params: readFields(record.params),
    headers: readFields(record.headers),
    body: readBody(record.body),
    auth: readAuth(record.auth),
    settings: readSettings(record.settings),
    // Left out where it is absent, as for checks.
    ...(socket && { socket })
  };
}

const readDocs = (value: unknown): HttpDocs | undefined =>
  isRecord(value) ? { ...value, markdown: readText(value.markdown) } : undefined;

/** Every item with an id of its own. `parentId` is taken as written; `repairParents` checks it. */
function readEnvironment(value: unknown): HttpRequestEnvironment | undefined {
  if (!isRecord(value)) return undefined;
  return {
    ...value,
    environmentId: readOptionalText(value.environmentId) || undefined,
    values: value.values === undefined ? undefined : readFields(value.values)
  };
}

export function readItems(value: unknown): HttpItem[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'item');
  return records.map((record, index): HttpItem => {
    const common = {
      id: ids[index],
      parentId: readOptionalText(record.parentId) || undefined,
      name: readText(record.name) || UNTITLED
    };
    switch (record.kind) {
      case 'folder':
        return {
          ...record,
          ...common,
          kind: 'folder',
          auth: readAuth(record.auth),
          docs: readDocs(record.docs),
          environment: readEnvironment(record.environment)
        };
      case 'request':
        return {
          ...record,
          ...common,
          kind: 'request',
          request: readRequest(record.request),
          docs: readDocs(record.docs),
          // Left out where they are absent: a document from before they existed is not a damaged one.
          checks: record.checks === undefined ? undefined : readChecks(record.checks),
          captures: record.captures === undefined ? undefined : readCaptures(record.captures),
          scripts: record.scripts === undefined ? undefined : readScripts(record.scripts),
          examples: record.examples === undefined ? undefined : readExamples(record.examples),
          environment: readEnvironment(record.environment)
        };
      default:
        return { ...common, kind: 'unsupported', original: record };
    }
  });
}

/** The ids of the items whose chain of parents comes back to them. */
function itemsInLoops(parentOf: ReadonlyMap<string, string | undefined>): Set<string> {
  const looping = new Set<string>();
  const settled = new Set<string>();
  for (const start of parentOf.keys()) {
    const trail: string[] = [];
    const onTrail = new Set<string>();
    let id: string | undefined = start;
    while (id !== undefined && !settled.has(id) && !onTrail.has(id)) {
      trail.push(id);
      onTrail.add(id);
      id = parentOf.get(id);
    }
    if (id !== undefined && onTrail.has(id)) {
      for (const member of trail.slice(trail.indexOf(id))) looping.add(member);
    }
    for (const member of trail) settled.add(member);
  }
  return looping;
}

/**
 * Puts at the top level each item whose parent is gone, is a request, or is in a loop with it. Every member of a loop
 * moves, so the result does not depend on the order of the items. What hangs below a loop stays where it is.
 */
export function repairParents(items: readonly HttpItem[]): HttpItem[] {
  // An unsupported item may be a later version's container: moving its children would undo that version's work.
  const containers = new Set(items.filter(item => item.kind !== 'request').map(item => item.id));
  const parentOf = new Map(
    items.map(item => [
      item.id,
      item.parentId !== undefined && containers.has(item.parentId) ? item.parentId : undefined
    ])
  );
  const looping = itemsInLoops(parentOf);
  return items.map(item => {
    const parentId = looping.has(item.id) ? undefined : parentOf.get(item.id);
    return parentId === item.parentId ? item : { ...item, parentId };
  });
}
