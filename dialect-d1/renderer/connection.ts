import { Cable, Layers, TreePine } from 'lucide-react';
import { manifest } from '@ext/dialect-d1/manifest';
import type { DialectConnectionUi } from '@host/renderer/dialects';
import { DatabasesSection, databasesSummary } from '@host/renderer/connectionDialog';
import { D1ConnectionSection, D1ExplorerSection } from './sections';

export const d1ConnectionUi: DialectConnectionUi = {
  meta: {
    label: manifest.label,
    blurb: 'API token',
    primaryLabel: 'Save and connect'
  },
  sections: [
    { id: 'connection', label: 'Connection', icon: Cable, Component: D1ConnectionSection },
    {
      id: 'databases',
      label: 'Databases',
      icon: Layers,
      Component: DatabasesSection,
      summary: databasesSummary
    },
    { id: 'explorer', label: 'Explorer', icon: TreePine, Component: D1ExplorerSection }
  ],
  suggestName: draft =>
    draft.accountId ? `D1 ${draft.accountId.slice(0, 8)}` : 'New D1 connection'
};
