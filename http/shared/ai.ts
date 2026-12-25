import type { ExtensionActionSpec } from '@host/shared/ai';
import type { LiteSchema } from '@shared/ai/jsonSchemaLite';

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

export type HttpAppAction = DraftHttpRequestAction | OpenHttpRequestAction;

declare module '@shared/types/ai.types' {
  interface RemoteAppActionMap {
    http: HttpAppAction;
  }
}

const str: LiteSchema = { type: 'string' };
const text: LiteSchema = { type: 'string', minLength: 1 };

/** Neither sends anything: the user reads the request and presses Send. */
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
  }
} as const satisfies Record<HttpAppAction['type'], ExtensionActionSpec<'remote'>>;

/** The actions, as the assistant's instructions describe them: one line each. */
export const httpAiPromptLine = `- Write an HTTP request for the user, without sending it: { "type": "draft_http_request", "name", "url", optional "method", "headers": [{ "name", "value" }], "body", "notes" (Markdown), "collectionId" (adds it to that collection), "environmentId" }. Start the URL with {{baseUrl}}, and name a secret as {{name}}: never write a credential.
- Open a collection, or one of its requests: { "type": "open_http_request", "collectionId", optional "requestId" }.
`;
