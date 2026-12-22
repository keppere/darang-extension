import { afterEach, describe, expect, it } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { KubeHttp } from './http';
import { FakeApiServer } from '../testing/fakeApiServer';

let server: FakeApiServer;
afterEach(async () => {
  await server?.stop();
});

describe('KubeHttp.text', () => {
  it('stops reading an answer that is larger than it was told to accept (UAT W-6)', async () => {
    server = new FakeApiServer();
    await server.start();
    server.add('pods', {
      metadata: { name: 'a', namespace: 'x' },
      spec: { pad: 'y'.repeat(4000) }
    });
    const kc = new KubeConfig();
    kc.loadFromString(server.kubeconfig());
    const http = new KubeHttp(async () => kc);

    await expect(http.text({ path: '/api/v1/namespaces/x/pods/a', maxBytes: 500 })).rejects.toThrow(
      /larger than/
    );
    const ok = await http.text({ path: '/api/v1/namespaces/x/pods/a', maxBytes: 100_000 });
    expect(ok.status).toBe(200);
  });
});
