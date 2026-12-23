import type { DocumentKindCore } from '@host/shared/documentKinds';
import type { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { manifest } from '../manifest';
import { notebookAiContribution } from './ai';
import { createEmptyNotebookV2, serializeNotebookV2 } from './notebookDocument';
import { notebookDocumentSyncPolicy } from './notebookSync';

const documentKind: DocumentKindCore<'notebook'> = {
  id: 'notebook',
  label: 'Notebook',
  pluralLabel: 'Notebooks',
  lowercase: 'notebook',
  lowercasePlural: 'notebooks',
  aiCreatable: true,
  aiNoteSummary: 'Markdown notes',
  seedContent: (name, nowIso) => serializeNotebookV2(createEmptyNotebookV2(name, nowIso)),
  syncPolicy: notebookDocumentSyncPolicy
};

export const notebookShared = {
  manifest,
  order: 10,
  documentKind,
  ai: notebookAiContribution
} as const satisfies ExtensionSharedContribution;
