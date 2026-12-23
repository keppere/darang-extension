import { describe, expect, it } from 'vitest';
import { validateAction } from '@shared/ai/actionCatalog';
import {
  MAX_CONTEXT_NOTEBOOK_CHARS,
  notebookActionCatalog,
  notebookPromptTool
} from '@ext/notebook/shared/ai';

describe('notebook shared AI contract', () => {
  it('assigns destructive risk tier and approval reasons to destructive actions', () => {
    expect(notebookActionCatalog.create_notebook.riskTier).toBe('safe');
    expect(notebookActionCatalog.append_notebook_markdown.riskTier).toBe('safe');
    expect(notebookActionCatalog.create_notebook_subpage.riskTier).toBe('safe');
    expect(notebookActionCatalog.insert_notebook_page_link.riskTier).toBe('safe');

    expect(notebookActionCatalog.edit_notebook_markdown.riskTier).toBe('write');
    expect(notebookActionCatalog.edit_notebook_markdown.approvalReason).toBeTruthy();

    expect(notebookActionCatalog.replace_notebook_markdown.riskTier).toBe('destructive');
    expect(notebookActionCatalog.replace_notebook_markdown.approvalReason).toBeTruthy();

    expect(notebookActionCatalog.clear_notebook.riskTier).toBe('destructive');
    expect(notebookActionCatalog.clear_notebook.approvalReason).toBeTruthy();
  });

  it('validates edit_notebook_markdown payloads strictly', () => {
    const check = (raw: Record<string, unknown> & { type: string }) => validateAction(raw);

    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ section: 'Summary', mode: 'replace', markdown: 'Hello' }]
      })
    ).toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ section: 'Old', mode: 'delete' }]
      })
    ).toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ find: 'old', replace: 'new', replaceAll: true }]
      })
    ).toEqual([]);

    expect(check({ type: 'edit_notebook_markdown', edits: [] })).not.toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ section: 'S', find: 'f', replace: 'r' }]
      })
    ).not.toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ section: '   ', mode: 'delete' }]
      })
    ).not.toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ section: 'Summary', mode: 'replace' }]
      })
    ).not.toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ section: 'Summary', mode: 'invalid', markdown: 'x' }]
      })
    ).not.toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{ find: '', replace: 'x' }]
      })
    ).not.toEqual([]);
    expect(
      check({
        type: 'edit_notebook_markdown',
        edits: [{}]
      })
    ).not.toEqual([]);
  });

  it('lists every catalog action cleanly in describeActions', () => {
    const desc = notebookPromptTool.describeActions();
    const describedTypes: string[] = [];
    const bulletRe = /^- [^{\n]*\{\s*"type":\s*"([a-z_]+)"/gm;
    let match: RegExpExecArray | null;
    while ((match = bulletRe.exec(desc)) !== null) {
      describedTypes.push(match[1]);
    }
    expect(describedTypes.sort()).toEqual(Object.keys(notebookActionCatalog).sort());
  });

  it('builds context lines with a 12,000 char budget and informative truncation', () => {
    expect(
      notebookPromptTool.buildContextLines?.({
        activeTab: { documentKind: 'query', documentContent: 'SELECT 1;' }
      })
    ).toEqual([]);
    expect(
      notebookPromptTool.buildContextLines?.({
        activeTab: { documentKind: 'notebook', documentContent: undefined }
      })
    ).toEqual([]);
    expect(
      notebookPromptTool.buildContextLines?.({
        activeTab: { documentKind: 'notebook', documentContent: '   \n ' }
      })
    ).toEqual(['Notebook markdown: (empty)']);

    const exact = 'a'.repeat(MAX_CONTEXT_NOTEBOOK_CHARS);
    expect(
      notebookPromptTool.buildContextLines?.({
        activeTab: { documentKind: 'notebook', documentContent: exact }
      })
    ).toEqual([`Notebook markdown:\n${exact}`]);

    const over = `${'b'.repeat(MAX_CONTEXT_NOTEBOOK_CHARS)}TAIL`;
    const lines = notebookPromptTool.buildContextLines?.({
      activeTab: { documentKind: 'notebook', documentContent: over }
    });
    expect(lines).toHaveLength(1);
    expect(lines?.[0]).toContain('… (truncated, 4 more chars)');
  });
});
