/** Which copy of a collection. */
export type FolderSide = 'darang' | 'folder';

export interface FolderChange {
  change: 'added' | 'changed' | 'moved' | 'removed';
  /** The request or folder by its names, from the top. */
  label: string;
  /** Only where files are written: its path in the folder. */
  file?: string;
}

/** Both sides changed the same thing since the last time. */
export interface FolderConflict {
  /** An item's id, or `COLLECTION_KEY`. */
  key: string;
  label: string;
  kind: 'changed' | 'deleted-in-darang' | 'deleted-in-folder';
  /** What of it differs, such as `request.url`. */
  places: string[];
  choice?: FolderSide;
}

/** A credential that is written out. `key` names it when the user confirms it. */
export interface FolderSecret {
  key: string;
  label: string;
  /** The folder or request it is in. */
  itemId?: string;
}

export type FolderDirection = 'write' | 'read';

/** Which side to keep, by the key of a conflict. */
export type FolderChoices = Record<string, FolderSide>;

/** What a write or a read would do. Nothing was changed yet. */
export type FolderPlan =
  | {
      kind: 'problems';
      /** Files that cannot be read, by name. Nothing is taken over. */
      problems: string[];
      problemCount: number;
    }
  | {
      kind: 'plan';
      planId: string;
      /** Of the collection, once this is done. */
      name: string;
      changes: FolderChange[];
      changeCount: number;
      conflicts: FolderConflict[];
      /** For a write, what stops it until each is confirmed. For a read, what comes along. */
      secrets: FolderSecret[];
      /** Files that are not Darang's. */
      leftAlone: string[];
      leftAloneCount: number;
      notes: string[];
      /** Changes of the side that is not written to, which the other one does not have yet. */
      pendingCount: number;
    };

export interface FolderPlanRequest {
  direction: FolderDirection;
  /** A linked collection, or a folder that was just picked. */
  source: { collectionId: string } | { pickId: string };
  /** The collection as it is on screen. Without one, the folder is opened as a new collection. */
  collection?: { name: string; content: string };
  choices: FolderChoices;
}

/** A folder the user picked. The window names it by `pickId`, never by a path. */
export interface FolderPick {
  pickId: string;
  path: string;
  holds: 'nothing' | 'collection' | 'other-files';
  /** A few of the other files. */
  examples: string[];
}

export interface FolderLink {
  collectionId: string;
  path: string;
}
