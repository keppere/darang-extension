import type {
  HttpRequestTemplate,
  HttpScripts,
  HttpVariable
} from '@ext/http/shared/collection.types';
import { captureProblem } from '@ext/http/shared/checks/prepareChecks';
import { environmentSecretValues, type SecretValue } from '@ext/http/shared/environment';
import type { PreparedRequest } from '@ext/http/shared/prepareRequest';
import { withSpans, type MarkedText } from '@ext/http/shared/markedText';
import { longEnoughToHide } from '@ext/http/shared/checks/captureValues';
import { createSecretFinder, maskSecrets, type SecretFinder } from '@ext/http/shared/secretFinder';
import type { HttpCheckResult, HttpReply, HttpScriptReport } from '@ext/http/shared/send.types';
import type {
  ScriptBody,
  ScriptHeader,
  ScriptInput,
  ScriptOutcome,
  ScriptVariableChange
} from '@ext/http/shared/scripts/script.types';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import {
  changedRequest,
  visibleRequest,
  visibleVariables
} from '@ext/http/shared/scripts/scriptRequest';
import { isBlankScript } from '@ext/http/shared/scripts/scriptTexts';
import type { VariableScope } from '@ext/http/shared/variables';
import { NO_ROOM, type CapturedValues } from '../capturedValues';
import type { OpenEnvironment } from '../exchange';
import type { OutdatedValues } from '../run/outdatedValues';
import type { EngineClient } from '../engineClient';
import type { ScriptClient } from './scriptClient';

export interface ScriptDeps {
  client: Pick<ScriptClient, 'run'>;
  captured: Pick<CapturedValues, 'valuesOf' | 'keep' | 'remove'>;
  engine: Pick<EngineClient, 'call'>;
}

/** One send whose request has scripts. */
export interface ScriptedSend {
  scripts: HttpScripts;
  opened: OpenEnvironment | undefined;
  collectionVariables: readonly HttpVariable[];
  /** Of the request itself. */
  values?: readonly HttpVariable[];
  /** The request's name, to say later where a value is from. */
  name?: string;
  iteration?: number;
  row?: ReadonlyMap<string, string | undefined>;
  /** Secrets the environment does not hold, such as a token. One that comes later is added here. */
  moreSecrets: readonly SecretValue[];
  /** `false` for a send nobody watches: what its scripts set is gone with it. */
  keepsVariables: boolean;
  /** The variables, with those that scripts of this send set, and without those they removed (`undefined`). */
  scopeWith(own: ReadonlyMap<string, string | undefined>): VariableScope;
  /** Of the run it is sent in. */
  outdated?: OutdatedValues;
  signal: AbortSignal;
}

export interface ScriptedRequest {
  request: HttpRequestTemplate;
  scope: VariableScope;
}

/** `failure` says why the request is not sent. */
export type BeforeResult = ({ ok: true } & ScriptedRequest) | { ok: false; failure: string };

const failureText = (
  what: string,
  { message, line }: NonNullable<HttpScriptReport['failure']>
): string =>
  line === undefined ? `${what} failed: ${message}` : `${what} failed in line ${line}: ${message}`;

/** Runs the scripts of one send, keeps what they set, and says what became of them. */
export class SendScripts {
  readonly reports: HttpScriptReport[] = [];
  /**
   * Set by the scripts, where there is no environment to keep it with, nothing is to be kept, or the request has a value
   * of its own for it, which would come before a kept one.
   */
  private readonly own = new Map<string, string | undefined>();
  /**
   * Every value a script of this send could read or has set, and that is not for every server. They stay here when the
   * script removes the variable: it knows the value all the same.
   */
  private readonly known: SecretValue[] = [];
  /** Of what the script before the request could put in, whatever became of the variables. */
  private mayHold: string[] = [];
  private readonly secretNames: ReadonlySet<string>;

  constructor(
    private readonly send: ScriptedSend,
    private readonly deps: ScriptDeps
  ) {
    const secrets = send.opened?.environment.secrets ?? [];
    this.secretNames = new Set(secrets.map(({ name }) => name.trim()).filter(name => name !== ''));
  }

  /** The variables as they are now. */
  scope(): VariableScope {
    return this.send.scopeWith(this.own);
  }

  private learn(values: readonly SecretValue[]): void {
    // Without an environment, there is nothing that is not for every server.
    if (!this.send.opened) return;
    for (const { name, value } of values) {
      const isKnown = this.known.some(known => known.name === name && known.value === value);
      if (!isKnown) this.known.push({ name, value });
    }
  }

  /** Values to hide in what is sent and answered, though they may no longer be among the captured ones. */
  unsavedSecrets(): SecretValue[] {
    const { opened } = this.send;
    const captured = opened && this.deps.captured.valuesOf(opened.id);
    return longEnoughToHide([...this.known, ...this.outdatedValues()]).filter(
      ({ name, value }) => captured?.get(name) !== value
    );
  }

  private outdatedValues(): SecretValue[] {
    const { opened, outdated } = this.send;
    return (opened && outdated?.toHide(opened.id)) ?? [];
  }

  private finder(): SecretFinder {
    return createSecretFinder([
      ...this.neverRead(),
      ...longEnoughToHide([...this.known, ...this.outdatedValues()])
    ]);
  }

  /** What no script gets to see. */
  private neverRead(): SecretValue[] {
    const { opened, moreSecrets } = this.send;
    return [...(opened ? environmentSecretValues(opened.environment) : []), ...moreSecrets];
  }

  /** What the scripts get of the variables, and the names they get instead of a value. */
  private look(scope: VariableScope) {
    const { opened, collectionVariables, values = [], row } = this.send;
    if (opened) {
      const captured = [...this.deps.captured.valuesOf(opened.id)];
      this.learn(captured.map(([name, value]) => ({ name, value })));
    }
    const names = [
      'baseUrl',
      ...(row?.keys() ?? []),
      ...this.known.map(({ name }) => name),
      ...this.own.keys(),
      ...[...(opened?.environment.variables ?? []), ...collectionVariables, ...values]
        .filter(({ enabled, name }) => enabled !== false && name.trim() !== '')
        .map(({ name }) => name.trim())
    ];
    // A server can repeat a secret, and a capture then holds it under another name.
    const findSecrets = createSecretFinder(this.neverRead());
    return visibleVariables(names, scope, { names: this.secretNames, findSecrets });
  }

  private place() {
    const { row, iteration } = this.send;
    const values = row && [...row];
    return {
      iteration,
      row: values?.flatMap(([name, value]) => (value === undefined ? [] : [{ name, value }]))
    };
  }

  /** Keeps what a script set. Answers with the values, and notes what was not kept. */
  private keep(changes: readonly ScriptVariableChange[], notes: string[]): SecretValue[] {
    const { opened, collectionVariables, values, name: from, keepsVariables, outdated } = this.send;
    const isOwnValue = (name: string): boolean =>
      values?.some(value => value.enabled !== false && value.name.trim() === name) ?? false;
    const environment = opened?.environment;
    const kept: SecretValue[] = [];
    for (const change of changes) {
      // Without an environment, a value still serves the rest of this send.
      const place = { environment: environment ?? EMPTY_PLACE, collectionVariables, values };
      const problem = captureProblem(change.name, place);
      if (problem !== undefined) {
        notes.push(`${change.name} was not changed: ${problem}`);
        continue;
      }
      const name = change.name.trim();
      if (change.kind === 'remove') {
        if (opened && keepsVariables) {
          this.deps.captured.remove(opened.id, name);
          this.own.delete(name);
        } else {
          this.own.set(name, undefined);
        }
        continue;
      }
      const value = { name, value: change.value };
      if (opened && keepsVariables) {
        if (this.deps.captured.keep(opened.id, [value], from).length > 0) {
          notes.push(`${name} was not saved: ${NO_ROOM}`);
          continue;
        }
        outdated?.delete(opened.id, name);
        if (isOwnValue(name)) this.own.set(name, change.value);
      } else {
        this.own.set(name, change.value);
      }
      kept.push(value);
    }
    this.learn(kept);
    if (kept.length > 0 && !opened) {
      notes.push('Variables are kept for this request only. Choose an environment to keep them.');
    }
    return kept;
  }

  /** Runs a script and notes what it wrote. `take` gets what it changed, before anything of it is shown. */
  private async run(
    input: ScriptInput,
    take: (outcome: Extract<ScriptOutcome, { status: 'ok' }>, notes: string[]) => void
  ): Promise<{ outcome: ScriptOutcome; report: HttpScriptReport; hide(text: string): string }> {
    const outcome = await this.deps.client.run(input, this.send.signal);
    const notes: string[] = [];
    if (outcome.status === 'ok') take(outcome, notes);
    const find = this.finder();
    const hide = (text: string): string => maskSecrets(text, find);
    const report: HttpScriptReport = {
      phase: input.phase,
      logs: outcome.logs.map(({ level, text }) => ({ level, text: hide(text) })),
      notes: notes.map(hide)
    };
    if (outcome.status === 'failed') {
      report.failure = { message: hide(outcome.message), line: outcome.line };
    }
    this.reports.push(report);
    return { outcome, report, hide };
  }

  /** Runs the script before the request. One that fails stops it: what it was to do is not done. */
  async before(request: HttpRequestTemplate): Promise<BeforeResult> {
    const code = this.send.scripts.before?.text;
    const scope = this.scope();
    if (isBlankScript(code)) return { ok: true, request, scope };
    const variables = this.look(scope);
    const seen = visibleRequest(request, scope, new Set(variables.secretNames));
    const { outcome, report } = await this.run(
      { phase: 'before', code, request: seen.request, ...variables, ...this.place() },
      ({ variables: changes }, notes) => this.keep(changes, notes)
    );
    if (outcome.status === 'failed') {
      const failure = failureText('The script before the request', report.failure ?? outcome);
      return { ok: false, failure };
    }
    const { method, url, headers, body } = outcome.request;
    const isChanged = [method, url, body].some(Boolean) || headers.length > 0;
    // A variable it set can be in the request too.
    if (isChanged || outcome.variables.some(({ kind }) => kind === 'set')) {
      this.mayHold = [...new Set(this.known.map(({ name }) => name))];
    }
    return {
      ok: true,
      ...changedRequest({ request, scope: this.scope() }, code, seen, outcome.request)
    };
  }

  /**
   * Marks the captured values again in what is sent: a script gets them as plain text and can put them anywhere. The
   * names are of all it could read, since it can also write one in a way no search finds.
   */
  marked(prepared: PreparedRequest): { request: PreparedRequest; mayHold: string[] } {
    if (this.mayHold.length === 0) return { request: prepared, mayHold: [] };
    const find = this.finder();
    const mark = (text: MarkedText): MarkedText =>
      withSpans(text.text, [...text.secrets, ...find(text.text).secrets]);
    return {
      request: {
        ...prepared,
        url: mark(prepared.url),
        headers: prepared.headers.map(header => ({ ...header, value: mark(header.value) })),
        body: prepared.body?.map(piece =>
          piece.kind === 'text' ? { ...piece, content: mark(piece.content) } : piece
        )
      },
      mayHold: this.mayHold
    };
  }

  /** The text of a reply as it came, but for the environment's secrets. */
  private async readBody({ replyId, body }: HttpReply, find: SecretFinder): Promise<ScriptBody> {
    if (body.savedTo !== undefined) return { problem: 'The body went to a file.' };
    if (body.size === 0) return { text: '' };
    if (!body.isText) return { problem: 'The body is not text.' };
    if (body.problem) return { problem: 'The body did not come whole.' };
    const limit = SCRIPT_LIMITS.body;
    // No text has more characters than bytes, but one of fewer characters can have more bytes.
    if (body.size > limit * 4) return { problem: 'The body is too long for a script.' };
    const text = await this.deps.engine.call('read-text', { replyId });
    return text.length > limit
      ? { problem: 'The body is too long for a script.' }
      : { text: maskSecrets(text, find) };
  }

  /**
   * Runs the script after the reply. Its checks join those of the reply, and a script that fails is a failed check.
   * What it saves is hidden from then on, in this very reply too.
   */
  async after(
    { request, scope }: ScriptedRequest,
    reply: HttpReply,
    headers: readonly ScriptHeader[]
  ): Promise<HttpReply> {
    const code = this.send.scripts.after?.text;
    if (isBlankScript(code)) return reply;
    const find = createSecretFinder(this.neverRead());
    let kept: SecretValue[] = [];
    const variables = this.look(this.scope());
    const { outcome, report, hide } = await this.run(
      {
        phase: 'after',
        code,
        request: visibleRequest(request, scope, new Set(variables.secretNames)).request,
        reply: {
          status: reply.status,
          statusText: reply.statusText,
          headers: headers.map(({ name, value }) => ({
            name: maskSecrets(name, find),
            value: maskSecrets(value, find)
          })),
          body: await this.readBody(reply, find),
          timeMs: reply.timings.total
        },
        ...variables,
        ...this.place()
      },
      ({ variables: changes }, notes) => {
        kept = this.keep(changes, notes);
      }
    );
    const checks = outcome.checks.map(({ name, passed, message }, index): HttpCheckResult => ({
      id: `script-${index}`,
      subject: hide(name),
      isPassed: passed,
      problem: passed ? undefined : hide(message) || 'It is not so.'
    }));
    if (report.failure) {
      checks.push({
        id: 'script',
        subject: 'Script after the reply',
        isPassed: false,
        problem: failureText('It', report.failure)
      });
    }
    const checked =
      checks.length > 0 ? { ...reply, checks: [...(reply.checks ?? []), ...checks] } : reply;
    const secrets = longEnoughToHide(kept);
    return secrets.length > 0 && this.send.opened ? this.hidden(checked, secrets, hide) : checked;
  }

  /** The reply with values that a script took from it hidden, as captured ones are. */
  private async hidden(
    reply: HttpReply,
    secrets: readonly SecretValue[],
    hide: (text: string) => string
  ): Promise<HttpReply> {
    const { replyId, body } = reply;
    const hideAll = <T extends { value: string }>(headers: readonly T[]): T[] =>
      headers.map(header => ({ ...header, value: hide(header.value) }));
    const firstPart =
      body.firstPart && (await this.deps.engine.call('hide-in-body', { replyId, secrets }));
    // What was written before knew less.
    for (const report of this.reports) {
      report.logs = report.logs.map(log => ({ ...log, text: hide(log.text) }));
      report.notes = report.notes.map(hide);
    }
    const { problem } = body;
    return {
      ...reply,
      statusText: hide(reply.statusText),
      headers: hideAll(reply.headers),
      hops: reply.hops.map(hop => ({ ...hop, url: hide(hop.url), headers: hideAll(hop.headers) })),
      checks: reply.checks?.map(check => ({
        ...check,
        demand: check.demand && hide(check.demand),
        actual: check.actual && hide(check.actual),
        problem: check.problem && hide(check.problem)
      })),
      body: {
        ...body,
        firstPart,
        problem:
          problem?.kind === 'incomplete' ? { ...problem, message: hide(problem.message) } : problem
      }
    };
  }
}

const EMPTY_PLACE = { baseUrl: '', variables: [], secrets: [] };
