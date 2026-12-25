import type {
  HttpRequestTemplate,
  HttpScripts,
  HttpVariable
} from '@ext/http/shared/collection.types';
import { captureProblem } from '@ext/http/shared/checks/prepareChecks';
import { environmentSecretValues, type SecretValue } from '@ext/http/shared/environment';
import type { PreparedRequest } from '@ext/http/shared/prepareRequest';
import { withSpans, type MarkedText } from '@ext/http/shared/markedText';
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
import type { EngineClient } from '../engineClient';
import type { ScriptClient } from './scriptClient';

export interface ScriptDeps {
  client: Pick<ScriptClient, 'run'>;
  captured: Pick<CapturedValues, 'secretsOf' | 'keep' | 'remove'>;
  engine: Pick<EngineClient, 'call'>;
}

/** One send whose request has scripts. */
export interface ScriptedSend {
  scripts: HttpScripts;
  opened: OpenEnvironment | undefined;
  collectionVariables: readonly HttpVariable[];
  /** The request's name, to say later where a value is from. */
  name?: string;
  iteration?: number;
  row?: ReadonlyMap<string, string | undefined>;
  /** Secrets the environment does not hold, such as a token. One that comes later is added here. */
  moreSecrets: readonly SecretValue[];
  /** `false` for a send nobody watches: what its scripts set is gone with it. */
  keepsVariables: boolean;
  /** The variables, with those that scripts of this send set. */
  scopeWith(own: ReadonlyMap<string, string>): VariableScope;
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
  /** Set by the scripts, where there is no environment to keep it with or nothing is to be kept. */
  private readonly own = new Map<string, string>();
  private readonly secretNames: ReadonlySet<string>;
  private hasChangedRequest = false;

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

  /** What a script could read and that is not for every server. Without an environment, there is nothing like it. */
  private readable(): SecretValue[] {
    const { opened } = this.send;
    if (!opened) return [];
    return [...this.deps.captured.secretsOf(opened.id), ...this.unsavedSecrets()];
  }

  /** Values of the scripts that are kept nowhere else, and are to be hidden all the same. */
  unsavedSecrets(): SecretValue[] {
    return this.send.opened ? [...this.own].map(([name, value]) => ({ name, value })) : [];
  }

  private finder(): SecretFinder {
    return createSecretFinder([...this.neverRead(), ...this.readable()]);
  }

  /** What no script gets to see. */
  private neverRead(): SecretValue[] {
    const { opened, moreSecrets } = this.send;
    return [...(opened ? environmentSecretValues(opened.environment) : []), ...moreSecrets];
  }

  private inputBase(code: string, scope: VariableScope) {
    const { opened, collectionVariables, row, iteration } = this.send;
    const names = [
      'baseUrl',
      ...(row?.keys() ?? []),
      ...this.readable().map(({ name }) => name),
      ...this.own.keys(),
      ...[...(opened?.environment.variables ?? []), ...collectionVariables]
        .filter(({ enabled, name }) => enabled !== false && name.trim() !== '')
        .map(({ name }) => name.trim())
    ];
    return {
      code,
      ...visibleVariables(names, scope, this.secretNames),
      iteration,
      row:
        row && [...row].flatMap(([name, value]) => (value === undefined ? [] : [{ name, value }]))
    };
  }

  /** Keeps what a script set. Answers with the values, and notes what was not kept. */
  private keep(changes: readonly ScriptVariableChange[], notes: string[]): SecretValue[] {
    const { opened, collectionVariables, name: from, keepsVariables } = this.send;
    const environment = opened?.environment;
    const kept: SecretValue[] = [];
    for (const change of changes) {
      // Without an environment, a value still serves the rest of this send.
      const place = { environment: environment ?? EMPTY_PLACE, collectionVariables };
      const problem = captureProblem(change.name, place);
      if (problem !== undefined) {
        notes.push(`${change.name} was not changed: ${problem}`);
        continue;
      }
      const name = change.name.trim();
      if (change.kind === 'remove') {
        this.own.delete(name);
        if (opened && keepsVariables) this.deps.captured.remove(opened.id, name);
        continue;
      }
      const value = { name, value: change.value };
      if (opened && keepsVariables) {
        if (this.deps.captured.keep(opened.id, [value], from).length > 0) {
          notes.push(`${name} was not saved: ${NO_ROOM}`);
          continue;
        }
      } else {
        this.own.set(name, change.value);
      }
      kept.push(value);
    }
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
    const seen = visibleRequest(request, scope, this.secretNames);
    const { outcome, report } = await this.run(
      { phase: 'before', request: seen.request, ...this.inputBase(code, scope) },
      ({ variables }, notes) => this.keep(variables, notes)
    );
    if (outcome.status === 'failed') {
      const failure = failureText('The script before the request', report.failure ?? outcome);
      return { ok: false, failure };
    }
    const { method, url, headers, body } = outcome.request;
    this.hasChangedRequest = [method, url, body].some(Boolean) || headers.length > 0;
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
    if (!this.hasChangedRequest) return { request: prepared, mayHold: [] };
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
      mayHold: this.readable().map(({ name }) => name)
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
    const { outcome, report, hide } = await this.run(
      {
        phase: 'after',
        request: visibleRequest(request, scope, this.secretNames).request,
        reply: {
          status: reply.status,
          statusText: reply.statusText,
          headers: headers.map(({ name, value }) => ({ name, value: maskSecrets(value, find) })),
          body: await this.readBody(reply, find),
          timeMs: reply.timings.total
        },
        ...this.inputBase(code, this.scope())
      },
      ({ variables }, notes) => {
        kept = this.keep(variables, notes);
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
    return kept.length > 0 && this.send.opened ? this.hidden(checked, kept, hide) : checked;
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
    return {
      ...reply,
      statusText: hide(reply.statusText),
      headers: hideAll(reply.headers),
      hops: reply.hops.map(hop => ({ ...hop, url: hide(hop.url), headers: hideAll(hop.headers) })),
      body: { ...body, firstPart }
    };
  }
}

const EMPTY_PLACE = { baseUrl: '', variables: [], secrets: [] };
