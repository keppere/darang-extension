import type { ExtensionActionSpec } from '@host/shared/ai';
import type { LiteSchema } from '@shared/ai/jsonSchemaLite';
import type { CheckKind } from './checks/checkEdits';
import { draftProblems } from './checks/draftedChecks';
import type { KnownCapture } from './collection.types';
import {
  BODY_OPERATORS,
  DATABASE_MEASURES,
  DATABASE_OPERATORS,
  HEADER_OPERATORS,
  STATUS_OPERATORS
} from './replyEntries';
import type { ScriptPhase } from './scripts/script.types';

export interface DraftHttpRequestAction {
  type: 'draft_http_request';
  name: string;
  method?: string;
  url: string;
  headers?: { name: string; value: string }[];
  /** JSON, unless a `Content-Type` header says otherwise. */
  body?: string;
  notes?: string;
  /** The collection it goes into. Without one, it opens in a tab of its own, saved nowhere. */
  collectionId?: string;
  environmentId?: string;
}

export interface OpenHttpRequestAction {
  type: 'open_http_request';
  collectionId: string;
  requestId?: string;
}

/** A check as the assistant writes it. Which fields it has depends on its kind: see `draftedChecks.ts`. */
export interface DraftedCheck {
  kind: CheckKind;
  operator?: string;
  expected?: string;
  /** Of a header. */
  name?: string;
  /** Of a value in the JSON body. */
  path?: string;
  /** Of a query, with the rest. */
  connectionId?: string;
  database?: string;
  query?: string;
  measure?: string;
  waitMs?: number;
}

export interface DraftedCapture {
  kind: KnownCapture['kind'];
  variable: string;
  name?: string;
  path?: string;
}

export interface DraftHttpChecksAction {
  type: 'draft_http_checks';
  collectionId: string;
  requestId: string;
  checks?: DraftedCheck[];
  captures?: DraftedCapture[];
}

export interface DraftHttpScriptAction {
  type: 'draft_http_script';
  collectionId: string;
  requestId: string;
  phase: ScriptPhase;
  script: string;
}

export interface HttpMockServerAction {
  type: 'http_mock_server';
  collectionId: string;
  state: 'start' | 'stop';
}

export type HttpAppAction =
  | DraftHttpRequestAction
  | OpenHttpRequestAction
  | DraftHttpChecksAction
  | DraftHttpScriptAction
  | HttpMockServerAction;

declare module '@shared/types/ai.types' {
  interface RemoteAppActionMap {
    http: HttpAppAction;
  }
}

const str: LiteSchema = { type: 'string' };
const text: LiteSchema = { type: 'string', minLength: 1 };

const number: LiteSchema = { type: 'number' };
const oneOf = (values: readonly string[]): LiteSchema => ({ type: 'string', enum: values });

/**
 * None of them sends anything. They are `safe` for the host, which then runs them without a card of its own: those that
 * change something ask in a dialog that shows what, every time, also where the user lets the assistant act by itself.
 */
export const httpAiActions = {
  draft_http_request: {
    domain: 'remote',
    params: {
      type: 'object',
      properties: {
        name: text,
        method: str,
        url: text,
        headers: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: text, value: str },
            required: ['name', 'value']
          }
        },
        body: str,
        notes: str,
        collectionId: str,
        environmentId: str
      },
      required: ['name', 'url']
    },
    riskTier: 'safe'
  },
  open_http_request: {
    domain: 'remote',
    params: {
      type: 'object',
      properties: { collectionId: text, requestId: str },
      required: ['collectionId']
    },
    riskTier: 'safe'
  },
  draft_http_checks: {
    domain: 'remote',
    params: {
      type: 'object',
      properties: {
        collectionId: text,
        requestId: text,
        checks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: oneOf(['status', 'time', 'header', 'body', 'database']),
              operator: str,
              expected: str,
              name: str,
              path: str,
              connectionId: str,
              database: str,
              query: str,
              measure: oneOf(DATABASE_MEASURES),
              waitMs: number
            },
            required: ['kind']
          }
        },
        captures: {
          type: 'array',
          items: {
            type: 'object',
            properties: { kind: oneOf(['header', 'body']), variable: text, name: str, path: str },
            required: ['kind', 'variable']
          }
        }
      },
      required: ['collectionId', 'requestId']
    },
    check: draftProblems,
    riskTier: 'safe'
  },
  draft_http_script: {
    domain: 'remote',
    params: {
      type: 'object',
      properties: {
        collectionId: text,
        requestId: text,
        phase: oneOf(['before', 'after']),
        script: text
      },
      required: ['collectionId', 'requestId', 'phase', 'script']
    },
    riskTier: 'safe'
  },
  http_mock_server: {
    domain: 'remote',
    params: {
      type: 'object',
      properties: { collectionId: text, state: oneOf(['start', 'stop']) },
      required: ['collectionId', 'state']
    },
    riskTier: 'safe'
  }
} as const satisfies Record<HttpAppAction['type'], ExtensionActionSpec<'remote'>>;

const either = (values: readonly string[]): string => values.map(value => `"${value}"`).join('|');

/** The actions, as the assistant's instructions describe them: one line each. */
export const httpAiPromptLine = `- Write an HTTP request for the user, without sending it: { "type": "draft_http_request", "name", "url", optional "method", "headers": [{ "name", "value" }], "body", "notes" (Markdown), "collectionId" (adds it to that collection), "environmentId" }. Start the URL with {{baseUrl}}, and name a secret as {{name}}: never write a credential.
- Open a collection, or one of its requests: { "type": "open_http_request", "collectionId", optional "requestId" }.
- Propose checks of a saved request's reply, and values of it to save; the user agrees or not: { "type": "draft_http_checks", "collectionId", "requestId", "checks", "captures" }. A check is { "kind", "operator", "expected" (text) }: "status" ${either(STATUS_OPERATORS)} ("200, 201", "2xx"); "time", no operator, in ms; "header" with "name", ${either(HEADER_OPERATORS)}; "body" with "path" ($.id), ${either(BODY_OPERATORS)}; "database" with "connectionId", "query" (:name for a variable), "measure" ${either(DATABASE_MEASURES)}, ${either(DATABASE_OPERATORS)}. A capture is { "kind": "body", "path", "variable" } or { "kind": "header", "name", "variable" }, used later as {{variable}}.
- Propose a script of a saved request, off until the user allows it at the next send: { "type": "draft_http_script", "collectionId", "requestId", "phase": "before"|"after", "script" } (JavaScript that replaces the one there; it has request, response, variables and check(name, isTrue)).
- Start (the user confirms) or stop the mock server of a collection's example replies: { "type": "http_mock_server", "collectionId", "state": "start"|"stop" }.
`;
