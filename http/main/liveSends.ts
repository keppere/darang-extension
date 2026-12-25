import type { SecretValue } from '../shared/environment';
import { environmentSecretValues } from '../shared/environment';
import type { HttpLiveChange, HttpLiveMessage, HttpLiveSent } from '../shared/live.types';
import { fillText, type VariableScope } from '../shared/variables';
import type { CapturedValues } from './capturedValues';
import type { LiveNotice } from './engine/live/liveDesk';
import type { EngineClient } from './engineClient';
import { capturedIn, type OpenEnvironment, type RememberOrigin } from './exchange';

/** What a message over the connection of a running send is filled in with. */
interface LiveSend {
  /** The window's name for it. */
  sendId: string;
  opened: OpenEnvironment | undefined;
  scope(): VariableScope;
  /** Those that are in no environment, such as a token. */
  secrets(): SecretValue[];
}

interface MessageDeps {
  engine: Pick<EngineClient, 'call'>;
  captured: Pick<CapturedValues, 'secretsOf'>;
  rememberOrigin: RememberOrigin;
}

/** The sends a user looks at, by the name the engine knows them under. */
export class LiveSends {
  private readonly running = new Map<string, LiveSend>();

  constructor(private readonly tell: (change: HttpLiveChange) => void) {}

  open(liveId: string, send: LiveSend): void {
    this.running.set(liveId, send);
  }

  close(liveId: string): void {
    this.running.delete(liveId);
  }

  /** One that comes after the end is of no use: the outcome of the send tells the rest. */
  notice(notice: LiveNotice): void {
    const send = this.running.get(notice.liveId);
    if (send) this.tell({ ...notice, sendId: send.sendId });
  }

  /** Fills in a message as the request was filled in, and sends it. */
  async send(
    { liveId, text, allowedSecrets = [], shouldRemember }: HttpLiveMessage,
    { engine, captured, rememberOrigin }: MessageDeps
  ): Promise<HttpLiveSent> {
    const send = this.running.get(liveId);
    if (!send) throw new Error('The connection has ended.');
    const { opened } = send;
    const filled = fillText(text, send.scope());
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
    if (shouldRemember && allowedSecrets.length > 0 && opened && sent.origin !== undefined) {
      await rememberOrigin(opened, sent.origin);
    }
    return { kind: 'sent' };
  }
}
