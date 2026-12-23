export const NOTE_COLOR_IDS = [
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red'
] as const;

export type NoteColorId = (typeof NOTE_COLOR_IDS)[number];

const NOTE_COLOR_ID_SET: ReadonlySet<string> = new Set(NOTE_COLOR_IDS);

export function isNoteColorId(value: unknown): value is NoteColorId {
  return typeof value === 'string' && NOTE_COLOR_ID_SET.has(value);
}

export interface ProseMirrorMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface ProseMirrorNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: ProseMirrorNode[];
  marks?: ProseMirrorMark[];
  text?: string;
}

export interface ProseMirrorDoc {
  type: 'doc';
  content: ProseMirrorNode[];
}

export interface NotebookDocumentV2 {
  version: 2;
  title: string;
  doc: ProseMirrorDoc;
  createdAt: string;
  updatedAt: string;
}

export interface LegacyNotebookCellV1 {
  id?: string;
  type: string;
  source?: string;
  content?: string;
}

export interface LegacyNotebookDocumentV1 {
  version?: 1;
  title?: string;
  metadata?: {
    title?: string;
    createdAt?: string;
    updatedAt?: string;
  };
  cells: LegacyNotebookCellV1[];
}

export type NotebookDocument = NotebookDocumentV2;
