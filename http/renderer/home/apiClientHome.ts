import { createElement } from 'react';
import { FileText, Globe } from 'lucide-react';
import type { DocumentKindHome } from '@host/renderer/documentKinds';
import { newConnectionOfKind } from '@host/renderer/uiState';
import { startNewRequest } from '../single/newRequest';
import { EnvironmentGroup } from './EnvironmentGroup';
import { singleRequests } from './singleRequestEntries';

/** Home's place for collections, requests in no collection, and environments. */
export const apiClientHome: DocumentKindHome = {
  label: 'API Client',
  content: singleRequests,
  newItems: () => [
    {
      label: 'Request',
      icon: createElement(FileText, { size: 13 }),
      offline: true,
      onClick: () => void startNewRequest()
    },
    {
      label: 'Environment',
      icon: createElement(Globe, { size: 13 }),
      offline: true,
      onClick: () => newConnectionOfKind('http')
    }
  ],
  Group: EnvironmentGroup
};
