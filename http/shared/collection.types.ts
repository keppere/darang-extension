import type { JwtAlgorithm, OAuth1SignatureMethod } from './signing';

/**
 * A collection of requests, saved as one JSON document. `items` is flat and every nested list entry has an id, because a
 * merge of two devices' edits works per id. The long-text keys are named `text` and `markdown`, which merge by character.
 * Credential fields hold a variable reference (`{{apiToken}}`), never the value itself: documents sync as plain text.
 *
 * Objects read from a document may carry fields this version does not know. Copy them with a spread when editing, so
 * they are written back.
 */
export interface HttpCollection {
  type: 'http-collection';
  version: 1;
  variables: HttpVariable[];
  auth?: HttpAuth;
  /** It holds the requests that were made in no collection (`renderer/single/`). */
  isDefault?: boolean;
  items: HttpItem[];
}

export type HttpItem = HttpFolder | HttpRequestItem | UnsupportedItem;

export interface HttpFolder {
  kind: 'folder';
  id: string;
  parentId?: string;
  name: string;
  auth?: HttpAuth;
  docs?: HttpDocs;
  /** For what is in it, in place of the collection's. */
  environment?: HttpOwnEnvironment;
}

/** The environment that a folder or a request names itself. */
export interface HttpOwnEnvironment {
  environmentId?: string;
}

export interface HttpRequestEnvironment extends HttpOwnEnvironment {
  /** Variables that have another value for this request, `baseUrl` included. */
  values?: HttpField[];
}

export interface HttpRequestItem {
  kind: 'request';
  id: string;
  parentId?: string;
  name: string;
  request: HttpRequestTemplate;
  docs?: HttpDocs;
  /** None of these is a part of the request: the history and a cURL command have nothing of them. */
  checks?: HttpCheck[];
  captures?: HttpCapture[];
  scripts?: HttpScripts;
  examples?: HttpExample[];
  environment?: HttpRequestEnvironment;
}

/** An item of a kind this version does not know. It is shown by name and written back as it was. */
export interface UnsupportedItem {
  kind: 'unsupported';
  id: string;
  parentId?: string;
  name: string;
  original: Record<string, unknown>;
}

export interface HttpDocs {
  markdown: string;
}

/** A name and a value template, on unless `enabled` is `false`. */
export interface HttpField {
  id: string;
  name: string;
  value: string;
  enabled?: boolean;
  description?: string;
}

export type HttpVariable = HttpField;

export interface HttpRequestTemplate {
  method: string;
  /** May hold a query of its own; `params` are appended to it. */
  url: string;
  params: HttpField[];
  headers: HttpField[];
  body?: HttpBody;
  auth?: HttpAuth;
  settings?: HttpRequestSettings;
  /** It opens a WebSocket. Its method and body are not used, and stay for when it is none again. */
  socket?: HttpSocket;
}

export interface HttpSocket {
  /** Subprotocols to ask for, in order. */
  protocols?: string[];
  /** To send again and again. */
  messages?: HttpSocketMessage[];
}

export interface HttpSocketMessage {
  id: string;
  name: string;
  text: string;
}

/** All a request may decide about its connection. Everything that weakens one belongs to the environment. */
export interface HttpRequestSettings {
  timeoutMs?: number;
  followRedirects?: boolean;
}

/** A value of a kind this version does not know, written back as it was. */
export interface Unsupported {
  kind: 'unsupported';
  original: Record<string, unknown>;
}

export type HttpBody =
  | { kind: 'json'; text: string }
  | { kind: 'text'; text: string; contentType?: string }
  | { kind: 'form'; fields: HttpField[] }
  | { kind: 'multipart'; parts: HttpPart[] }
  | { kind: 'file'; path: string; contentType?: string }
  | Unsupported;

export type HttpPart =
  | {
      kind: 'text';
      id: string;
      name: string;
      value: string;
      contentType?: string;
      enabled?: boolean;
    }
  | {
      kind: 'file';
      id: string;
      name: string;
      path: string;
      contentType?: string;
      enabled?: boolean;
    }
  | (Unsupported & { id: string });

interface EntryBase {
  id: string;
  /** On unless `false`. */
  enabled?: boolean;
}

export type StatusOperator = 'equals' | 'one-of' | 'in-range';
export type HeaderOperator = 'exists' | 'equals' | 'contains' | 'matches';
export type BodyOperator =
  'exists' | 'equals' | 'not-equals' | 'contains' | 'greater' | 'less' | 'type' | 'length';

export type DatabaseMeasure = 'row-count' | 'first-value';
export type DatabaseOperator = 'equals' | 'not-equals' | 'greater' | 'less' | 'contains';

/** What a reply must be like. `expected` may use variables; it is kept, and not used, where `operator` is `exists`. */
export type KnownCheck = EntryBase & { expected: string } & (
    | { kind: 'status'; operator: StatusOperator }
    /** Below this many milliseconds. */
    | { kind: 'time' }
    | { kind: 'header'; name: string; operator: HeaderOperator }
    /** A value of the JSON body, by its JSONPath. */
    | { kind: 'body'; path: string; operator: BodyOperator }
    /**
     * What a query that only reads finds in a saved connection once the reply is there. It is asked again for up to
     * `waitMs`, for a server that writes after it answered.
     */
    | {
        kind: 'database';
        /** Empty until one is chosen. */
        connectionId: string;
        database?: string;
        query: { text: string };
        measure: DatabaseMeasure;
        operator: DatabaseOperator;
        waitMs?: number;
      }
  );

export type DatabaseCheck = Extract<KnownCheck, { kind: 'database' }>;
/** A check that only needs the reply. */
export type ReplyCheck = Exclude<KnownCheck, { kind: 'database' }>;

export type HttpCheck = KnownCheck | (Unsupported & { id: string });

/**
 * Code of a request, which runs in a sandbox: `before` it is sent, `after` its reply came. It runs only where somebody
 * allowed this very text, which is kept on the device and never in here.
 */
export interface HttpScripts {
  before?: HttpScript;
  after?: HttpScript;
}

export interface HttpScript {
  text: string;
}

/** A value of a reply that later requests use as `{{variable}}`. The value itself is never in a collection. */
export type KnownCapture = EntryBase & { variable: string } & (
    { kind: 'header'; name: string } | { kind: 'body'; path: string }
  );

export type HttpCapture = KnownCapture | (Unsupported & { id: string });

/** A reply that was saved, without its cookies and credentials. */
export interface HttpExample {
  id: string;
  name: string;
  status: number;
  statusText: string;
  headers: HttpField[];
  /** Absent for a reply without a text body. */
  body?: string;
  /** Only the start of the body was kept. */
  isCut?: boolean;
}

export type HttpAuth =
  | { kind: 'none' }
  | { kind: 'inherit' }
  | { kind: 'basic'; username: string; password: string }
  | { kind: 'bearer'; token: string }
  | { kind: 'api-key'; placement: 'header' | 'query'; name: string; value: string }
  | HttpOAuth2
  | HttpDigest
  | HttpJwt
  | HttpAwsSignature
  | HttpOAuth1
  | HttpNtlm
  | Unsupported;

export interface HttpDigest {
  kind: 'digest';
  username: string;
  password: string;
}

/** It signs a connection in, not a request. */
export interface HttpNtlm {
  kind: 'ntlm';
  username: string;
  password: string;
  /** Empty when the server has no domain, or the user name holds it. */
  domain: string;
}

/** A token this device signs, sent as `Bearer`. */
export interface HttpJwt {
  kind: 'jwt';
  algorithm: JwtAlgorithm;
  /** A shared secret, or a private key in PEM. */
  key: string;
  /** The shared secret is written in Base64. */
  isKeyBase64?: boolean;
  /** The text of a JSON object, and so is `header`. */
  claims: string;
  header?: string;
  /** Adds `iat` and `exp` to claims that have none. */
  lifetimeSeconds?: number;
}

/** AWS Signature Version 4. */
export interface HttpAwsSignature {
  kind: 'aws';
  accessKeyId: string;
  secretAccessKey: string;
  /** Empty for a key that lasts. */
  sessionToken: string;
  region: string;
  service: string;
}

export interface HttpOAuth1 {
  kind: 'oauth1';
  signatureMethod: OAuth1SignatureMethod;
  placement: 'header' | 'query';
  consumerKey: string;
  /** A private key in PEM for `RSA-SHA1`. */
  consumerSecret: string;
  token: string;
  tokenSecret: string;
  realm?: string;
}

export interface HttpOAuth2 {
  kind: 'oauth2';
  grant: 'authorization-code' | 'client-credentials';
  authorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  /** Where the client id and secret go in a token request. `header` when absent. */
  clientAuthentication?: 'header' | 'body';
  /** The address on this device the provider sends the browser back to, when it demands a fixed one. */
  redirectUrl?: string;
}
