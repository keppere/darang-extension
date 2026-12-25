// ──────────────────────────────────────────────
// mongoRisk.ts: the guard's verdict on a text, for the window: what to ask before a run, and how risky it is.
// ──────────────────────────────────────────────

import { guardMongoCommand } from './mongoGuard';
import {
  formatMongoCommand,
  parseMongoScript,
  scriptProblemText,
  type MongoCommand
} from './mongoScript';
import { redactMongoQuery } from './mongoRedactor';

export type MongoRisk = 'read' | 'write' | 'destructive';

export function assessMongoRisk(text: string): MongoRisk {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) return 'destructive';
  const verdicts = parsed.statements.map(({ command }) => guardMongoCommand(command));
  if (verdicts.some(verdict => verdict.confirm.length > 0)) return 'destructive';
  return verdicts.some(verdict => verdict.access === 'write') ? 'write' : 'read';
}

export interface MongoRunQuestion {
  /** The commands that need a yes, as text without credentials. */
  readonly commands: readonly string[];
  readonly kinds: readonly MongoCommand['kind'][];
  readonly reasons: readonly string[];
  /** None of the commands in question changes anything. */
  readonly onlyReads: boolean;
}

const SHOWN_LENGTH = 300;

/** Why this text does not run on the connection, whatever the user says; the worker refuses it for the same reasons. */
export function mongoRunRefusal(text: string, isReadOnly: boolean): string | undefined {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) return scriptProblemText(parsed.error);
  const verdicts = parsed.statements.map(({ command }) => guardMongoCommand(command));
  const refusal = verdicts.find(verdict => verdict.refusal)?.refusal;
  if (refusal || !isReadOnly) return refusal;
  return verdicts.find(verdict => verdict.readOnlyRefusal)?.readOnlyRefusal;
}

/** What must be confirmed before this text runs in `database`; undefined when nothing must. */
export function mongoRunQuestion(text: string, database?: string): MongoRunQuestion | undefined {
  const parsed = parseMongoScript(text);
  // The worker refuses it and says where the mistake is.
  if (!parsed.ok) return undefined;
  const asked = parsed.statements
    .map(({ command }) => {
      const { access, confirm: reasons } = guardMongoCommand(command, database);
      return { command, access, reasons };
    })
    .filter(({ reasons }) => reasons.length > 0);
  if (asked.length === 0) return undefined;
  return {
    commands: asked.map(({ command }) => shortText(redactMongoQuery(formatMongoCommand(command)))),
    kinds: asked.map(({ command }) => command.kind),
    reasons: [...new Set(asked.flatMap(({ reasons }) => reasons))],
    onlyReads: asked.every(({ access }) => access === 'read')
  };
}

function shortText(text: string): string {
  return text.length > SHOWN_LENGTH ? `${text.slice(0, SHOWN_LENGTH)}…` : text;
}
