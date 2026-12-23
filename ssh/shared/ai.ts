import type { LiteSchema } from '@shared/ai/jsonSchemaLite';
import type { AiSettableSetting, ExtensionActionSpec } from '@host/shared/ai';

const SSH_AI_PAGES = ['terminal', 'sftp', 'monitor'] as const;

export interface OpenSshAction {
  type: 'open_ssh';
  hostId: string;
  kind?: (typeof SSH_AI_PAGES)[number];
}

declare module '@shared/types/ai.types' {
  interface RemoteAppActionMap {
    ssh: OpenSshAction;
  }
}

const params: LiteSchema = {
  type: 'object',
  properties: {
    hostId: { type: 'string', minLength: 1 },
    kind: { type: 'string', enum: SSH_AI_PAGES }
  },
  required: ['hostId']
};

/** Opening a page changes nothing: the user works in it. */
export const sshAiActions = {
  open_ssh: { domain: 'remote', params, riskTier: 'safe' }
} as const satisfies Record<OpenSshAction['type'], ExtensionActionSpec<'remote'>>;

/** The action, as the assistant's instructions describe it: one line. */
export const sshAiPromptLine = `- Open an SSH host: { "type": "open_ssh", "hostId": "<id>", "kind": ${SSH_AI_PAGES.map(k => `"${k}"`).join('|')} } — default "terminal".\n`;

/** The settings on the SSH hosts page the assistant may change (`set_setting`). */
export const sshAiSettableSettings: readonly AiSettableSetting[] = [
  {
    id: 'sshMonitorInterval',
    page: 'ssh',
    title: 'SSH monitor refresh (seconds)',
    values: ['1', '2', '5', '10']
  }
];
