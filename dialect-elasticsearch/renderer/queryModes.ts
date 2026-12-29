import { lazy } from 'react';
import type { QueryMode } from '@host/shared/dialects/queryExecution';
import type { DialectQueryModeContribution } from '@host/renderer/dialects';
import { ESQL_TOKENIZER, ES_DSL_TOKENIZER } from './tokenizers';
import { createEsqlCompletionProvider, createEsqlHoverProvider } from './completion/esqlCompletion';
import { createDslCompletionProvider, createDslHoverProvider } from './completion/dslCompletion';
import {
  consoleBlockAtLine,
  splitConsoleBlocks
} from '@ext/dialect-elasticsearch/shared/consoleRequest';
import { formatDslText } from './dslFormat';
import { assessDslRisk, changesIndexList } from './dslRisk';
import { getDslDestructiveConfirmText } from './dslConfirm';
import { nextDslPage } from './dslPaging';
import { modifyDslSort } from './dslSort';

const LazyDslJsonEditor = lazy(() =>
  import('./DslJsonEditor').then(m => ({ default: m.DslJsonEditor }))
);

const LazyDslTranslationView = lazy(() =>
  import('./DslTranslationView').then(m => ({ default: m.DslTranslationView }))
);

export const elasticsearchQueryModes: Partial<Record<QueryMode, DialectQueryModeContribution>> = {
  esql: {
    label: 'ES|QL',
    description: 'ES|QL piped query language mode',
    supportsParameters: true,
    supportsTargetIndex: false,
    monacoLanguage: 'esql',
    monarchTokenizer: ESQL_TOKENIZER,
    registerCompletion: ({ monaco, getSchema, connectionId, database, loadColumns }) => ({
      completionProvider: createEsqlCompletionProvider(
        getSchema,
        connectionId,
        database,
        monaco,
        loadColumns
      ),
      hoverProvider: createEsqlHoverProvider(getSchema, connectionId, database)
    }),
    formatTooltip: 'Formatting is not supported for ES|QL',
    formatUnsupportedReason: 'ES|QL is not formatted.',
    runLabels: {
      mainTitlePrefix: 'Run ES|QL query',
      currentLabel: 'Run ES|QL Query',
      currentTitlePrefix: 'Run ES|QL query',
      allLabel: 'Run All Queries',
      allTitlePrefix: 'Run all queries in the editor'
    }
  },
  dsl: {
    label: 'DSL',
    description: 'Query DSL / DevTools console mode',
    supportsParameters: false,
    supportsTargetIndex: true,
    monacoLanguage: 'es-dsl',
    monarchTokenizer: ES_DSL_TOKENIZER,
    registerCompletion: ({ monaco, getSchema, connectionId, database, loadColumns }) => ({
      completionProvider: createDslCompletionProvider(
        getSchema,
        connectionId,
        database,
        monaco,
        loadColumns
      ),
      hoverProvider: createDslHoverProvider(getSchema, connectionId, database)
    }),
    formatQuery: formatDslText,
    formatLabel: 'Format',
    formatTooltip: 'Format Query DSL / DevTools console blocks',
    console: {
      parseBlocks: splitConsoleBlocks,
      getBlockAtLine: consoleBlockAtLine
    },
    assessRisk: assessDslRisk,
    changesSchema: changesIndexList,
    destructiveConfirm: getDslDestructiveConfirmText,
    modifySort: modifyDslSort,
    nextPage: nextDslPage,
    nonReadSortError:
      'Database sort is only available for _search queries — this result came from a non-search DSL request.',
    browseQuery: limit => JSON.stringify({ query: { match_all: {} }, size: limit }, null, 2),
    runLabels: {
      mainTitlePrefix: 'Run DSL block',
      currentLabel: 'Run Current Block',
      currentTitlePrefix: 'Run DSL block under cursor',
      allLabel: 'Run All Blocks',
      allTitlePrefix: 'Run all DSL blocks'
    },
    Editor: LazyDslJsonEditor,
    TranslationView: LazyDslTranslationView
  }
};
