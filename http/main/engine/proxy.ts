import http from 'node:http';
import https from 'node:https';
import { isIP, type Socket } from 'node:net';
import { checkServerIdentity, connect, type ConnectionOptions } from 'node:tls';
import { connectionErrorText, ExplainedError } from './connectionErrors';
import type { ProxyServer, SendNetwork } from './network';

/** Something a cancelled or finished hop has to end. */
export interface Closable {
  destroy(reason?: Error): unknown;
}

export const dialledHost = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '');

/** What `tls.connect` checks. An IP address has no server name, and Node then checks for `localhost` unless told. */
export const identityOptions = (host: string): ConnectionOptions =>
  isIP(host)
    ? {
        servername: '',
        checkServerIdentity: (_name, certificate) => checkServerIdentity(host, certificate)
      }
    : { servername: host };

/** Options for a request to the proxy itself. */
export function proxyRequestOptions(
  { url, authorization }: ProxyServer,
  network: SendNetwork
): https.RequestOptions {
  return {
    hostname: dialledHost(url),
    port: url.port || undefined,
    agent: false,
    headers: authorization ? { 'Proxy-Authorization': authorization } : {},
    ...(url.protocol === 'https:' && {
      // Without it, Node takes the name from the `Host` header, which is the server's.
      ...identityOptions(dialledHost(url)),
      // Whatever the environment says of its servers: this one gets the proxy's password.
      rejectUnauthorized: true,
      // Never the client certificate: that is for the server behind it.
      secureContext: network.secureContext(false)
    })
  };
}

export const requesterFor = (url: URL): typeof http | typeof https =>
  url.protocol === 'https:' ? https : http;

/** What went wrong on the way to the proxy. An error that already explains itself, like a file's, is not the proxy's. */
export function proxyError({ url }: ProxyServer, err: unknown): ExplainedError {
  if (err instanceof ExplainedError) return err;
  return new ExplainedError(connectionErrorText(err, `the proxy ${url.host}`));
}

function tunnelThrough(
  proxy: ProxyServer,
  target: string,
  network: SendNetwork,
  open: (closable: Closable) => void
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const options = proxyRequestOptions(proxy, network);
    const request = requesterFor(proxy.url).request({
      ...options,
      method: 'CONNECT',
      path: target,
      headers: { ...options.headers, Host: target }
    });
    open(request);
    request.on('error', err => reject(proxyError(proxy, err)));
    const refuse = (status: number | undefined): void =>
      reject(
        new ExplainedError(
          status === 407
            ? `The proxy ${proxy.url.host} wants another user name and password (407).`
            : `The proxy ${proxy.url.host} refused to connect to ${target} (${status}).`
        )
      );
    // A proxy that refuses can also answer like a server.
    request.once('response', response => {
      response.on('error', () => {});
      refuse(response.statusCode);
    });
    request.once('close', () => reject(proxyError(proxy, new Error('the connection closed'))));
    request.once('connect', (response, socket: Socket, head) => {
      open(socket);
      socket.on('error', () => {});
      if (
        response.statusCode === undefined ||
        response.statusCode < 200 ||
        response.statusCode > 299
      ) {
        refuse(response.statusCode);
        return;
      }
      // Bytes that came with the reply belong to the server behind the proxy.
      if (head.length > 0) socket.unshift(head);
      resolve(socket);
    });
    request.end();
  });
}

/** A connection to `target` through the proxy, which only sees its host and port. With TLS where the URL says so. */
export async function connectThrough(
  proxy: ProxyServer,
  target: URL,
  network: SendNetwork,
  usesClientCertificate: boolean,
  open: (closable: Closable) => void
): Promise<{ socket: Socket; connectedAt: number }> {
  const isSecure = target.protocol === 'https:';
  const tunnel = await tunnelThrough(
    proxy,
    `${target.hostname}:${target.port || (isSecure ? '443' : '80')}`,
    network,
    open
  );
  const connectedAt = performance.now();
  if (!isSecure) return { socket: tunnel, connectedAt };
  return new Promise((resolve, reject) => {
    const socket = connect({
      socket: tunnel,
      ...identityOptions(dialledHost(target)),
      rejectUnauthorized: network.verifiesCertificates,
      secureContext: network.secureContext(usesClientCertificate)
    });
    open(socket);
    // It stays: an error after the reply must not end the process.
    socket.on('error', reject);
    socket.once('close', () => reject(new Error('the connection closed')));
    socket.once('secureConnect', () => resolve({ socket, connectedAt }));
  });
}
