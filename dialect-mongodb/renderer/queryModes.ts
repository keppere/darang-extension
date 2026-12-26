import type { QueryMode } from '@host/shared/dialects/queryExecution';
import type {
  DialectQueryModeContribution,
  QueryModeDestructiveConfirmText,
  QueryModeExplainRequest
} from '@host/renderer/dialects';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { asksBeforeDangerous, isMongoReadOnly } from '@ext/dialect-mongodb/shared';
import { explainedQuery } from '@ext/dialect-mongodb/shared/explainOps';
import {
  assessMongoRisk,
  mongoRunQuestion,
  mongoRunRefusal
} from '@ext/dialect-mongodb/shared/mongoRisk';
import { parseMongoScript } from '@ext/dialect-mongodb/shared/mongoScript';
import { formatMongoText } from '@ext/dialect-mongodb/shared/mongoScript/formatMongoText';
import {
  statementAt,
  statementRanges
} from '@ext/dialect-mongodb/shared/mongoScript/statementRanges';
import { createMongoCompletionProviders } from './mongoCompletion';
import { mongoTokenizer } from './mongoTokenizer';

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length;
}

function offsetOf(text: string, lineNumber: number, column: number): number {
  const before = text.split('\n').slice(0, lineNumber - 1);
  return before.reduce((offset, line) => offset + line.length + 1, 0) + column - 1;
}

function blockOf(text: string, { start, end }: { start: number; end: number }) {
  return {
    raw: text.slice(start, end),
    startLine: lineOf(text, start),
    endLine: lineOf(text, end)
  };
}

/** Text with a mistake stays in one piece: the worker refuses it before anything runs, and says where the mistake is. */
function parseBlocks(text: string) {
  const parsed = parseMongoScript(text);
  if (parsed.ok) return parsed.statements.map(statement => blockOf(text, statement));
  return [blockOf(text, { start: 0, end: text.length })];
}

function confirmText(
  query: string,
  config?: ConnectionConfig,
  database?: string
): QueryModeDestructiveConfirmText | null {
  if (!asksBeforeDangerous(config)) return null;
  const question = mongoRunQuestion(query, database);
  if (!question) return null;
  const { commands, kinds, reasons, onlyReads } = question;
  return {
    title: kinds.length === 1 ? `Run ${kinds[0]}?` : `Run ${kinds.length} dangerous statements?`,
    productionTitle: 'Dangerous MongoDB Command on Production',
    scope: commands.join('\n'),
    body: reasons.join('\n'),
    ...(onlyReads ? { changesNothing: true } : {})
  };
}

async function showPlan({ text, connectionId, database }: QueryModeExplainRequest): Promise<void> {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const [statement, ...others] = parsed.statements;
  if (!statement) throw new Error('There is nothing to explain.');
  if (others.length > 0) throw new Error('Select one statement to explain.');
  if (!database) throw new Error('Choose the database of this query first.');
  const explained = explainedQuery(statement.command);
  if (!explained.ok) throw new Error(explained.reason);
  // It reaches the stores of the window, which this module must load without.
  const { openExplainTab } = await import('./explain/explainTabKind');
  openExplainTab({ connectionId, database }, explained.query);
}

/** The `mongo` query mode: mongosh syntax, read by our own parser. */
export const mongoQueryModes: Partial<Record<QueryMode, DialectQueryModeContribution>> = {
  mongo: {
    label: 'MongoDB',
    description: 'MongoDB shell syntax',
    supportsParameters: false,
    monacoLanguage: 'mongo',
    closesBrackets: true,
    monarchTokenizer: mongoTokenizer,
    registerCompletion: createMongoCompletionProviders,
    formatQuery: formatMongoText,
    formatLabel: 'Format',
    formatTooltip: 'Format the MongoDB statements',
    console: {
      parseBlocks,
      getBlockAtLine: (text, lineNumber, column = 1) => {
        const ranges = statementRanges(text);
        const range = statementAt(text, offsetOf(text, lineNumber, column), ranges);
        if (!range) return { text: '' };
        const { raw, startLine, endLine } = blockOf(text, range);
        return { text: raw, startLine, endLine };
      }
    },
    findProblem: text => {
      const parsed = parseMongoScript(text);
      return parsed.ok ? undefined : parsed.error;
    },
    assessRisk: query => ({ risk: assessMongoRisk(query) }),
    runRefusal: (query, config) => mongoRunRefusal(query, isMongoReadOnly(config)),
    destructiveConfirm: confirmText,
    explain: {
      label: 'Explain Statement',
      title: 'Show how the server would run the statement under the cursor, without running it',
      show: showPlan
    },
    runLabels: {
      mainTitlePrefix: 'Run the MongoDB statement under the cursor',
      currentLabel: 'Run Current Statement',
      currentTitlePrefix: 'Run the MongoDB statement under the cursor',
      allLabel: 'Run All Statements',
      allTitlePrefix: 'Run all MongoDB statements'
    }
  }
};
