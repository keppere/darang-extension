import { createElement } from 'react';
import type { ConnectionKindInput } from '@host/renderer/connectionKinds';
import { EnvironmentIcon } from '../icons';

/** The kind's name and icon. A pasted URL is left to the databases that are reached by one. */
export const httpConnectionInput: ConnectionKindInput = {
  label: 'API environments',
  icon: px => createElement(EnvironmentIcon, { size: px }),
  detect: () => undefined,
  aiDraftFields: { baseUrl: 'string' }
};
