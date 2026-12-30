export interface DocumentSnapshot {
  name: string;
  content: string;
}

export interface DirtyDocumentSnapshot extends DocumentSnapshot {
  baseUpdatedAt: string | null;
  baseHash: string | null;
}

export interface CleanDocumentSnapshot extends DocumentSnapshot {
  updatedAt: string;
  baseUpdatedAt: string | null;
}

export interface CloudDocumentSnapshot extends DocumentSnapshot {
  updatedAt: string;
}

export type DirtyConflictResolution = 'push-local' | 'clean-matches-cloud' | 'create-conflict-copy';

export type CleanPullResolution = 'keep-local' | 'no-op' | 'apply-cloud' | 'create-conflict-copy';

export type CleanMergeResolution =
  'keep-local' | 'create-conflict-copy' | 'overwrite-cloud' | 'defer';

export type PushCleanStrategy = 'cas-with-base' | 'set-clean';

export interface DocumentSyncPolicy {
  readonly conflictAware: boolean;
  /** Has no effect: after a push every document stays marked as unsent when it was saved meanwhile. */
  readonly pushCleanStrategy: PushCleanStrategy;
  /**
   * Produces the string input hashed (SHA-256) by main for base-hash comparisons (defaults to
   * `doc.content`), or a direct `baseHash` function when defined in Electron.
   */
  readonly baseHashInput?: (doc: DocumentSnapshot) => string;
  readonly baseHash?: (doc: DocumentSnapshot) => string;
  readonly areEquivalent: (a: DocumentSnapshot, b: DocumentSnapshot) => boolean;
  /** Maximum UTF-8 byte length eligible for cloud push; larger docs remain local-only. */
  readonly maxPushBytes?: number;
  readonly alignContentWithName?: (
    content: string,
    name: string,
    updatedAt?: string
  ) => string | undefined;
  readonly resolveCleanPull?: (
    local: CleanDocumentSnapshot,
    cloud: CloudDocumentSnapshot
  ) => CleanPullResolution;
  readonly resolveCleanMerge?: (
    local: CleanDocumentSnapshot,
    cloud: CloudDocumentSnapshot,
    action: 'upload' | 'accept-cloud'
  ) => CleanMergeResolution;
}

export interface DocumentKindCore<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  readonly pluralLabel: string;
  readonly lowercase: string;
  readonly lowercasePlural: string;
  /** Whether the AI `create_document` tool offers this kind. Default false. */
  readonly aiCreatable?: boolean;
  /** Short AI prompt phrase describing documents of this kind (e.g. `'Markdown notes'`). */
  readonly aiNoteSummary?: string;
  /** Short AI prompt phrase describing what `read_tab` returns for this document kind. */
  readonly aiReadSummary?: string;
  /** Short AI prompt phrase describing this kind in the assistant's feature overview. */
  readonly aiFeatureSummary?: string;
  /** Optional prompt metadata when this document kind owns AI canvas/widget tools. */
  readonly aiWidgetBoard?: boolean;
  seedContent(name: string, nowIso: string): string;
  readonly syncPolicy?: DocumentSyncPolicy;
}
