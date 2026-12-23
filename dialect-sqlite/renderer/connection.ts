import { FileBox, LockKeyhole, Puzzle, SlidersHorizontal } from 'lucide-react';
import { manifest } from '@ext/dialect-sqlite/manifest';
import type { DialectConnectionUi } from '@host/renderer/dialects';
import {
  extensionsSummary,
  openModeSummary,
  pragmasSummary,
  SqliteExtensionsSection,
  SqliteFileSection,
  SqliteOpenModeSection,
  SqlitePragmasSection
} from './sections';

export const sqliteConnectionUi: DialectConnectionUi = {
  meta: {
    label: manifest.label,
    blurb: 'Local file',
    primaryLabel: 'Save and open'
  },
  sections: [
    { id: 'file', label: 'File', icon: FileBox, Component: SqliteFileSection },
    {
      id: 'open',
      label: 'Open mode',
      icon: LockKeyhole,
      Component: SqliteOpenModeSection,
      summary: openModeSummary
    },
    {
      id: 'pragmas',
      label: 'Pragmas',
      icon: SlidersHorizontal,
      Component: SqlitePragmasSection,
      summary: pragmasSummary
    },
    {
      id: 'extensions',
      label: 'Extensions',
      icon: Puzzle,
      Component: SqliteExtensionsSection,
      summary: extensionsSummary
    }
  ],
  suggestName: draft => {
    if (draft.filePath === ':memory:') return 'In-memory SQLite';
    const base = draft.filePath?.split(/[\\/]/).pop();
    return base || 'New SQLite connection';
  }
};
