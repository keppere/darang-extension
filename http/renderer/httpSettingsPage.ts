import { formatBytesKB } from '@host/renderer/platform';
import type { SettingsPageDef } from '@host/renderer/settingsPages';
import { DEFAULT_REPLY_BYTES } from '../shared/replyLimit';
import { EnvironmentIcon } from './icons';
import {
  getReplyLimit,
  REPLY_LIMITS,
  setReplyLimit,
  useReplyLimitStore
} from './request/replyLimit.store';

/** Settings → API Client → Requests. */
export const httpSettingsPage: SettingsPageDef<'http-requests'> = {
  id: 'http-requests',
  title: 'Requests',
  group: 'API Client',
  icon: EnvironmentIcon,
  intro: 'How this device sends API requests and keeps their replies.',
  terms: ['http', 'request', 'reply', 'response', 'body', 'size', 'limit', 'download'],
  content: {
    kind: 'settings',
    settings: [
      {
        kind: 'enum',
        id: 'http.replyLimit',
        title: 'Longest reply to keep',
        description:
          'A longer body is cut there. "Send and download" writes a body of any size to a file.',
        control: 'select',
        options: REPLY_LIMITS.map(bytes => ({ value: String(bytes), label: formatBytesKB(bytes) })),
        defaultValue: String(DEFAULT_REPLY_BYTES),
        read: () => String(getReplyLimit()),
        write: value => setReplyLimit(Number(value)),
        subscribe: onChange => useReplyLimitStore.subscribe(onChange)
      }
    ]
  }
};
