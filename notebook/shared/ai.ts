import type { LiteSchema } from '@shared/ai/jsonSchemaLite';
import type {
  ExtensionAIPromptTool,
  ExtensionActionSpec,
  ExtensionAiContribution
} from '@host/shared/ai';

export type NotebookSectionEditMode = 'replace' | 'append' | 'delete';

export type AINotebookEdit =
  | {
      section: string;
      mode?: NotebookSectionEditMode;
      markdown?: string;
    }
  | {
      find: string;
      replace: string;
      replaceAll?: boolean;
    };

export type NotebookAction =
  | { type: 'create_notebook'; title: string; markdown?: string }
  | { type: 'append_notebook_markdown'; tabId?: string; markdown: string }
  | { type: 'replace_notebook_markdown'; tabId?: string; title?: string; markdown: string }
  | { type: 'edit_notebook_markdown'; tabId?: string; edits: AINotebookEdit[] }
  | { type: 'clear_notebook'; tabId?: string }
  | {
      type: 'create_notebook_subpage';
      parentTabId?: string;
      title: string;
      markdown?: string;
      open?: boolean;
    }
  | {
      type: 'insert_notebook_page_link';
      tabId?: string;
      targetPageId: string;
      section?: string;
    };

declare module '@shared/types/ai.types' {
  interface ExtensionAppActionMap {
    notebook: NotebookAction;
  }
}

const str: LiteSchema = { type: 'string' };
const text: LiteSchema = { type: 'string', minLength: 1 };
const bool: LiteSchema = { type: 'boolean' };
const obj = (properties: Record<string, LiteSchema>, required: string[] = []): LiteSchema => ({
  type: 'object',
  properties,
  required
});

const VALID_SECTION_MODES: ReadonlySet<string> = new Set(['replace', 'append', 'delete']);

function validateNotebookEdits(rawEdits: unknown): string[] {
  if (!Array.isArray(rawEdits)) {
    return ['edits: must be an array'];
  }
  const errors: string[] = [];
  for (let i = 0; i < rawEdits.length; i += 1) {
    const raw = rawEdits[i];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      errors.push(`edits[${i}]: must be an object`);
      continue;
    }
    const edit = raw as Record<string, unknown>;
    const hasSection = 'section' in edit;
    const hasFind = 'find' in edit;
    if (hasSection && hasFind) {
      errors.push(`edits[${i}]: cannot specify both "section" and "find"`);
      continue;
    }
    if (hasSection) {
      if (typeof edit.section !== 'string' || edit.section.trim().length === 0) {
        errors.push(`edits[${i}].section: must be a non-empty string`);
      }
      if (
        edit.mode !== undefined &&
        (typeof edit.mode !== 'string' || !VALID_SECTION_MODES.has(edit.mode))
      ) {
        errors.push(`edits[${i}].mode: must be "replace", "append", or "delete"`);
      }
      const mode = (edit.mode as NotebookSectionEditMode | undefined) ?? 'replace';
      if (mode !== 'delete' && typeof edit.markdown !== 'string') {
        errors.push(`edits[${i}].markdown: required for "${mode}" section edits`);
      }
      if (mode === 'delete' && edit.markdown !== undefined && typeof edit.markdown !== 'string') {
        errors.push(`edits[${i}].markdown: must be a string`);
      }
      continue;
    }
    if (hasFind) {
      if (typeof edit.find !== 'string' || edit.find.length === 0) {
        errors.push(`edits[${i}].find: must be a non-empty string`);
      }
      if (typeof edit.replace !== 'string') {
        errors.push(`edits[${i}].replace: must be a string`);
      }
      if (edit.replaceAll !== undefined && typeof edit.replaceAll !== 'boolean') {
        errors.push(`edits[${i}].replaceAll: must be a boolean`);
      }
      continue;
    }
    errors.push(`edits[${i}]: must specify either "section" or "find"`);
  }
  return errors;
}

export const notebookActionCatalog: Record<
  NotebookAction['type'],
  ExtensionActionSpec<'notebook'>
> = {
  create_notebook: {
    domain: 'notebook',
    params: obj({ title: text, markdown: str }, ['title']),
    riskTier: 'safe'
  },
  append_notebook_markdown: {
    domain: 'notebook',
    params: obj({ tabId: str, markdown: text }, ['markdown']),
    riskTier: 'safe'
  },
  replace_notebook_markdown: {
    domain: 'notebook',
    params: obj({ tabId: str, title: text, markdown: str }, ['markdown']),
    riskTier: 'destructive',
    approvalReason: 'Replaces all existing content in the notebook.'
  },
  edit_notebook_markdown: {
    domain: 'notebook',
    params: obj(
      {
        tabId: str,
        edits: { type: 'array', minItems: 1, items: { type: 'object' } }
      },
      ['edits']
    ),
    check: action => validateNotebookEdits(action.edits),
    riskTier: 'write',
    approvalReason: 'This edits existing content in the notebook.'
  },
  clear_notebook: {
    domain: 'notebook',
    params: obj({ tabId: str }),
    riskTier: 'destructive',
    approvalReason: 'Clears all content in the notebook.'
  },
  create_notebook_subpage: {
    domain: 'notebook',
    params: obj({ parentTabId: str, title: text, markdown: str, open: bool }, ['title']),
    riskTier: 'safe'
  },
  insert_notebook_page_link: {
    domain: 'notebook',
    params: obj({ tabId: str, targetPageId: text, section: str }, ['targetPageId']),
    riskTier: 'safe'
  }
};

export const notebookAiDomain = {
  id: 'notebook',
  label: 'Notebooks',
  description: 'Create, read, edit, clear, and link Markdown notebooks and subpages.'
} as const;

/** Max chars of a notebook's markdown shown in the context dump. */
export const MAX_CONTEXT_NOTEBOOK_CHARS = 12_000;

function truncateNotebookContext(textValue: string, max: number): string {
  if (textValue.length <= max) return textValue;
  const remaining = textValue.length - max;
  return `${textValue.slice(0, max)}… (truncated, ${remaining} more chars)`;
}

export interface NotebookPromptContext {
  readonly activeTab?: {
    readonly documentKind?: string;
    readonly documentContent?: string;
  };
}

/** Notebook mode: Notion-style Markdown notes (no SQL execution cells). */
export const notebookPromptTool: ExtensionAIPromptTool<NotebookPromptContext, 'notebook'> = {
  name: 'notebook',
  domain: 'notebook',

  describeActions: () =>
    `- Create a notebook: { "type": "create_notebook", "title": "<title>", "markdown": "<optional markdown>" }\n` +
    `- Append markdown: { "type": "append_notebook_markdown", "tabId": "<optional>", "markdown": "<markdown>" }\n` +
    `- Replace all markdown: { "type": "replace_notebook_markdown", "tabId": "<optional>", "title": "<optional>", "markdown": "<markdown>" }\n` +
    `- Edit sections or text: { "type": "edit_notebook_markdown", "tabId": "<optional>", "edits": [{ "section": "<heading>", "mode": "replace|append|delete", "markdown": "<md>" } | { "find": "<text>", "replace": "<text>", "replaceAll": false }] }\n` +
    `- Clear a notebook: { "type": "clear_notebook", "tabId": "<optional>" }\n` +
    `- Create a cloud subpage: { "type": "create_notebook_subpage", "parentTabId": "<optional>", "title": "<title>", "markdown": "<optional>", "open": false }\n` +
    `- Link an existing cloud notebook: { "type": "insert_notebook_page_link", "tabId": "<optional>", "targetPageId": "<cloud-doc-id>", "section": "<optional heading>" }\n` +
    `Notebooks are Markdown notes (no executable query cells); put SQL examples in \`\`\`sql fenced code blocks. Omit tabId/parentTabId to target the active notebook. Subpages/links require cloud notebooks.\n`,

  buildContextLines: appContext => {
    if (appContext.activeTab?.documentKind !== 'notebook') return [];
    const markdown = appContext.activeTab.documentContent;
    if (markdown === undefined) return [];
    if (markdown.trim().length === 0) return ['Notebook markdown: (empty)'];
    return [`Notebook markdown:\n${truncateNotebookContext(markdown, MAX_CONTEXT_NOTEBOOK_CHARS)}`];
  }
};

export const notebookAiContribution: ExtensionAiContribution<
  NotebookPromptContext,
  'notebook',
  NotebookAction['type']
> = {
  domain: notebookAiDomain,
  actions: notebookActionCatalog,
  promptTool: notebookPromptTool
};
