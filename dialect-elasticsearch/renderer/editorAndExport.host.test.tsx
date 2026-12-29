// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { QueryModeEditorProps } from '@host/renderer/dialects';
import { DslJsonEditor } from './DslJsonEditor';
import { elasticsearchResultsUi } from './results';

const editor = vi.fn();
vi.mock('@host/renderer/sqlEditor', () => ({
  SqlEditor: (props: QueryModeEditorProps) => {
    editor(props);
    return null;
  }
}));
afterEach(cleanup);

it('hands "run all" of the host to the editor, which binds Ctrl+Shift+Enter to it (ES-19)', async () => {
  const onRunAll = vi.fn();
  render(<DslJsonEditor value="" onChange={vi.fn()} theme="light" onRunAll={onRunAll} />);
  await waitFor(() => expect(editor).toHaveBeenCalledWith(expect.objectContaining({ onRunAll })));
});

it('leaves what the server keeps about a document out of a SQL script (ES-31)', () => {
  const kept = ['_id', '_index', '_score', '_seq_no', '_primary_term', '_routing', 'p.q'].filter(
    name => !elasticsearchResultsUi.insertScript.omitsField({ name, type: '', nullable: true })
  );
  expect(kept).toEqual(['_id', 'p.q']);
});
