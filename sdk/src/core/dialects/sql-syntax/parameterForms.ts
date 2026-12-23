import type { DialectId } from '@shared/types/connection.types';
import type { QueryMode } from '@host/shared/dialects/queryExecution';
import { dialectRules } from '@host/shared/dialects/registry';
import type { ParameterForm } from './types';
import { getSqlSyntaxCapabilities } from './registry';

/** The editor's query mode. */
export type ParameterMode = QueryMode;

/**
 * The placeholder forms a person may type for this dialect and mode: the single source for the
 * tokenizer, the bind-parameters popup and its hint.
 */
export function getParameterForms(
  dialect: DialectId,
  mode: ParameterMode = 'sql'
): readonly ParameterForm[] {
  if (mode !== 'sql' && dialectRules(dialect).parameterlessQueryModes?.includes(mode)) {
    return [];
  }
  const caps = getSqlSyntaxCapabilities(dialect);
  if (mode !== 'sql') return caps.queryModeParameterForms?.[mode] ?? caps.parameterForms;
  return caps.parameterForms;
}

const FORM_EXAMPLES: Record<ParameterForm, string> = {
  question: '?',
  'question-numbered': '?1',
  'question-named': '?name',
  'colon-named': ':name',
  'dollar-numbered': '$1',
  'dollar-named': '$name',
  'at-named': '@name'
};

export interface ParameterFormsHint {
  /** What a person may type, as it should read in the editor (`?`, `:name`, `$1`…). */
  accepted: string[];
  /** Why the forms that are not accepted are not, when someone is likely to try them. */
  notes: string[];
}

/**
 * The hint the popup shows: accepted forms plus a note for each commonly tried form that this
 * dialect or mode reads differently. Built from `getParameterForms`, so it cannot disagree with
 * the tokenizer.
 */
export function describeParameterForms(
  dialect: DialectId,
  mode: ParameterMode = 'sql'
): ParameterFormsHint {
  const forms = getParameterForms(dialect, mode);
  const has = (form: ParameterForm): boolean => forms.includes(form);
  const hasQuestion = has('question') || has('question-numbered') || has('question-named');
  const notes: string[] = [];

  if (!hasQuestion) {
    notes.push('? is read as an operator here, so it is never a parameter.');
  }
  if (!has('colon-named') && has('question-named')) {
    notes.push(
      ':name is not a parameter in this mode (a colon separates cluster and index): write ?name.'
    );
  }
  if (!has('at-named')) {
    notes.push('@name is a variable or a field here, not a parameter.');
  }

  return { accepted: forms.map(form => FORM_EXAMPLES[form]), notes };
}
