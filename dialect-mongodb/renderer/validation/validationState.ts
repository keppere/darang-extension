// ──────────────────────────────────────────────
// validationState.ts: validation rules as they are edited, and as what a save sends.
// ──────────────────────────────────────────────

import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import type { MongoScriptProblem } from '@ext/dialect-mongodb/shared/mongoScript';
import { prettyShellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import {
  normalRules,
  sameRules,
  validatorRefusal,
  type MongoValidationRules
} from '@ext/dialect-mongodb/shared/validationOps';

export interface ValidationDraft {
  /** The rules the draft started from. A save goes through only while they are still there. */
  readonly loaded: MongoValidationRules;
  /** In shell syntax; blank for no rules. */
  readonly text: string;
  readonly level: MongoValidationRules['level'];
  readonly action: MongoValidationRules['action'];
}

export function rulesText({ validatorEjson }: MongoValidationRules): string {
  return validatorEjson === undefined ? '' : prettyShellText(readEjsonObject(validatorEjson));
}

export function draftOf(rules: MongoValidationRules): ValidationDraft {
  const { level, action } = rules;
  return { loaded: rules, text: rulesText(rules), level, action };
}

export type DraftReading =
  | { readonly ok: true; readonly rules: MongoValidationRules }
  | { readonly ok: false; readonly problem: MongoScriptProblem }
  | { readonly ok: false; readonly refusal: string };

export function readDraft({ loaded, text, level, action }: ValidationDraft): DraftReading {
  // Text nobody touched stands for the rules as they are, even if this reader would not take them.
  if (text === rulesText(loaded)) {
    return { ok: true, rules: normalRules({ ...loaded, level, action }) };
  }
  const result = readObjectText(text);
  if (!result.ok) return { ok: false, problem: result.problem };
  if (!result.object) return { ok: true, rules: normalRules({ level, action }) };
  const validatorEjson = writeEjson(result.object);
  const refusal =
    validatorEjson === loaded.validatorEjson ? undefined : validatorRefusal(result.object);
  if (refusal) return { ok: false, refusal };
  return { ok: true, rules: normalRules({ validatorEjson, level, action }) };
}

/** Whether closing the tab would lose something. */
export function isDraftChanged(draft: ValidationDraft): boolean {
  const reading = readDraft(draft);
  return !reading.ok || !sameRules(reading.rules, draft.loaded);
}
