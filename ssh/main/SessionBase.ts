import { randomUUID } from 'crypto';
import type { Client } from 'ssh2';
import type {
  SshForwardState,
  SshHostConfig,
  SshPortMessage,
  SshPrompt,
  SshPromptAnswer,
  SshSessionStatus
} from '@ext/ssh/shared/types';

/** The slice of Electron's MessagePortMain a session uses — narrow so tests can fake it. */
export interface SessionPort {
  postMessage(message: SshPortMessage): void;
  on(event: 'message', listener: (e: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  start(): void;
  close(): void;
}

/** What the host connection hands a session when its channel can open. */
export interface OpenContext {
  /** False once the session was closed while its channel was opening. */
  isOpen(): boolean;
  /** Drop the session from its connection (its channel ended or failed). */
  remove(): void;
  /** The host's port forwards as they stand — a terminal shows them. */
  forwards: SshForwardState[];
}

type PromptWaiter = {
  prompt: SshPrompt;
  resolve: (answer: SshPromptAnswer | null) => void;
};

/**
 * One tab's session on a host connection — a terminal, a monitor or an SFTP
 * browser — seen by at most one renderer tab at a time through a MessagePort.
 *
 * What every kind shares lives here: binding and dropping the port, status,
 * and prompts (host key, password, 2FA), which the connection asks through
 * whichever session is waiting on it. The session outlives its view: a tab
 * that remounts, or a window that reloads, attaches again and each kind
 * replays what it needs to (`replay`, `attached`).
 */
export abstract class SessionBase {
  readonly id: string;
  status: SshSessionStatus = { state: 'connecting' };
  /** What the host's server calls itself, set by the connection before the channel opens. */
  serverVersion?: string;
  protected port: SessionPort | null = null;
  private readonly prompts = new Map<string, PromptWaiter>();

  constructor(
    id: string,
    private readonly onStatus: (status: SshSessionStatus) => void
  ) {
    this.id = id;
  }

  /**
   * A session nobody sits in front of (the assistant's): it never shows a
   * port, so the connection never asks it a question — it refuses instead.
   */
  get headless(): boolean {
    return false;
  }

  /** The connection needed an answer only a person can give and no person is here. */
  refuse(_prompt: SshPrompt): void {}

  get isAttached(): boolean {
    return this.port !== null;
  }

  get hasOpenPrompt(): boolean {
    return this.prompts.size > 0;
  }

  /**
   * Bind a renderer's port. Any earlier port is dropped (the tab that owned it
   * remounted or its window reloaded). The kind's own state is replayed first,
   * then any prompt still unanswered is asked again.
   */
  async attach(port: SessionPort, replay: boolean): Promise<void> {
    this.detach();
    this.port = port;
    port.on('message', e => this.onPortMessage(e.data));
    port.on('close', () => {
      if (this.port === port) this.detach();
    });
    port.start();

    port.postMessage({ t: 'status', status: this.status });
    if (!(await this.replay(port, replay))) return;
    // A newer attach (or a detach) took over while the replay was going out.
    if (this.port !== port) return;
    for (const [promptId, waiter] of this.prompts) {
      port.postMessage({ t: 'prompt', promptId, prompt: waiter.prompt });
    }
    this.attached(port);
  }

  detach(): void {
    if (!this.port) return;
    const port = this.port;
    this.port = null;
    this.detached();
    try {
      port.close();
    } catch {
      // Already closed by the other side.
    }
  }

  setStatus(status: SshSessionStatus): void {
    // Every kind reports `ready` the same way, so the server's version rides on it here.
    if (status.state === 'ready' && this.serverVersion && !status.serverVersion) {
      status = { ...status, serverVersion: this.serverVersion };
    }
    this.status = status;
    this.port?.postMessage({ t: 'status', status });
    this.onStatus(status);
  }

  /**
   * Ask the user something through the tab and wait for the answer. Resolves
   * null when the session ends before it is answered. Survives a detach: the
   * prompt is asked again on the next attach.
   */
  ask(prompt: SshPrompt): Promise<SshPromptAnswer | null> {
    const promptId = randomUUID();
    return new Promise(resolve => {
      this.prompts.set(promptId, { prompt, resolve });
      this.port?.postMessage({ t: 'prompt', promptId, prompt });
    });
  }

  /** Text about the login (a banner, "via jump host…"). Only a terminal shows it. */
  notice(_text: string): void {}

  /** The host's port forwards changed. Only a terminal shows them. */
  setForwards(_forwards: SshForwardState[]): void {}

  /** Open this session's channel on a connection that is ready. */
  abstract open(client: Client, config: SshHostConfig, ctx: OpenContext): void;

  /** End the session: cancel prompts, close its channel, drop the port. */
  dispose(): void {
    for (const waiter of this.prompts.values()) waiter.resolve(null);
    this.prompts.clear();
    try {
      this.closeChannel();
    } catch {
      // Channel already gone with its connection.
    }
    this.detach();
  }

  protected post(message: SshPortMessage): void {
    this.port?.postMessage(message);
  }

  /**
   * Send a reattaching tab what it lost, before prompts are re-asked. Returns
   * false when a newer attach or a detach superseded this one meanwhile.
   */
  protected async replay(_port: SessionPort, _replay: boolean): Promise<boolean> {
    return true;
  }

  /** The port is bound and caught up; send whatever else the kind keeps. */
  protected attached(_port: SessionPort): void {}

  /** The port was let go. */
  protected detached(): void {}

  protected abstract closeChannel(): void;

  /** A message from the tab that isn't one every session handles. */
  protected abstract handle(message: SshPortMessage): void;

  private onPortMessage(raw: unknown): void {
    const msg = raw as SshPortMessage;
    switch (msg?.t) {
      case 'detach':
        this.detach();
        return;
      case 'prompt-answer': {
        const waiter = this.prompts.get(msg.promptId);
        if (!waiter) return;
        this.prompts.delete(msg.promptId);
        waiter.resolve(msg.answer);
        return;
      }
      default:
        if (msg && typeof msg === 'object') this.handle(msg);
    }
  }
}
