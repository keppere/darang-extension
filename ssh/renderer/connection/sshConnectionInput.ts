import { createElement } from 'react';
import { TerminalIcon } from '@host/renderer/icons';
import type { ConnectionKindInput } from '@host/renderer/connectionKinds';
import { describeSshDraft, parseSsh } from './parseSsh';

/** SSH's name and icon, and a pasted `ssh` command, `ssh://` URI or `user@host` read as an SSH host. */
export const sshConnectionInput: ConnectionKindInput = {
  label: 'SSH',
  icon: px => createElement(TerminalIcon, { width: px, height: px }),
  detect: text => {
    const draft = parseSsh(text);
    return draft ? { draft, description: describeSshDraft(draft) } : undefined;
  },
  pasteHint: { label: 'ssh command', example: 'ssh deploy@10.0.0.5 -p 2222' },
  aiDraftFields: { host: 'string', port: 'number', user: 'string' }
};
