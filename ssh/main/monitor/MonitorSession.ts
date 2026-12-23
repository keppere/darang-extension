import { StringDecoder } from 'string_decoder';
import type { Client, ClientChannel } from 'ssh2';
import type {
  SshHostConfig,
  SshMonitorInfo,
  SshMonitorSample,
  SshPortMessage,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SessionBase, type OpenContext, type SessionPort } from '../SessionBase';
import { sanitizeServerText } from '@ext/ssh/shared/sanitize';
import { channelError } from '@ext/ssh/shared/channelError';
import { MonitorParser } from './MonitorParser';
import { clampInterval, monitorScript } from './monitorScript';

/** How far back a tab that attaches can see. */
const HISTORY_SECONDS = 300;

/**
 * The resource monitor of one host: a long-lived `sh -s` exec channel running
 * monitorScript, parsed into samples for the Monitor tab. It keeps the last
 * few minutes of samples, so a tab that remounts or a window that reloads
 * redraws its chart at once instead of starting from nothing.
 */
export class MonitorSession extends SessionBase {
  private channel: ClientChannel | null = null;
  private client: Client | null = null;
  private ctx: OpenContext | null = null;
  private interval: number;
  private info: SshMonitorInfo | null = null;
  private samples: SshMonitorSample[] = [];
  /** Why the Monitor can't run, once known — kept for tabs that attach later. */
  private error: { message: string; unsupported?: boolean } | null = null;
  /** The channel is being replaced (a new interval), not ended. */
  private restarting = false;

  constructor(id: string, intervalSeconds: number, onStatus: (status: SshSessionStatus) => void) {
    super(id, onStatus);
    this.interval = clampInterval(intervalSeconds);
  }

  open(client: Client, _config: SshHostConfig, ctx: OpenContext): void {
    this.client = client;
    this.ctx = ctx;
    this.startChannel();
  }

  private startChannel(): void {
    const client = this.client;
    const ctx = this.ctx;
    if (!client || !ctx) return;
    client.exec('sh -s', (err: Error | undefined, stream: ClientChannel) => {
      if (!ctx.isOpen()) {
        stream?.close();
        return;
      }
      if (err) {
        this.fail(channelError('the monitor', err));
        return;
      }
      this.channel = stream;
      const parser = new MonitorParser();
      const decoder = new StringDecoder('utf8');
      let lastError = '';
      let sawInfo = false;

      stream.on('data', (chunk: Buffer) => {
        for (const event of parser.push(decoder.write(chunk))) {
          if (event.kind === 'unsupported') {
            this.fail('The monitor supports Linux servers.', true);
          } else if (event.kind === 'info') {
            sawInfo = true;
            this.info = event.info;
            this.post({ t: 'monitor-info', info: event.info });
          } else {
            this.record(event.sample);
          }
        }
      });
      stream.stderr.on('data', (chunk: Buffer) => {
        lastError = chunk.toString('utf8').trim().split('\n').pop() ?? lastError;
      });
      stream.on('close', () => {
        if (this.channel === stream) this.channel = null;
        if (!ctx.isOpen()) return;
        if (this.restarting) {
          this.restarting = false;
          this.startChannel();
          return;
        }
        if (this.error) return;
        // Ended before it ever reported: a shell that isn't one (an SFTP-only
        // account's ForceCommand, a restricted shell).
        const reason = sawInfo
          ? 'The monitor stopped.'
          : `The server did not run the monitor's commands${lastError ? `: ${sanitizeServerText(lastError)}` : '.'}`;
        this.setStatus({ state: 'closed', reason });
        ctx.remove();
      });

      stream.end(monitorScript(this.interval));
      this.setStatus({ state: 'ready' });
    });
  }

  private record(sample: SshMonitorSample): void {
    this.samples.push(sample);
    const keep = Math.ceil(HISTORY_SECONDS / this.interval) + 1;
    if (this.samples.length > keep) this.samples.splice(0, this.samples.length - keep);
    this.post({ t: 'monitor-sample', sample });
  }

  /** The Monitor can't run on this host; the session stays, to say so. */
  private fail(message: string, unsupported?: boolean): void {
    this.error = { message, unsupported };
    this.post({ t: 'monitor-error', message, unsupported });
    if (this.status.state !== 'ready') this.setStatus({ state: 'ready' });
  }

  protected attached(port: SessionPort): void {
    if (this.info) port.postMessage({ t: 'monitor-info', info: this.info });
    if (this.samples.length) port.postMessage({ t: 'monitor-history', samples: this.samples });
    if (this.error) port.postMessage({ t: 'monitor-error', ...this.error });
  }

  protected handle(msg: SshPortMessage): void {
    if (msg.t !== 'monitor-interval') return;
    const next = clampInterval(msg.seconds);
    if (next === this.interval) return;
    this.interval = next;
    // A running loop can't be retuned: replace it. The samples so far stay.
    if (this.channel) {
      this.restarting = true;
      this.channel.close();
    }
  }

  protected closeChannel(): void {
    this.restarting = false;
    this.channel?.close();
    this.channel = null;
  }
}
