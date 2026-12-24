import type { QueryMode } from '@host/shared/dialects/queryExecution';
import type { DialectQueryModeContribution } from '@host/renderer/dialects';

/** The `mongo` query mode. Running a query is refused by the worker until the shell syntax is read. */
export const mongoQueryModes: Partial<Record<QueryMode, DialectQueryModeContribution>> = {
  mongo: {
    label: 'MongoDB',
    description: 'MongoDB shell syntax',
    supportsParameters: false,
    monacoLanguage: 'mongo',
    monarchTokenizer: {
      tokenizer: {
        root: [
          [/\/\/.*$/, 'comment'],
          [/\/\*/, 'comment', '@comment'],
          [/"(?:[^"\\]|\\.)*"/, 'string'],
          [/'(?:[^'\\]|\\.)*'/, 'string'],
          [/\$[a-zA-Z]\w*/, 'keyword'],
          [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
          [/\b(?:true|false|null|undefined|new)\b/, 'keyword'],
          [/[a-zA-Z_]\w*/, 'identifier']
        ],
        comment: [
          [/\*\//, 'comment', '@pop'],
          [/[^*]+|\*/, 'comment']
        ]
      }
    },
    registerCompletion: () => ({
      completionProvider: { provideCompletionItems: () => ({ suggestions: [] }) },
      hoverProvider: { provideHover: () => null }
    }),
    formatTooltip: 'MongoDB queries are not auto-formatted',
    formatUnsupportedReason: 'MongoDB queries are not auto-formatted.',
    runLabels: {
      mainTitlePrefix: 'Run the MongoDB statement under the cursor',
      currentLabel: 'Run Current Statement',
      currentTitlePrefix: 'Run the MongoDB statement under the cursor',
      allLabel: 'Run All Statements',
      allTitlePrefix: 'Run all MongoDB statements'
    }
  }
};
