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
}

export interface HttpRequestItem {
  kind: 'request';
  id: string;
  parentId?: string;
  name: string;
  request: HttpRequestTemplate;
  docs?: HttpDocs;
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

export type HttpAuth =
  | { kind: 'none' }
  | { kind: 'inherit' }
  | { kind: 'basic'; username: string; password: string }
  | { kind: 'bearer'; token: string }
  | { kind: 'api-key'; placement: 'header' | 'query'; name: string; value: string }
  | HttpOAuth2
  | Unsupported;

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
