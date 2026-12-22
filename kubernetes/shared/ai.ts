import type { LiteSchema } from '@shared/ai/jsonSchemaLite';
import type { ExtensionActionSpec } from '@host/shared/ai';

const KUBE_AI_PAGES = ['overview', 'list', 'object', 'logs', 'tool'] as const;
const KUBE_AI_TOOLS = [
  'rbac',
  'forwards',
  'helm',
  'applications',
  'kubectl',
  'terminal',
  'create'
] as const;

export interface OpenKubeAction {
  type: 'open_kube';
  clusterId: string;
  page: (typeof KUBE_AI_PAGES)[number];
  /** `list`, `object`: the kind by plural, singular or short name (`pods`, `deployment`, `svc`). */
  resource?: string;
  group?: string;
  /** `object`: the object; `logs`: the pod. */
  name?: string;
  namespace?: string;
  /** `logs`: one container. */
  container?: string;
  /** `object`: open on this view. */
  view?: 'yaml' | 'events';
  /** `tool` */
  tool?: (typeof KUBE_AI_TOOLS)[number];
}

declare module '@shared/types/ai.types' {
  interface RemoteAppActionMap {
    kubernetes: OpenKubeAction;
  }
}

const str: LiteSchema = { type: 'string' };
const text: LiteSchema = { type: 'string', minLength: 1 };
const oneOf = (values: readonly string[]): LiteSchema => ({ type: 'string', enum: values });
const isFilled = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;

const params: LiteSchema = {
  type: 'object',
  properties: {
    clusterId: text,
    page: oneOf(KUBE_AI_PAGES),
    resource: str,
    group: str,
    name: str,
    namespace: str,
    container: str,
    view: oneOf(['yaml', 'events']),
    tool: oneOf(KUBE_AI_TOOLS)
  },
  required: ['clusterId', 'page']
};

/** Opening a page changes nothing: the user works in it. */
export const kubeAiActions = {
  open_kube: {
    domain: 'remote',
    params,
    riskTier: 'safe',
    check: (a: Record<string, unknown>) => {
      const missing = (...fields: string[]) =>
        fields.filter(f => !isFilled(a[f])).map(f => `${f}: required for page "${a.page}"`);
      if (a.page === 'list') return missing('resource');
      if (a.page === 'object') return missing('resource', 'name');
      if (a.page === 'logs') return missing('name', 'namespace');
      if (a.page === 'tool') return missing('tool');
      return [];
    }
  }
} as const satisfies Record<OpenKubeAction['type'], ExtensionActionSpec<'remote'>>;

/** The action, as the assistant's instructions describe it: one line. */
export const kubeAiPromptLine = `- Open a Kubernetes page: { "type": "open_kube", "clusterId": "<id>", "page": "overview"|"list"|"object"|"logs"|"tool", ... } with, per page: "list": "resource" (pods, deployments, svc...); "object": "resource", "name", "namespace" (if namespaced), optional "view": "yaml"|"events"; "logs": "name" (the pod), "namespace", optional "container"; "tool": "tool": ${KUBE_AI_TOOLS.map(t => `"${t}"`).join('|')}, optional "namespace" for "rbac" and "create".\n`;
