import http from 'node:http';
import https from 'node:https';
import type { KubeConfig } from '@kubernetes/client-node';
import { KubeApiError, describeNetworkError, describeStatus } from './errors';

export interface KubeRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path under the API server, e.g. `/api/v1/namespaces`. */
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  accept?: string;
  /** Sent as JSON unless `contentType` says otherwise. */
  body?: unknown;
  contentType?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The most a buffered answer may hold; the default is far above any list a person reads. */
  maxBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** The most one buffered answer may hold; a log or a list that is bigger is asked for in parts. */
const MAX_TEXT_BYTES = 256 * 1024 * 1024;

/**
 * The API server over HTTP(S), authenticated by whatever the kubeconfig says (client certificates,
 * tokens, the CA). Deliberately thin: lists, gets and watches are plain JSON over HTTP, and going
 * through client-node's own `applyToHTTPSOptions` keeps TLS and auth exactly as `kubectl` has them.
 */
export class KubeHttp {
  constructor(private readonly kubeConfig: () => Promise<KubeConfig>) {}

  /** Send a request and parse the JSON answer; any HTTP error becomes a {@link KubeApiError}. */
  async json<T = unknown>(req: KubeRequest): Promise<T> {
    const { body } = await this.text(req);
    return (body ? JSON.parse(body) : undefined) as T;
  }

  /** Like {@link json} but returns the raw text, for answers that are not JSON (logs). */
  async text(req: KubeRequest): Promise<{ status: number; body: string }> {
    const res = await this.open(req);
    const chunks: Buffer[] = [];
    const limit = req.maxBytes ?? MAX_TEXT_BYTES;
    let size = 0;
    for await (const chunk of res) {
      size += (chunk as Buffer).length;
      if (size > limit) {
        res.destroy();
        throw new KubeApiError(
          `The cluster's answer is larger than ${
            limit >= 1024 * 1024
              ? `${Math.round(limit / (1024 * 1024))} MB`
              : `${Math.max(1, Math.round(limit / 1024))} KB`
          }. Ask for less (a namespace, a label, fewer lines).`
        );
      }
      chunks.push(chunk as Buffer);
    }
    const body = Buffer.concat(chunks).toString('utf8');
    const status = res.statusCode ?? 0;
    if (status >= 400) throw apiError(status, body);
    return { status, body };
  }

  /**
   * Start a request and resolve with the response as soon as its headers arrive, so a watch can read
   * the body as it comes. The caller checks the status; {@link json} and {@link text} do.
   */
  async open(req: KubeRequest): Promise<http.IncomingMessage> {
    const kc = await this.kubeConfig();
    const cluster = kc.getCurrentCluster();
    if (!cluster?.server) throw new KubeApiError('The kubeconfig has no API server address.');
    const base = new URL(cluster.server);
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) query.set(key, String(value));
    }
    const qs = query.toString();
    // Sent with its length, not chunked: gateways in front of an API server often refuse chunked requests.
    const payload =
      req.body === undefined
        ? undefined
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body);
    const options: https.RequestOptions = {
      method: req.method ?? 'GET',
      hostname: base.hostname,
      port: base.port || undefined,
      // A server behind a gateway (Rancher: /k8s/clusters/c-abc) has a path of its own.
      path: `${base.pathname.replace(/\/$/, '')}${req.path}${qs ? `?${qs}` : ''}`,
      headers: {
        Accept: req.accept ?? 'application/json',
        'User-Agent': 'darang',
        ...(payload !== undefined
          ? {
              'Content-Type': req.contentType ?? 'application/json',
              'Content-Length': Buffer.byteLength(payload)
            }
          : {})
      },
      signal: req.signal
    };
    await kc.applyToHTTPSOptions(options);

    const transport = base.protocol === 'http:' ? http : https;
    return await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = transport.request(options, resolve);
      request.setTimeout(req.timeoutMs ?? DEFAULT_TIMEOUT_MS, () => {
        request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
      });
      request.on('error', err => {
        reject(
          describeNetworkError(err) ??
            (req.signal?.aborted
              ? err
              : new KubeApiError(`Could not reach the cluster: ${err.message}`))
        );
      });
      if (payload !== undefined) request.write(payload);
      request.end();
    });
  }
}

/** The error for a non-2xx answer: Kubernetes' `Status` object when there is one. */
export function apiError(status: number, body: string): KubeApiError {
  let message: string | undefined;
  let reason: string | undefined;
  try {
    const parsed = JSON.parse(body) as { message?: string; reason?: string };
    message = parsed.message;
    reason = parsed.reason;
  } catch {
    // not JSON: an HTML error page from a proxy, say
  }
  return new KubeApiError(describeStatus(status, message, reason), status, reason);
}
