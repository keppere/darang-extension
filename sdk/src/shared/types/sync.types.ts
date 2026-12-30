// ──────────────────────────────────────────────
// sync.types.ts: what the renderer is told about syncing a workspace with an account
//
// ──────────────────────────────────────────────

/** Why a signed-in account cannot sync yet. */
export type SyncReviewReason = 'first-bind' | 'different-account';

/** What kept the last cycle from sending everything: no answer, or an account that did not take `count` rows. */
export type SyncProblem =
  | { kind: 'offline' }
  /** What the account holds could not be read, though the server answered. */
  | { kind: 'unreadable' }
  | { kind: 'refused'; count: number };

export type SyncStatus =
  | { state: 'signed-out' }
  | { state: 'ready'; accountId: string; lastSyncedAt?: string; problem?: SyncProblem }
  /** Sync of the merged account is paused by the user. */
  | { state: 'paused'; accountId: string }
  /** The user said "not now" to the merge dialog: nothing is uploaded or downloaded until they resume. */
  | { state: 'declined'; accountId: string }
  | {
      state: 'needs-review';
      reason: SyncReviewReason;
      accountId: string;
      /** The account this workspace was last merged with, for the warning on `different-account`. */
      previousAccountName?: string;
    };

/** The three things a merge compares, in the order the dialog lists them. */
export const MERGE_KINDS = ['projects', 'connections', 'documents'] as const;
export type MergeKind = (typeof MERGE_KINDS)[number];

export interface MergeCounts {
  /** Local items the account does not have, uploaded as they are. */
  upload: number;
  /** Local items uploaded under a new name because the account has a different item with the same name. */
  renamedUpload: number;
  /** Items only the account has, downloaded. */
  download: number;
  /** Same item on both sides, and this device has the newer copy. */
  newerLocal: number;
  /** Same item on both sides, and the account has the newer (or an equal) copy. */
  newerCloud: number;
}

export interface MergeRename {
  kind: MergeKind;
  from: string;
  to: string;
}

/** Whether the master key on this device opens what the account holds. */
export type MergeKeyCheck = 'not-needed' | 'ok' | 'cloud-key-required';

export interface MergePlan {
  reason: SyncReviewReason;
  counts: Record<MergeKind, MergeCounts>;
  renames: MergeRename[];
  /** `.folders` / `.sort_orders` documents merged into the account's own copy instead of duplicated. */
  mergedFolderDocuments: number;
  keyCheck: MergeKeyCheck;
  previousAccountName?: string;
  /**
   * Another account that signs in here may already have a workspace on this machine (it shared the profile before
   * sign-in became optional). The dialog then offers to switch to it instead of merging this one into the account.
   */
  ownWorkspace?: boolean;
  /** Names of local documents kept locally because they exceed cloud sync size limits. */
  oversizedDocuments?: string[];
}

export type MergeResult = { applied: true } | { applied: false; keyRejected: true };
