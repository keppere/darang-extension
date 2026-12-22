import { describe, it, expect } from 'vitest';
import { isConnectionLostError } from '@shared/utils/connectionLost';
import { explainLostTunnel, isSshTunnelError } from './dbTunnelErrors';

const SOCKET = '/tmp/darang-tunnel-MKWbMs/s';
const open = { socketPath: SOCKET, closed: false };
const closed = { socketPath: SOCKET, closed: true };

const enoent = (path = SOCKET) =>
  Object.assign(new Error(`connect ENOENT ${path}`), { code: 'ENOENT', path });

describe('explainLostTunnel', () => {
  it('leaves an error alone when the tunnel has no socket path to look for', () => {
    const err = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(explainLostTunnel(err, { socketPath: '', closed: false }, 'Ubuntu 18')).toBe(err);
  });

  it('replaces the socket path of a tunnel that is gone with a message naming the SSH host', () => {
    const explained = explainLostTunnel(enoent(), closed, 'Ubuntu 18') as Error & { code?: string };
    expect(explained.message).toBe(
      'The SSH tunnel to "Ubuntu 18" was closed, so the database cannot be reached. ' +
        'Run it again to reconnect through the SSH host once it is reachable.'
    );
    expect(explained.message).not.toContain('darang-tunnel');
    expect(explained.code).toBe('SSH_TUNNEL');
  });

  it('also explains a socket that vanished while the tunnel believed it was open', () => {
    const explained = explainLostTunnel(enoent(), open, 'Ubuntu 18') as Error;
    expect(explained.message).toContain('The SSH tunnel to "Ubuntu 18" was closed');
  });

  it("explains the drivers' wording for a connection that dropped with the tunnel", () => {
    for (const err of [
      new Error('Connection terminated unexpectedly'),
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' })
    ]) {
      expect((explainLostTunnel(err, closed, 'bastion') as Error).message).toContain(
        'The SSH tunnel to "bastion" was closed'
      );
    }
  });

  it("leaves an ENOENT that is not the tunnel's socket alone", () => {
    const caFile = enoent('/etc/ssl/missing-ca.pem');
    expect(explainLostTunnel(caFile, open, 'Ubuntu 18')).toBe(caFile);
    expect(explainLostTunnel(caFile, closed, 'Ubuntu 18')).toBe(caFile);
  });

  it('leaves what the database answered alone, even after the tunnel closed', () => {
    const syntax = Object.assign(new Error('syntax error at or near "selec"'), { code: '42601' });
    const cancelled = Object.assign(new Error('Query cancelled'), { code: 'ECANCEL' });
    expect(explainLostTunnel(syntax, closed, 'Ubuntu 18')).toBe(syntax);
    expect(explainLostTunnel(cancelled, closed, 'Ubuntu 18')).toBe(cancelled);
  });

  it('leaves a lost connection alone while the tunnel is open', () => {
    const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(explainLostTunnel(reset, open, 'Ubuntu 18')).toBe(reset);
  });

  it('passes something that is not an Error through', () => {
    expect(explainLostTunnel('boom', closed, 'Ubuntu 18')).toBe('boom');
  });

  it('is a connection loss to the renderer (the dot stops being green) and a tunnel failure to the test', () => {
    const explained = explainLostTunnel(enoent(), closed, 'Ubuntu 18') as Error;
    expect(isConnectionLostError(explained.message)).toBe(true);
    expect(isSshTunnelError((explained as Error & { code?: string }).code, explained.message)).toBe(
      true
    );
  });
});
