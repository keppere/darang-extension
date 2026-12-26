import { createElement } from 'react';
import { ArrowRight } from 'lucide-react';
import type { DocumentKindHome } from '@host/renderer/documentKinds';
import { newConnectionOfKind } from '@host/renderer/uiState';
import { ApiClientIcon, EnvironmentIcon } from '../icons';
import { startNewRequest } from '../single/newRequest';
import { EnvironmentGroup } from './EnvironmentGroup';
import { singleRequests } from './singleRequestEntries';

/** Home's place for collections, requests in no collection, and environments. */
export const apiClientHome: DocumentKindHome = {
  label: 'API Client',
  icon: ({ width = 13 } = {}) => createElement(ApiClientIcon, { size: Number(width) }),
  fileIconSize: 26,
  content: singleRequests,
  newItems: () => [
    {
      label: 'Request',
      icon: createElement(ArrowRight, { size: 13 }),
      offline: true,
      onClick: () => void startNewRequest()
    },
    {
      label: 'Environment',
      icon: createElement(EnvironmentIcon, { size: 13 }),
      offline: true,
      onClick: () => newConnectionOfKind('http')
    }
  ],
  Group: EnvironmentGroup
};
