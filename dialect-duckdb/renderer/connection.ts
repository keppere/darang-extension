import { FileBox, SlidersHorizontal } from 'lucide-react';
import { manifest } from '@ext/dialect-duckdb/manifest';
import type { DialectConnectionUi } from '@host/renderer/dialects';
import { DuckdbFileSection, DuckdbOptionsSection, duckdbOptionsSummary } from './duckdbSections';

export const duckdbConnectionUi: DialectConnectionUi = {
  meta: {
    label: manifest.label,
    blurb: 'Local file',
    primaryLabel: 'Save and open'
  },
  sections: [
    { id: 'file', label: 'File', icon: FileBox, Component: DuckdbFileSection },
    {
      id: 'options',
      label: 'Options',
      icon: SlidersHorizontal,
      Component: DuckdbOptionsSection,
      summary: duckdbOptionsSummary
    }
  ],
  suggestName: draft => {
    if (draft.filePath === ':memory:') return 'In-memory DuckDB';
    const base = draft.filePath?.split(/[\\/]/).pop();
    return base || 'New DuckDB connection';
  }
};
