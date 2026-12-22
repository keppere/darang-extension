import type { DocumentSyncPolicy } from '@host/shared/documentKinds';
import { areNotebookSnapshotsEquivalent } from './notebookEquivalence';

export { areNotebookSnapshotsEquivalent };

export type NotebookConflictResolution =
  'push-local' | 'clean-matches-cloud' | 'create-conflict-copy';

export type CleanNotebookPullResolution =
  'keep-local-v2' | 'no-op' | 'apply-cloud' | 'create-conflict-copy';

interface DirtyNotebookSnapshot {
  content: string;
  name: string;
  baseUpdatedAt: string | null;
  baseHash: string | null;
}

interface CleanNotebookSnapshot {
  content: string;
  name: string;
  updatedAt: string;
  baseUpdatedAt: string | null;
}

interface CloudNotebookSnapshot {
  content: string;
  name: string;
  updatedAt: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns updated notebook JSON with its stored title aligned to `nextTitle`, or `undefined`
 * when no change is needed or `rawContent` cannot be safely updated (e.g. corrupt JSON).
 * Never converts v1 notebooks to v2.
 */
export function syncNotebookStoredTitle(
  rawContent: string,
  nextTitle: string,
  updatedAt?: string
): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return undefined;
  }
  if (!isPlainRecord(parsed)) return undefined;

  if (parsed.version === 2 && isPlainRecord(parsed.doc)) {
    if (parsed.title === nextTitle) return undefined;
    return JSON.stringify({
      ...parsed,
      title: nextTitle,
      ...(updatedAt !== undefined ? { updatedAt } : {})
    });
  }

  if ((parsed.version === undefined || parsed.version === 1) && Array.isArray(parsed.cells)) {
    const hasMetaTitle =
      isPlainRecord(parsed.metadata) && typeof parsed.metadata.title === 'string';
    const hasRootTitle = typeof parsed.title === 'string';
    if (!hasMetaTitle && !hasRootTitle) return undefined;

    const metaChanged =
      hasMetaTitle && (parsed.metadata as Record<string, unknown>).title !== nextTitle;
    const rootChanged = hasRootTitle && parsed.title !== nextTitle;
    if (!metaChanged && !rootChanged) return undefined;

    const nextRecord: Record<string, unknown> = { ...parsed };
    if (hasMetaTitle) {
      nextRecord.metadata = {
        ...(parsed.metadata as Record<string, unknown>),
        title: nextTitle
      };
    }
    if (hasRootTitle) {
      nextRecord.title = nextTitle;
    }
    return JSON.stringify(nextRecord);
  }

  return undefined;
}

/** Inspects serialized notebook JSON to distinguish v2 documents from legacy v1 payloads. */
export function parseNotebookContentVersion(content: string): 1 | 2 | 'other' {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object') return 'other';
    if ('version' in parsed && (parsed as { version?: unknown }).version === 2) return 2;
    if ('cells' in parsed && Array.isArray((parsed as { cells?: unknown }).cells)) return 1;
    return 'other';
  } catch {
    return 'other';
  }
}

/** Decides how a dirty local notebook reconciles against an existing cloud row before push. */
export function resolveDirtyNotebookConflict(
  local: DirtyNotebookSnapshot,
  cloud: CloudNotebookSnapshot,
  hashContent: (content: string) => string
): NotebookConflictResolution {
  if (local.baseUpdatedAt !== null && cloud.updatedAt === local.baseUpdatedAt) {
    return 'push-local';
  }
  if (areNotebookSnapshotsEquivalent(local, cloud)) {
    return 'clean-matches-cloud';
  }
  if (local.baseHash !== null && hashContent(cloud.content) === local.baseHash) {
    return 'push-local';
  }
  return 'create-conflict-copy';
}

/**
 * Decides how a clean local notebook reconciles against an incoming cloud revision:
 * keeps local v2 over older/equal cloud v1, forks a conflict copy before letting a newer
 * non-equivalent cloud v1 overwrite a local v2, and pulls equivalent or same-version updates cleanly.
 */
export function resolveCleanNotebookPull(
  local: CleanNotebookSnapshot,
  cloud: CloudNotebookSnapshot
): CleanNotebookPullResolution {
  if (
    shouldKeepLocalV2OverCloudV1(local.content, local.updatedAt, cloud.content, cloud.updatedAt)
  ) {
    return 'keep-local-v2';
  }
  if (local.baseUpdatedAt !== null && cloud.updatedAt === local.baseUpdatedAt) {
    return 'no-op';
  }
  if (
    parseNotebookContentVersion(local.content) === 2 &&
    parseNotebookContentVersion(cloud.content) === 1 &&
    !areNotebookSnapshotsEquivalent(local, cloud)
  ) {
    return 'create-conflict-copy';
  }
  return 'apply-cloud';
}

/** Blocks overwriting a clean local v2 notebook with an older/equal v1 cloud payload. */
export function shouldKeepLocalV2OverCloudV1(
  localContent: string,
  localUpdatedAt: string,
  cloudContent: string,
  cloudUpdatedAt: string
): boolean {
  if (parseNotebookContentVersion(localContent) !== 2) return false;
  if (parseNotebookContentVersion(cloudContent) !== 1) return false;
  return new Date(localUpdatedAt).getTime() >= new Date(cloudUpdatedAt).getTime();
}

export const notebookDocumentSyncPolicy: DocumentSyncPolicy = {
  conflictAware: true,
  pushCleanStrategy: 'cas-with-base',
  areEquivalent: areNotebookSnapshotsEquivalent,
  alignContentWithName: syncNotebookStoredTitle,
  resolveCleanPull: (local, cloud) => {
    const resolution = resolveCleanNotebookPull(local, cloud);
    return resolution === 'keep-local-v2' ? 'keep-local' : resolution;
  },
  resolveCleanMerge: (local, cloud, action) => {
    if (
      shouldKeepLocalV2OverCloudV1(local.content, local.updatedAt, cloud.content, cloud.updatedAt)
    ) {
      return 'keep-local';
    }
    if (
      action === 'accept-cloud' &&
      parseNotebookContentVersion(local.content) === 2 &&
      parseNotebookContentVersion(cloud.content) === 1
    ) {
      return areNotebookSnapshotsEquivalent(local, cloud)
        ? 'overwrite-cloud'
        : 'create-conflict-copy';
    }
    return 'defer';
  }
};
