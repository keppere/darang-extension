import { createWriteStream, type WriteStream } from 'fs';
import { chmod } from 'fs/promises';
import { isAbsolute } from 'path';
import { Terminal } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import type { Client, ClientChannel } from 'ssh2';
import type {
  SshForwardState,
  SshHostConfig,
  SshPortMessage,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SSH_HOST_DEFAULTS } from '@ext/ssh/shared/types';
import { FlowController } from '../shared/flowControl';
import { clampSize } from '../shared/terminalSize';
import { SessionBase, type OpenContext, type SessionPort } from './SessionBase';
import { channelError } from '../shared/channelError';
import { cdLine } from '../shared/shellQuote';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('ssh');

/** The slice of an ssh2 shell channel a session drives. */
export interface ShellChannel {
  write(data: string | Buffer): unknown;
  setWindow(rows: number, cols: number, height: number, width: number): unknown;
  pause(): unknown;
  resume(): unknown;
  close(): unknown;
}

export const DEFAULT_SCROLLBACK = SSH_HOST_DEFAULTS.scrollback;

/**
 * One terminal session: a shell channel on the host's ssh2 client, seen by at
 * most one renderer tab at a time through a MessagePort.
 *
 * The session outlives its view. Output is mirrored into a headless xterm so a
 * tab that remounts — or a renderer that reloads — gets the real screen back
 * through `@xterm/addon-serialize`, rather than a raw byte replay that would
 * restart escape sequences mid-way and garble full-screen programs.
 */
export class ShellSession extends SessionBase {
  private channel: ShellChannel | null = null;
  private readonly screen: Terminal;
  private readonly serializer = new SerializeAddon();
  private readonly flow: FlowController;
  /** Resolves once the headless terminal has parsed everything written so far. */
  private screenSettled: Promise<void> = Promise.resolve();
  /**
   * While a reattach is serializing the screen, live output waits here — kept
   * off the headless screen too, or a chunk parsed before `serialize()` runs
   * would be in the replay and then forwarded again.
   */
  private heldOutput: Uint8Array[] | null = null;
  private cols: number;
  private rows: number;
  /** The host's port forwards, as last reported — re-sent to a reattaching tab. */
  private forwards: SshForwardState[] = [];
  /** Session log (all output, raw), when the user turned logging on. */
  private log: { path: string; stream: WriteStream } | null = null;

  constructor(
    id: string,
    cols: number,
    rows: number,
    scrollback: number,
    onStatus: (status: SshSessionStatus) => void,
    /** Folder to `cd` into once the shell is up ("Open terminal here"). */
    private readonly cwd?: string
  ) {
    super(id, onStatus);
    ({ cols, rows } = clampSize(cols, rows));
    this.cols = cols;
    this.rows = rows;
    this.screen = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
    this.screen.loadAddon(this.serializer);
    this.flow = new FlowController(
      () => this.channel?.pause(),
      () => this.channel?.resume()
    );
  }

  get size(): { cols: number; rows: number } {
    return { cols: this.cols, rows: this.rows };
  }

  /**
   * A reattaching tab gets the current screen before live output resumes;
   * output that arrives while it is being serialized is held back and sent
   * after, never twice.
   */
  protected async replay(port: SessionPort, replay: boolean): Promise<boolean> {
    this.flow.reset();
    if (!replay) return true;
    const held: Uint8Array[] = [];
    this.heldOutput = held;
    // xterm parses writes in order, so the last write's callback means every
    // earlier one has landed on the screen too.
    await this.screenSettled;
    if (this.heldOutput !== held) return false; // superseded by another attach/detach
    this.heldOutput = null;
    const screen = this.serializer.serialize();
    if (this.port === port) {
      port.postMessage({ t: 'replay', data: screen });
      // Counted in characters, which is what the tab acks a replay in.
      this.flow.sent(screen.length);
    }
    for (const chunk of held) this.deliverToScreen(chunk);
    return true;
  }

  protected attached(port: SessionPort): void {
    if (this.log) port.postMessage({ t: 'log-state', path: this.log.path });
    if (this.forwards.length) port.postMessage({ t: 'forwards', forwards: this.forwards });
  }

  setForwards(forwards: SshForwardState[]): void {
    this.forwards = forwards;
    this.port?.postMessage({ t: 'forwards', forwards });
  }

  protected detached(): void {
    const held = this.heldOutput;
    this.heldOutput = null;
    if (held?.length) {
      for (const chunk of held) {
        this.screenSettled = new Promise(resolve => this.screen.write(chunk, resolve));
      }
    }
    this.flow.reset();
  }

  bindChannel(channel: ShellChannel): void {
    this.channel = channel;
  }

  /** Remote output: into the headless screen always, and on to the tab when one is attached. */
  output(chunk: Buffer): void {
    // A copy, not a view: a Buffer is often a slice of a much larger pooled
    // ArrayBuffer, and structured clone would carry the whole pool across.
    const bytes = new Uint8Array(chunk);
    this.log?.stream.write(bytes);
    if (this.heldOutput) {
      this.heldOutput.push(bytes);
      return;
    }
    this.deliverToScreen(bytes);
  }

  private deliverToScreen(bytes: Uint8Array): void {
    this.screenSettled = new Promise(resolve => this.screen.write(bytes, resolve));
    this.forward(bytes);
  }

  /** Text for the tab only (a login banner, a status line) — also kept on the screen. */
  notice(text: string): void {
    this.output(Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8'));
  }

  /** Open a login shell with a pty sized to the tab. */
  open(client: Client, config: SshHostConfig, ctx: OpenContext): void {
    const { cols, rows } = this.size;
    client.shell(
      { term: config.terminal?.term || SSH_HOST_DEFAULTS.term, cols, rows, height: 0, width: 0 },
      (err: Error | undefined, stream: ClientChannel) => {
        if (!ctx.isOpen()) {
          stream?.close();
          return;
        }
        if (err) {
          this.setStatus({ state: 'error', message: channelError('a shell', err) });
          ctx.remove();
          return;
        }
        this.bindChannel(stream);
        // The tab may have resized while the shell was opening.
        const now = this.size;
        if (now.cols !== cols || now.rows !== rows) stream.setWindow(now.rows, now.cols, 0, 0);

        let exit: { exitCode?: number; signal?: string } = {};
        stream.on('data', (chunk: Buffer) => this.output(chunk));
        stream.stderr.on('data', (chunk: Buffer) => this.output(chunk));
        stream.on('exit', (code: number | null, signal?: string) => {
          exit = { exitCode: code ?? undefined, signal: signal ?? undefined };
        });
        stream.on('close', () => {
          if (!ctx.isOpen()) return;
          this.setStatus({ state: 'closed', ...exit });
          ctx.remove();
        });

        this.setStatus({ state: 'ready' });
        if (ctx.forwards.length) this.setForwards(ctx.forwards);
        if (this.cwd) {
          const cd = cdLine(this.cwd);
          if (cd) stream.write(cd);
          else
            this.notice('[Not changing folder: that path is not safe to type into this shell.]\n');
        }
        if (config.startupCommand?.trim()) stream.write(`${config.startupCommand.trim()}\r`);
      }
    );
  }

  /** End the session: stop logging, close the shell, drop the port and the screen. */
  dispose(): void {
    this.stopLog();
    super.dispose();
    this.screen.dispose();
  }

  protected closeChannel(): void {
    this.channel?.close();
    this.channel = null;
  }

  /**
   * Start appending output to `path` — a file the user picked in a save dialog.
   * Output from now on, raw (escape sequences included), like PuTTY's "All
   * session output"; appended, so logging the same file twice never truncates.
   */
  private startLog(path: string): void {
    this.stopLog();
    // A log is a new text file the user named in a save dialog. Holding to that
    // shape means the port can't be used to append to an arbitrary file
    // (a shell profile, authorized_keys).
    if (!isAbsolute(path) || !/\.(log|txt)$/i.test(path)) {
      this.port?.postMessage({
        t: 'log-state',
        path: null,
        error: 'Session logs must be .log or .txt files.'
      });
      return;
    }
    // Owner-only: a terminal log holds whatever went past on screen.
    const stream = createWriteStream(path, { flags: 'a', mode: 0o600 });
    // `mode` only applies to a new file; an existing log is tightened too,
    // once it's open (before that, a new file doesn't exist yet).
    stream.once(
      'open',
      () => void bestEffort(chmod(path, 0o600), 'tighten the session log permissions', log)
    );
    stream.on('error', err => {
      if (this.log?.stream !== stream) return;
      this.log = null;
      this.port?.postMessage({ t: 'log-state', path: null, error: err.message });
    });
    this.log = { path, stream };
    this.port?.postMessage({ t: 'log-state', path });
  }

  private stopLog(): void {
    if (!this.log) return;
    this.log.stream.end();
    this.log = null;
    this.port?.postMessage({ t: 'log-state', path: null });
  }

  private forward(bytes: Uint8Array): void {
    if (!this.port) return;
    this.port.postMessage({ t: 'data', data: bytes });
    this.flow.sent(bytes.byteLength);
  }

  protected handle(msg: SshPortMessage): void {
    switch (msg.t) {
      case 'input':
        if (typeof msg.data === 'string') {
          this.channel?.write(msg.binary ? Buffer.from(msg.data, 'latin1') : msg.data);
        }
        return;
      case 'resize': {
        const { cols, rows } = clampSize(msg.cols, msg.rows);
        if (cols === this.cols && rows === this.rows) return;
        this.cols = cols;
        this.rows = rows;
        this.screen.resize(cols, rows);
        // ssh2 takes rows first — the reverse of xterm's (cols, rows).
        this.channel?.setWindow(rows, cols, 0, 0);
        return;
      }
      case 'ack':
        if (typeof msg.bytes === 'number') this.flow.acked(msg.bytes);
        return;
      case 'scrollback': {
        const lines = Math.floor(Number(msg.lines));
        if (Number.isFinite(lines))
          this.screen.options.scrollback = Math.min(Math.max(lines, 100), 100_000);
        return;
      }
      case 'log':
        if (msg.path === null) this.stopLog();
        else if (typeof msg.path === 'string') this.startLog(msg.path);
        return;
      default:
        return;
    }
  }
}
