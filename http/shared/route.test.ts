import { describe, expect, it } from 'vitest';
import { changedRoute, parseKubePort, readRoute, routeProblems, routeRefusal } from './route';

const web = {
  clusterId: 'c1',
  namespace: 'shop',
  kind: 'service' as const,
  name: 'web',
  port: 8080
};

describe('readRoute', () => {
  it('reads a host or a cluster, with what a later version added to it', () => {
    expect(readRoute({ sshTunnel: { hostId: ' h1 ', later: 1 } })).toEqual({
      sshTunnel: { hostId: 'h1', later: 1 }
    });
    expect(readRoute({ kubeTunnel: { ...web, port: 'http' } })).toEqual({
      kubeTunnel: { ...web, port: 'http' }
    });
  });

  it.each([
    null,
    'h1',
    [],
    {},
    { sshTunnel: null },
    { sshTunnel: { hostId: ' ' } },
    { sshTunnel: { hostId: 'h1' }, kubeTunnel: web },
    { sshTunnel: { hostId: 'h1' }, laterTunnel: { id: 'x' } },
    { laterTunnel: { id: 'x' } },
    { kubeTunnel: { ...web, clusterId: '' } },
    { kubeTunnel: { ...web, namespace: undefined } },
    { kubeTunnel: { ...web, kind: 'deployment' } },
    { kubeTunnel: { ...web, name: '' } },
    { kubeTunnel: { ...web, port: 0 } },
    { kubeTunnel: { ...web, port: '99999' } }
  ])('refuses %j', value => expect(readRoute(value)).toBeUndefined());
});

it('names what an edited route misses', () => {
  const empty = { clusterId: '', namespace: '', kind: 'pod' as const, name: '', port: '' };
  expect(routeProblems({ kubeTunnel: empty }).map(({ field }) => field)).toEqual([
    'route',
    'routeNamespace',
    'routeName',
    'routePort'
  ]);
  expect(routeProblems({ sshTunnel: { hostId: '' } })).toMatchObject([{ field: 'route' }]);
  expect(routeProblems({ kubeTunnel: { ...web, port: parseKubePort(' 443 ') } })).toEqual([]);
});

it('keeps what it does not know of a route, but not for another host or a cluster', () => {
  const stored = { sshTunnel: { hostId: 'h1', later: 1 } };
  expect(changedRoute(stored, { sshTunnel: { hostId: 'h1' } })).toEqual(stored);
  const other = { sshTunnel: { hostId: 'h2' } };
  expect(changedRoute(stored, other)).toEqual(other);
  expect(changedRoute(stored, { kubeTunnel: web })).toEqual({ kubeTunnel: web });
  expect(changedRoute(stored, undefined)).toBeUndefined();
});

describe('routeRefusal', () => {
  const base = 'https://web.shop.svc';
  it('keeps a cluster route to the base URL, by scheme, host and port', () => {
    expect(routeRefusal({ kubeTunnel: web }, base, base)).toBeUndefined();
    for (const origin of ['http://web.shop.svc', 'https://web.shop.svc:8443', 'https://a.test']) {
      expect(routeRefusal({ kubeTunnel: web }, base, origin)).toContain('Service shop/web');
    }
    expect(routeRefusal({ kubeTunnel: web }, undefined, 'https://a.test')).toContain('not set');
  });

  it('lets a host reach any address', () => {
    expect(routeRefusal({ sshTunnel: { hostId: 'h' } }, base, 'https://a.test')).toBeUndefined();
  });
});
