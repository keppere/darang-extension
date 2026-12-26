import type { SecretValue } from '../shared/environment';
import { environmentSecretValues } from '../shared/environment';
import type {
  HttpLiveChange,
  HttpLiveMessage,
  HttpLiveSent,
  LiveState
} from '../shared/live.types';
import { fillJson, fillText, type VariableScope } from '../shared/variables';
import type { CapturedValues } from './capturedValues';
import type { LiveNotice } from './engine/live/liveDesk';
import type { EngineClient } from './engineClient';
import { capturedIn, type OpenEnvironment, type RememberOrigin } from './exchange';

/** What a message over the connection of a running send is filled in with. */
interface LiveSend {
  /** The window's name for it. */
  sendId: string;
  opened: OpenEnvironment | undefined;
  /** The request's name. */
  name?: string;
  scope(): VariableScope;
  /** Those that are in no environment, such as a token. */
  secrets(): SecretValue[];
}

/** A connection the user has open, as the assistant is told of it. */
export interface LiveConnection extends Pick<LiveState, 'kind'> {
  liveId: string;
  name: string;
}

interface MessageDeps {
  engine: Pick<EngineClient, 'call'>;
  captured: Pick<CapturedValues, 'valuesOf' | 'secretsOf'>;
  rememberOrigin: RememberOrigin;
}

/** A message has no type. In JSON, a quote in a value must not end its string. A variable can stand for a number too. */
function isJson(message: string): boolean {
  const filled = message.replace(/\{\{[^{}]*\}\}/g, '0');
  if (!/^\s*[[{"]/.test(filled)) return false;
  try {
    JSON.parse(filled);
    return true;
  } catch {
    return false;
  }
}

/** The sends a user looks at, by the name the engine knows them under. */
export class LiveSends {
  private readonly running = new Map<string, LiveSend>();
  /** Those of the running sends whose connection is open. The others wait for a reply like any request. */
  private readonly connected = new Map<string, LiveState['kind']>();

  constructor(private readonly tell: (change: HttpLiveChange) => void) {}

  open(liveId: string, send: LiveSend): void {
    this.running.set(liveId, send);
  }

  close(liveId: string): void {
    this.running.delete(liveId);
    this.connected.delete(liveId);
  }

  /** One that comes after the end is of no use: the outcome of the send tells the rest. */
  notice(notice: LiveNotice): void {
    const send = this.running.get(notice.liveId);
    if (!send) return;
    this.connected.set(notice.liveId, notice.kind);
    this.tell({ ...notice, sendId: send.sendId });
  }

  /** The connections that are open with one environment. */
  openIn(environmentId: string): LiveConnection[] {
    return [...this.connected].flatMap(([liveId, kind]) => {
      const send = this.running.get(liveId);
      return send?.opened?.id === environmentId
        ? [{ liveId, kind, name: send.name?.trim() || 'Untitled' }]
        : [];
    });
  }

  /** Fills in a message as the request was filled in, and sends it. */
  async send(
    { liveId, text, allowedSecrets = [], shouldRemember }: HttpLiveMessage,
    { engine, captured, rememberOrigin }: MessageDeps
  ): Promise<HttpLiveSent> {
    const send = this.running.get(liveId);
    if (!send) throw new Error('The connection has ended.');
    const { opened } = send;
    const scope = send.scope();
    const filled = isJson(text) ? fillJson(text, scope) : fillText(text, scope);
    if (!filled.ok) return { kind: 'problems', problems: filled.problems };
    const sent = await engine.call('live-send', {
      liveId,
      message: filled.value,
      allowedSecrets,
      secrets: [
        ...(opened ? environmentSecretValues(opened.environment) : []),
        ...(opened ? captured.secretsOf(opened.id) : []),
        ...send.secrets()
      ]
    });
    if (sent.kind === 'ask') {
      return {
        kind: 'ask',
        ask: { ...sent.ask, captured: capturedIn(sent.ask, opened, captured) }
      };
    }
    if (shouldRemember && opened && sent.origin !== undefined) {
      await rememberOrigin(opened, sent.origin);
    }
    return { kind: 'sent' };
  }
}
