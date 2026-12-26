import { createElement } from 'react';
import { Globe } from 'lucide-react';
import type { ConnectionKindInput } from '@host/renderer/connectionKinds';

/** The kind's name and icon. A pasted URL is left to the databases that are reached by one. */
export const httpConnectionInput: ConnectionKindInput = {
  label: 'API environments',
  icon: px => createElement(Globe, { size: px }),
  detect: () => undefined,
  aiDraftFields: { baseUrl: 'string' }
};
