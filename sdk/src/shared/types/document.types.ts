// ──────────────────────────────────────────────
// document.types.ts — Shared cloud document types
// ──────────────────────────────────────────────

import {
  documentKindCore,
  installedDocumentKinds,
  memoBySharedContributions
} from '@host/shared/sharedContributions';

/**
 * User-created rich document kinds hosted alongside queries inside `.folders` / `.sort_orders`.
 * Ordering drives sidebar/explorer presentation and tab persistence policies.
 */
export const installedDocumentKindIds = memoBySharedContributions((): readonly DocumentKind[] =>
  installedDocumentKinds().map(kind => kind.id)
);

export type DocumentKind = string;

export type CloudDocumentType = 'query' | DocumentKind | 'table' | 'folder_tree';

export function isDocumentKind(value: string): value is DocumentKind {
  return documentKindCore(value) !== undefined;
}

/** The document types core itself saves; every other type belongs to an extension's document kind. */
const CORE_DOCUMENT_TYPES: ReadonlySet<string> = new Set(['query', 'table', 'folder_tree']);

/** A saved document's type whose extension is not installed here: kept and shown as a placeholder (plan K6). */
export function isMissingDocumentKind(type: string): boolean {
  return !CORE_DOCUMENT_TYPES.has(type) && !isDocumentKind(type);
}

export interface CloudDocument {
  id: string;
  userId: string;
  name: string;
  type: CloudDocumentType;
  content: string;
  connectionId?: string;
  database?: string;
  createdAt: string;
  updatedAt: string;
  /** Goes up on every write; only a server that keeps the update log merge sync uses sends it. */
  revision?: number;
}

export interface FolderItem {
  id: string;
  name: string;
  parentId: string | null;
  /**
   * Which tool's tree this folder belongs to.
   *
   * Optional because folders predate the split: one `folder_tree` document holds
   * workspace document kinds together. Folders written before this
   * carry no kind and are placed by what they contain — see `visibleFolderIds`.
   */
  kind?: DocumentKind;
  /** Workspace id this folder belongs to. Absent means Home's workspace. */
  workspaceId?: string;
}

export interface FolderTreeData {
  folders: FolderItem[];
  documentMappings: Record<string, string | null>; // docId -> folderId
  /** docId -> workspace id. A document missing here is in Home's workspace (the `inWorkspace` rule). */
  documentWorkspaces?: Record<string, string>;
}

export interface CloudSession {
  id: string;
  userId: string;
  activeTabs: unknown;
  updatedAt: string;
}
