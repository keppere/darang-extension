// What goes into the process that runs scripts and what comes out of it: plain data, both ways.

export interface ScriptHeader {
  name: string;
  value: string;
}

export interface ScriptVariable {
  name: string;
  value: string;
}

/** The text of a body, or a sentence that says why there is none to read. */
export type ScriptBody = { text: string } | { problem: string };

/** A request as the script may see it. What it holds is given to someone else's code: no secret belongs in it. */
export interface ScriptRequest {
  method: string;
  url: string;
  headers: ScriptHeader[];
  body?: ScriptBody;
}

export interface ScriptReply {
  status: number;
  statusText: string;
  headers: ScriptHeader[];
  body: ScriptBody;
  timeMs: number;
}

interface ScriptInputBase {
  code: string;
  request: ScriptRequest;
  variables: ScriptVariable[];
  /** Secrets are named and never given, so that reading one can say why it fails. */
  secretNames: string[];
  /** In a run: which iteration this is, from 1, and the row it takes its values from. */
  iteration?: number;
  row?: ScriptVariable[];
}

/** `before` a request is sent, or `after` its reply came. */
export type ScriptInput = ScriptInputBase &
  ({ phase: 'before' } | { phase: 'after'; reply: ScriptReply });

export type ScriptPhase = ScriptInput['phase'];

export type ScriptVariableChange =
  { kind: 'set'; name: string; value: string } | { kind: 'remove'; name: string };

/** `set` replaces every header of that name, whatever its case. */
export type ScriptHeaderChange = ScriptVariableChange;

/** Only what the script changed. The rest of the request stays as main has it, with what it knows of its secrets. */
export interface ScriptRequestChanges {
  method?: string;
  url?: string;
  /** One per name at most. */
  headers: ScriptHeaderChange[];
  body?: { kind: 'text'; text: string } | { kind: 'none' };
}

export interface ScriptCheck {
  name: string;
  passed: boolean;
  /** Why it did not pass; empty when the script gave no reason. */
  message: string;
}

export const SCRIPT_LOG_LEVELS = ['log', 'info', 'warn', 'error'] as const;

export interface ScriptLog {
  level: (typeof SCRIPT_LOG_LEVELS)[number];
  text: string;
}

/** What it checked and logged is there however it ended. What it changed counts only when it ended well. */
interface ScriptRecord {
  /** Always empty before a request. */
  checks: ScriptCheck[];
  logs: ScriptLog[];
}

export type ScriptOutcome = ScriptRecord &
  (
    | {
        status: 'ok';
        /** One per name at most. */
        variables: ScriptVariableChange[];
        /** Always empty after a reply. */
        request: ScriptRequestChanges;
      }
    | {
        status: 'failed';
        message: string;
        /** In the user's script, from 1. Absent when it is not known, as for one that ran too long. */
        line?: number;
      }
  );

export type ScriptFailure = Extract<ScriptOutcome, { status: 'failed' }>;

export type ScriptProcessMessage = { type: 'ready' } | { type: 'outcome'; outcome: ScriptOutcome };
