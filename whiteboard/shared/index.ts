import type { DocumentKindCore, DocumentSyncPolicy } from '@host/shared/documentKinds';
import { WHITEBOARD_MAX_PUSH_BYTES } from './limits';
import { areWhiteboardSnapshotsEquivalent } from '@ext/whiteboard/shared/equivalence';
import { WHITEBOARD_FORMAT_VERSION, WHITEBOARD_SCENE_TYPE } from '@ext/whiteboard/shared/format';
import type { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { manifest } from '../manifest';
import { whiteboardAiContribution } from './ai';

export const whiteboardDocumentSyncPolicy: DocumentSyncPolicy = {
  conflictAware: true,
  pushCleanStrategy: 'cas-with-base',
  // Length-delimited name + content so remote renames never collide with edits.
  baseHashInput: doc => `${doc.name.length}:${doc.name}\u0000${doc.content}`,
  areEquivalent: areWhiteboardSnapshotsEquivalent,
  maxPushBytes: WHITEBOARD_MAX_PUSH_BYTES
};

export const whiteboardDocumentKind: DocumentKindCore<'whiteboard'> = {
  id: 'whiteboard',
  label: 'Whiteboard',
  pluralLabel: 'Whiteboards',
  lowercase: 'whiteboard',
  lowercasePlural: 'whiteboards',
  aiReadSummary: 'whiteboard elements and labels',
  aiFeatureSummary: 'freeform diagram canvases',
  seedContent: (_name, _nowIso) =>
    JSON.stringify({
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: []
    }),
  syncPolicy: whiteboardDocumentSyncPolicy
};

export const whiteboardShared = {
  manifest,
  order: 40,
  documentKind: whiteboardDocumentKind,
  ai: whiteboardAiContribution
} as const satisfies ExtensionSharedContribution;
