import type { DocumentKindCore } from '@host/shared/documentKinds';
import type { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { manifest } from '../manifest';
import { dashboardAiContribution } from './ai';

const documentKind: DocumentKindCore<'dashboard'> = {
  id: 'dashboard',
  label: 'Dashboard',
  pluralLabel: 'Dashboards',
  lowercase: 'dashboard',
  lowercasePlural: 'dashboards',
  aiCreatable: true,
  aiWidgetBoard: true,
  seedContent: (name, nowIso) =>
    JSON.stringify({
      version: 2,
      metadata: { title: name, createdAt: nowIso, updatedAt: nowIso },
      widgets: []
    })
};

export const dashboardShared = {
  manifest,
  order: 20,
  documentKind,
  ai: dashboardAiContribution
} as const satisfies ExtensionSharedContribution;
