// ──────────────────────────────────────────────
// A Kubernetes API server small enough to run in a test, and in e2e (the way the D1 tests use a mock
// Cloudflare API). It serves discovery, Table lists with paging, objects, watches, access reviews and
// the failures a real cluster gives (401, 403, 410). It is plain HTTP, so a kubeconfig that points at it
// needs `insecure-skip-tls-verify: true`: client-node refuses http otherwise.
//
// Outage simulation:
// - `pause()`: keep accepting TCP connections but never answer: holds the sockets.
// - `resume()`: resumes answering and releases any held requests.
// - `stop()`: closes the server, drops watchers and cleans up all sockets.
// - `start()`: begins listening and returns the server URL.
// ──────────────────────────────────────────────

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';

type Obj = Record<string, any>;

export interface FakeResource {
  group: string;
  version: string;
  resource: string;
  kind: string;
  namespaced: boolean;
  shortNames?: string[];
  verbs?: string[];
}

export interface FakeRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  accept: string;
  authorization?: string;
}

export interface FakePrometheusSpec {
  namespace: string;
  name: string;
  port?: number;
  labels?: Record<string, string>;
  responses?: Record<
    string,
    | Array<[number, string]>
    | Array<{ metric?: Record<string, string>; values?: Array<[number, string]> }>
  >;
}

const CORE: FakeResource[] = [
  { group: '', version: 'v1', resource: 'namespaces', kind: 'Namespace', namespaced: false },
  { group: '', version: 'v1', resource: 'nodes', kind: 'Node', namespaced: false },
  { group: '', version: 'v1', resource: 'pods', kind: 'Pod', namespaced: true, shortNames: ['po'] },
  {
    group: '',
    version: 'v1',
    resource: 'services',
    kind: 'Service',
    namespaced: true,
    shortNames: ['svc']
  },
  { group: '', version: 'v1', resource: 'secrets', kind: 'Secret', namespaced: true },
  { group: '', version: 'v1', resource: 'configmaps', kind: 'ConfigMap', namespaced: true },
  { group: '', version: 'v1', resource: 'events', kind: 'Event', namespaced: true },
  {
    group: 'apps',
    version: 'v1',
    resource: 'deployments',
    kind: 'Deployment',
    namespaced: true,
    shortNames: ['deploy']
  },
  { group: 'apps', version: 'v1', resource: 'statefulsets', kind: 'StatefulSet', namespaced: true },
  { group: 'apps', version: 'v1', resource: 'daemonsets', kind: 'DaemonSet', namespaced: true },
  {
    group: 'discovery.k8s.io',
    version: 'v1',
    resource: 'endpointslices',
    kind: 'EndpointSlice',
    namespaced: true
  },
  ...['roles', 'rolebindings'].map<FakeResource>(resource => ({
    group: 'rbac.authorization.k8s.io',
    version: 'v1',
    resource,
    kind: resource === 'roles' ? 'Role' : 'RoleBinding',
    namespaced: true
  })),
  ...['clusterroles', 'clusterrolebindings'].map<FakeResource>(resource => ({
    group: 'rbac.authorization.k8s.io',
    version: 'v1',
    resource,
    kind: resource === 'clusterroles' ? 'ClusterRole' : 'ClusterRoleBinding',
    namespaced: false
  })),
  // metrics-server's aggregated API
  {
    group: 'metrics.k8s.io',
    version: 'v1',
    resource: 'pods',
    kind: 'PodMetrics',
    namespaced: true
  },
  {
    group: 'metrics.k8s.io',
    version: 'v1',
    resource: 'nodes',
    kind: 'NodeMetrics',
    namespaced: false
  },
  // A custom resource, to prove nothing in the client is a hand-written list of kinds.
  { group: 'example.com', version: 'v1', resource: 'widgets', kind: 'Widget', namespaced: true }
];

const key = (r: Pick<FakeResource, 'group' | 'resource'>) => `${r.group}/${r.resource}`;

function splitSelectorClauses(selector: string): string[] {
  const clauses: string[] = [];
  let current = '';
  let inParen = false;
  for (const ch of selector) {
    if (ch === '(') inParen = true;
    else if (ch === ')') inParen = false;
    if (ch === ',' && !inParen) {
      if (current.trim()) clauses.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) clauses.push(current.trim());
  return clauses;
}

function matchesLabelClause(o: Obj, rawClause: string): boolean {
  const clause = rawClause.trim();
  if (!clause) return true;

  // !a (non-existence)
  if (clause.startsWith('!')) {
    const labelKey = clause.slice(1).trim();
    return (
      !o.metadata?.labels || !Object.prototype.hasOwnProperty.call(o.metadata.labels, labelKey)
    );
  }

  // a in (b,c) or a notin (b,c)
  const setMatch = /^([A-Za-z0-9_.\-/]+)\s+(in|notin)\s*\(([^)]*)\)$/.exec(clause);
  if (setMatch) {
    const [, labelKey, op, rawVals] = setMatch;
    const vals = rawVals.split(',').map(s => s.trim());
    const hasLabel = Boolean(
      o.metadata?.labels && Object.prototype.hasOwnProperty.call(o.metadata.labels, labelKey)
    );
    const labelVal = hasLabel ? String(o.metadata.labels[labelKey]) : undefined;
    if (op === 'in') {
      return hasLabel && labelVal !== undefined && vals.includes(labelVal);
    }
    return !hasLabel || (labelVal !== undefined && !vals.includes(labelVal));
  }

  // a!=b
  const neMatch = /^([A-Za-z0-9_.\-/]+)\s*!=\s*(.*)$/.exec(clause);
  if (neMatch) {
    const [, labelKey, val] = neMatch;
    const labelVal = o.metadata?.labels?.[labelKey];
    return labelVal === undefined ? true : String(labelVal) !== val.trim();
  }

  // a==b or a=b
  const eqMatch = /^([A-Za-z0-9_.\-/]+)\s*==?\s*(.*)$/.exec(clause);
  if (eqMatch) {
    const [, labelKey, val] = eqMatch;
    const hasLabel = Boolean(
      o.metadata?.labels && Object.prototype.hasOwnProperty.call(o.metadata.labels, labelKey)
    );
    return hasLabel && String(o.metadata.labels[labelKey]) === val.trim();
  }

  // a (existence)
  const existMatch = /^([A-Za-z0-9_.\-/]+)$/.exec(clause);
  if (existMatch) {
    const labelKey = existMatch[1];
    return Boolean(
      o.metadata?.labels && Object.prototype.hasOwnProperty.call(o.metadata.labels, labelKey)
    );
  }

  return false;
}

export function matchesLabelSelector(o: Obj, selector: string): boolean {
  const clauses = splitSelectorClauses(selector);
  return clauses.every(c => matchesLabelClause(o, c));
}

function getField(o: Obj, field: string): string | undefined {
  const val = field
    .split('.')
    .reduce<unknown>((v, k) => (v as Record<string, unknown> | null | undefined)?.[k], o);
  return val !== undefined && val !== null ? String(val) : undefined;
}

function matchesFieldClause(o: Obj, rawClause: string): boolean {
  const clause = rawClause.trim();
  if (!clause) return true;

  // field!=val
  const neMatch = /^([A-Za-z0-9_.:/-]+)\s*!=\s*(.*)$/.exec(clause);
  if (neMatch) {
    const [, field, val] = neMatch;
    return (getField(o, field) ?? '') !== val.trim();
  }

  // field==val or field=val
  const eqMatch = /^([A-Za-z0-9_.:/-]+)\s*==?\s*(.*)$/.exec(clause);
  if (eqMatch) {
    const [, field, val] = eqMatch;
    return (getField(o, field) ?? '') === val.trim();
  }

  return false;
}

export function matchesFieldSelector(o: Obj, selector: string): boolean {
  const clauses = selector
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return clauses.every(c => matchesFieldClause(o, c));
}

export interface FakeApiServerOptions {
  /** Requests without `Authorization: Bearer <token>` get 401. */
  token?: string;
  /** Paths (prefixes) that answer 403. */
  forbidden?: string[];
  /** Make `/apis/<group>/...` answer 503, like a down aggregated API. */
  brokenGroups?: string[];
  /** Make `/apis/<group>/v1` answer 504 this many times, then work: a gateway that gave up once. Read at each request. */
  flakyGroups?: Record<string, number>;
}

export class FakeApiServer {
  readonly requests: FakeRequest[] = [];
  private readonly objects = new Map<string, Obj[]>();
  private readonly watchers = new Set<{
    res: http.ServerResponse;
    resource: FakeResource;
    namespace?: string;
    name?: string;
    labelSelector?: string;
    fieldSelector?: string;
    includeObject?: boolean;
    matchedUids: Set<string>;
  }>();
  private server?: http.Server;
  private readonly sockets = new WebSocketServer({
    noServer: true,
    handleProtocols: protocols => (protocols.has('v4.channel.k8s.io') ? 'v4.channel.k8s.io' : false)
  });
  /** `namespace/pod` → its log, and who is following it. */
  private readonly logs = new Map<
    string,
    { text: string; previous?: string; followers: Set<http.ServerResponse> }
  >();
  /** What a command run without a terminal answers, by its argv. `hang` never answers (a command that does not end). */
  execScript?: (command: string[]) => {
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    hang?: boolean;
  };
  /** Every exec session opened, with what it was asked and what it was sent. */
  readonly execs: Array<{
    namespace: string;
    pod: string;
    query: Record<string, string | string[]>;
    stdin: string[];
    resizes: Array<{ width: number; height: number }>;
    socket: WebSocket;
  }> = [];
  private version = 100;
  /** The body of the latest PATCH, as sent. */
  lastPatchBody: any;
  /** What a rules review answers, and the namespaces it was asked about. */
  rbacRules: Obj[] = [{ verbs: ['get', 'list'], apiGroups: [''], resources: ['pods'] }];
  readonly rulesReviews: string[] = [];
  /** When set, every delete is refused (403) with this message. */
  deleteRefusal?: string;
  /** Every create (POST to a collection) that reached the server. */
  readonly creates: Array<{
    resource: string;
    namespace?: string;
    body: Obj;
    dryRun: boolean;
  }> = [];
  /** The content type of the latest PATCH. */
  lastPatchType = '';
  /** `namespace/pod:port` → a real TCP server the port-forward reaches. */
  private readonly forwards = new Map<string, number>();
  /** Port-forwards open right now. */
  openForwards = 0;
  /** Prometheus mock endpoints. */
  readonly prometheuses: Array<{
    namespace: string;
    name: string;
    port: number;
    responses: Record<
      string,
      | Array<[number, string]>
      | Array<{ metric?: Record<string, string>; values?: Array<[number, string]> }>
    >;
  }> = [];
  /** Every port-forward opened, as `namespace/pod:port`. */
  readonly forwarded: string[] = [];
  /** A server with no eviction API at all (older than 1.22): every eviction answers 404. */
  evictionUnsupported = false;
  /** `namespace/pod` names whose eviction a PodDisruptionBudget refuses (429). */
  readonly evictionBlocked = new Set<string>();
  /** `namespace/pod` names that are asked to leave but stay (their grace period) until `server.remove` is called. */
  readonly evictionLingers = new Set<string>();
  /** The next watch request is answered 410 Gone. */
  goneOnNextWatch = false;
  private isPaused = false;
  private heldRequests: Array<{ req: http.IncomingMessage; res: http.ServerResponse }> = [];
  private heldUpgrades: Array<{
    req: http.IncomingMessage;
    socket: Duplex;
    head: Buffer;
  }> = [];
  readonly resources: FakeResource[] = [...CORE];

  constructor(private readonly options: FakeApiServerOptions = {}) {
    for (const r of this.resources) this.objects.set(key(r), []);
    this.add(
      'clusterroles',
      {
        metadata: { name: 'uat:viewer' },
        rules: [{ apiGroups: [''], resources: ['pods'], verbs: ['get', 'list'] }]
      },
      'rbac.authorization.k8s.io'
    );
  }

  // ── Setup ─────────────────────────────────

  /** Serve one more kind (a resource the defaults do not have, a custom resource): discovery lists it and `add` can fill it. */
  addResource(resource: FakeResource): void {
    if (this.resources.some(r => key(r) === key(resource))) return;
    this.resources.push(resource);
    this.objects.set(key(resource), []);
  }

  async start(): Promise<string> {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    return this.url;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  /** Keep accepting TCP connections but never answer: holds the sockets. */
  pause(): void {
    this.isPaused = true;
  }

  /** Resume answering and release any held requests. */
  resume(): void {
    this.isPaused = false;
    const requests = this.heldRequests;
    this.heldRequests = [];
    for (const { req, res } of requests) {
      if (!res.writableEnded && !res.destroyed) {
        void this.handle(req, res);
      }
    }
    const upgrades = this.heldUpgrades;
    this.heldUpgrades = [];
    for (const { req, socket, head } of upgrades) {
      if (!socket.destroyed) {
        this.upgrade(req, socket, head);
      }
    }
  }

  async stop(): Promise<void> {
    this.isPaused = false;
    for (const { res } of this.heldRequests) {
      try {
        res.destroy();
      } catch {
        // ignore: the held request is already gone, and the fake is shutting down
      }
    }
    this.heldRequests = [];
    for (const { socket } of this.heldUpgrades) {
      try {
        socket.destroy();
      } catch {
        // ignore: the held upgrade is already gone, and the fake is shutting down
      }
    }
    this.heldUpgrades = [];
    this.dropWatchers();
    for (const client of this.sockets.clients) client.terminate();
    for (const log of this.logs.values()) for (const f of log.followers) f.end();
    await new Promise<void>(resolve =>
      this.server ? this.server.close(() => resolve()) : resolve()
    );
  }

  /** A kubeconfig that reaches this server. `extraUser` is raw YAML placed under `user:`. */
  kubeconfig(
    extraUser = `token: ${this.options.token ?? 'fake-token'}`,
    contextNamespace?: string
  ): string {
    return [
      'apiVersion: v1',
      'kind: Config',
      'current-context: fake',
      'clusters:',
      `  - name: fake-cluster`,
      `    cluster: { server: '${this.url}', insecure-skip-tls-verify: true }`,
      'users:',
      '  - name: fake-user',
      '    user:',
      ...extraUser.split('\n').map(line => `      ${line}`),
      'contexts:',
      `  - name: fake`,
      `    context: { cluster: fake-cluster, user: fake-user${contextNamespace ? `, namespace: ${contextNamespace}` : ''} }`
    ].join('\n');
  }

  // ── Data ──────────────────────────────────

  add(resource: string, object: Obj, group = ''): Obj {
    const info = this.resources.find(r => r.resource === resource && r.group === group)!;
    const stored = {
      apiVersion: group ? `${group}/${info.version}` : info.version,
      kind: info.kind,
      ...object,
      metadata: {
        uid: `uid-${resource}-${object.metadata.name}`,
        creationTimestamp: '2026-10-01T00:00:00Z',
        ...object.metadata,
        resourceVersion: String(++this.version)
      }
    };
    this.objects.get(key(info))!.push(stored);
    return stored;
  }

  /** Change an object and tell every watcher, as a real cluster does. */
  update(
    resource: string,
    namespace: string | undefined,
    name: string,
    change: (o: Obj) => void,
    group = ''
  ): void {
    const info = this.resources.find(r => r.resource === resource && r.group === group)!;
    const object = this.find(info, namespace, name)!;
    change(object);
    object.metadata.resourceVersion = String(++this.version);
    this.broadcast(info, 'MODIFIED', object);
  }

  remove(resource: string, namespace: string | undefined, name: string, group = ''): void {
    const decName = decodeURIComponent(name);
    const decNs = namespace ? decodeURIComponent(namespace) : undefined;
    const info = this.resources.find(r => r.resource === resource && r.group === group)!;
    const list = this.objects.get(key(info))!;
    const index = list.findIndex(
      o =>
        (o.metadata.name === name || o.metadata.name === decName) &&
        (!info.namespaced || o.metadata.namespace === namespace || o.metadata.namespace === decNs)
    );
    if (index === -1) return;
    const [object] = list.splice(index, 1);
    object.metadata.resourceVersion = String(++this.version);
    this.broadcast(info, 'DELETED', object);
  }

  publishAdded(resource: string, object: Obj, group = ''): void {
    const stored = this.add(resource, object, group);
    const info = this.resources.find(r => r.resource === resource && r.group === group)!;
    this.broadcast(info, 'ADDED', stored);
  }

  /** A bookmark with a newer version, as a real server sends to keep watchers current. */
  bookmark(resource: string, group = ''): void {
    const info = this.resources.find(r => r.resource === resource && r.group === group)!;
    const frame = JSON.stringify({
      type: 'BOOKMARK',
      object: { kind: 'Table', metadata: { resourceVersion: String(++this.version) } }
    });
    for (const w of this.watchers) if (w.resource === info) w.res.write(`${frame}\n`);
  }

  /** Add a Prometheus Service and its query mock responses. */
  addPrometheus(spec: FakePrometheusSpec): void {
    const port = spec.port ?? 9090;
    this.prometheuses.push({
      namespace: spec.namespace,
      name: spec.name,
      port,
      responses: spec.responses ?? {}
    });
    this.add('services', {
      metadata: {
        name: spec.name,
        namespace: spec.namespace,
        labels: spec.labels ?? { 'app.kubernetes.io/name': 'prometheus' }
      },
      spec: {
        ports: [{ name: 'web', port }]
      }
    });
  }

  /** Let a port-forward to `pod:port` reach a TCP server on this machine. */
  forwardTo(namespace: string, pod: string, port: number, tcpPort: number): void {
    this.forwards.set(`${namespace}/${pod}:${port}`, tcpPort);
  }

  /** The log `kubectl logs` would print. */
  setLog(namespace: string, pod: string, text: string, previous?: string): void {
    const existing = this.logs.get(`${namespace}/${pod}`);
    this.logs.set(`${namespace}/${pod}`, {
      text,
      previous,
      followers: existing?.followers ?? new Set()
    });
  }

  /** A line the pod prints now; followers get it as it happens. */
  appendLog(namespace: string, pod: string, line: string): void {
    const log = this.logs.get(`${namespace}/${pod}`) ?? {
      text: '',
      followers: new Set<http.ServerResponse>()
    };
    log.text += `${line}\n`;
    this.logs.set(`${namespace}/${pod}`, log);
    for (const f of log.followers) f.write(`${line}\n`);
  }

  /**
   * Exec over WebSocket in the `v4.channel.k8s.io` framing: the first byte of a frame is the channel
   * (0 stdin, 1 stdout, 2 stderr, 3 status, 4 resize). The "container" echoes stdin back, and a line
   * `exit` ends it with a Success status.
   */
  private upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    if (this.isPaused) {
      this.heldUpgrades.push({ req, socket, head });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://fake');
    this.requests.push({
      method: 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      accept: String(req.headers.accept ?? ''),
      authorization: req.headers.authorization
    });
    const forward = /^\/api\/v1\/namespaces\/([^/]+)\/pods\/([^/]+)\/portforward$/.exec(
      url.pathname
    );
    if (forward && this.options.forbidden?.some(prefix => url.pathname.startsWith(prefix))) {
      // A login without `pods/portforward`: the upgrade is refused, as the API server does.
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if (
      forward &&
      !(this.options.token && req.headers.authorization !== `Bearer ${this.options.token}`)
    ) {
      this.portForward(
        req,
        socket,
        head,
        forward[1],
        forward[2],
        Number(url.searchParams.get('ports'))
      );
      return;
    }
    const m = /^\/api\/v1\/namespaces\/([^/]+)\/pods\/([^/]+)\/exec$/.exec(url.pathname);
    const unauthorized =
      this.options.token && req.headers.authorization !== `Bearer ${this.options.token}`;
    if (!m || unauthorized) {
      socket.write(`HTTP/1.1 ${unauthorized ? '401 Unauthorized' : '404 Not Found'}\r\n\r\n`);
      socket.destroy();
      return;
    }
    const query: Record<string, string | string[]> = {};
    for (const key of new Set(url.searchParams.keys())) {
      const all = url.searchParams.getAll(key);
      query[key] = all.length > 1 ? all : all[0];
    }
    this.sockets.handleUpgrade(req, socket, head, ws => {
      const session = {
        namespace: m[1],
        pod: m[2],
        query,
        stdin: [] as string[],
        resizes: [] as Array<{ width: number; height: number }>,
        socket: ws
      };
      this.execs.push(session);
      const frame = (channel: number, data: Buffer | string) =>
        ws.send(Buffer.concat([Buffer.from([channel]), Buffer.from(data)]));
      // A command without a terminal (the assistant's one-shot exec) runs at once and answers by its script.
      if (query.tty === 'false') {
        const command = ([] as string[]).concat(query.command ?? []);
        const answer = this.execScript?.(command) ?? { stdout: `${command.join(' ')}\n` };
        if (answer.hang) return;
        if (answer.stdout) frame(1, answer.stdout);
        if (answer.stderr) frame(2, answer.stderr);
        const code = answer.exitCode ?? 0;
        frame(
          3,
          JSON.stringify(
            code === 0
              ? { kind: 'Status', status: 'Success' }
              : {
                  kind: 'Status',
                  status: 'Failure',
                  message: `command terminated with exit code ${code}`,
                  reason: 'NonZeroExitCode',
                  details: { causes: [{ reason: 'ExitCode', message: String(code) }] }
                }
          )
        );
        ws.close();
        return;
      }
      frame(1, 'connected\r\n');
      ws.on('message', raw => {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
        const channel = buf[0];
        const payload = buf.subarray(1);
        if (channel === 4) {
          session.resizes.push(JSON.parse(payload.toString()));
        } else if (channel === 0) {
          const text = payload.toString();
          session.stdin.push(text);
          frame(1, text);
          const exit = /^exit(?: (\d+))?$/.exec(text.trim());
          if (exit) {
            const code = Number(exit[1] ?? 0);
            // As the API server reports it: a non-zero exit is a Failure that carries the code.
            frame(
              3,
              JSON.stringify(
                code === 0
                  ? { kind: 'Status', status: 'Success' }
                  : {
                      kind: 'Status',
                      status: 'Failure',
                      message: `command terminated with exit code ${code}`,
                      reason: 'NonZeroExitCode',
                      details: { causes: [{ reason: 'ExitCode', message: String(code) }] }
                    }
              )
            );
            ws.close();
          }
        }
      });
    });
  }

  /**
   * Port-forward over WebSocket (`v4.channel.k8s.io`): channel 0 carries data to the pod, 1 its errors; the first
   * frame on each is the port number, little-endian. The "pod" is a TCP server named by `forwardTo`.
   */
  private portForward(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    namespace: string,
    pod: string,
    port: number
  ): void {
    const tcpPort = this.forwards.get(`${namespace}/${pod}:${port}`);
    if (tcpPort === undefined) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    this.sockets.handleUpgrade(req, socket, head, ws => {
      this.forwarded.push(`${namespace}/${pod}:${port}`);
      this.openForwards++;
      ws.on('close', () => this.openForwards--);
      const portBytes = Buffer.from([port & 0xff, port >> 8]);
      const frame = (channel: number, data: Buffer) =>
        ws.send(Buffer.concat([Buffer.from([channel]), data]));
      frame(0, portBytes);
      frame(1, portBytes);
      const tcp = net.connect(tcpPort, '127.0.0.1');
      tcp.on('data', chunk => frame(0, chunk));
      tcp.on('close', () => ws.close());
      // What a real pod's forward reports when nothing listens: on the error channel, then the end.
      tcp.on('error', err => {
        frame(1, Buffer.from(`connection refused: ${err.message}`));
        ws.close();
      });
      ws.on('message', raw => {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
        if (buf[0] === 0) tcp.write(buf.subarray(1));
      });
      ws.on('close', () => tcp.destroy());
    });
  }

  dropWatchers(): void {
    for (const w of this.watchers) w.res.end();
    this.watchers.clear();
  }

  get watcherCount(): number {
    return this.watchers.size;
  }

  private find(info: FakeResource, namespace: string | undefined, name: string): Obj | undefined {
    const decName = decodeURIComponent(name);
    const decNs = namespace ? decodeURIComponent(namespace) : undefined;
    return this.objects
      .get(key(info))!
      .find(
        o =>
          (o.metadata.name === name || o.metadata.name === decName) &&
          (!info.namespaced || o.metadata.namespace === namespace || o.metadata.namespace === decNs)
      );
  }

  // ── Tables ────────────────────────────────

  private columns(info: FakeResource): Array<{ name: string; type: string; priority?: number }> {
    switch (info.resource) {
      case 'pods':
        return [
          { name: 'Name', type: 'string' },
          { name: 'Ready', type: 'string' },
          { name: 'Status', type: 'string' },
          { name: 'Restarts', type: 'integer' },
          { name: 'Node', type: 'string', priority: 1 }
        ];
      case 'deployments':
        return [
          { name: 'Name', type: 'string' },
          { name: 'Ready', type: 'string' },
          { name: 'Up-to-date', type: 'integer' }
        ];
      case 'widgets':
        return [
          { name: 'Name', type: 'string' },
          { name: 'Size', type: 'string' }
        ];
      default:
        return [{ name: 'Name', type: 'string' }];
    }
  }

  private cells(info: FakeResource, o: Obj): unknown[] {
    switch (info.resource) {
      case 'pods':
        return [
          o.metadata.name,
          o.status?.ready ?? '1/1',
          o.status?.phase ?? 'Running',
          o.status?.restarts ?? 0,
          o.spec?.nodeName ?? ''
        ];
      case 'deployments':
        return [
          o.metadata.name,
          `${o.status?.readyReplicas ?? 0}/${o.spec?.replicas ?? 1}`,
          o.status?.updatedReplicas ?? 0
        ];
      case 'widgets':
        return [o.metadata.name, o.spec?.size ?? 'm'];
      default:
        return [o.metadata.name];
    }
  }

  private row(info: FakeResource, o: Obj, fullObject = false) {
    const { name, namespace, uid, resourceVersion } = o.metadata;
    return {
      cells: this.cells(info, o),
      object: fullObject
        ? o
        : {
            kind: 'PartialObjectMetadata',
            apiVersion: 'meta.k8s.io/v1',
            metadata: { name, ...(namespace ? { namespace } : {}), uid, resourceVersion }
          }
    };
  }

  private matchesWatcher(
    w: {
      resource: FakeResource;
      namespace?: string;
      name?: string;
      labelSelector?: string;
      fieldSelector?: string;
    },
    info: FakeResource,
    object: Obj
  ): boolean {
    if (w.resource !== info) return false;
    if (w.namespace && object.metadata.namespace !== w.namespace) return false;
    if (w.name && object.metadata.name !== w.name) return false;
    if (w.labelSelector && !matchesLabelSelector(object, w.labelSelector)) return false;
    if (w.fieldSelector && !matchesFieldSelector(object, w.fieldSelector)) return false;
    return true;
  }

  private sendWatchFrame(
    w: { res: http.ServerResponse; includeObject?: boolean },
    info: FakeResource,
    type: string,
    object: Obj
  ): void {
    const table = {
      kind: 'Table',
      apiVersion: 'meta.k8s.io/v1',
      metadata: {},
      rows: [this.row(info, object, w.includeObject)]
    };
    w.res.write(`${JSON.stringify({ type, object: table })}\n`);
  }

  private broadcast(info: FakeResource, type: string, object: Obj): void {
    for (const w of this.watchers) {
      if (w.resource !== info) continue;
      const matchesNow = this.matchesWatcher(w, info, object);
      const matchedBefore = w.matchedUids.has(object.metadata.uid);

      if (type === 'DELETED') {
        if (matchedBefore || matchesNow) {
          w.matchedUids.delete(object.metadata.uid);
          this.sendWatchFrame(w, info, 'DELETED', object);
        }
        continue;
      }

      if (matchesNow) {
        w.matchedUids.add(object.metadata.uid);
        const eventType = !matchedBefore && type === 'MODIFIED' ? 'ADDED' : type;
        this.sendWatchFrame(w, info, eventType, object);
      } else if (matchedBefore) {
        w.matchedUids.delete(object.metadata.uid);
        this.sendWatchFrame(w, info, 'DELETED', object);
      }
    }
  }

  // ── Writes ────────────────────────────────

  /** Patch `target` with `patch`: objects merge key by key, anything else (arrays, scalars) is replaced. */
  private merge(target: Obj, patch: Obj): void {
    for (const [k, v] of Object.entries(patch)) {
      if (
        v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        target[k] &&
        typeof target[k] === 'object'
      ) {
        this.merge(target[k], v as Obj);
      } else if (v === null) delete target[k];
      else target[k] = v;
    }
  }

  /**
   * A strategic merge patch, the way the API server applies it to the lists it merges by key: an item is matched
   * by its key, patched in place, or removed by `$patch: delete`; any other list is replaced.
   */
  private strategicMerge(target: Obj, patch: Obj): void {
    const keys: Record<string, string> = {
      containers: 'name',
      initContainers: 'name',
      volumes: 'name',
      env: 'name',
      volumeMounts: 'mountPath',
      imagePullSecrets: 'name'
    };
    for (const [k, v] of Object.entries(patch)) {
      const key =
        keys[k] ??
        (k === 'ports' ? (target[k]?.[0]?.containerPort ? 'containerPort' : 'port') : undefined);
      if (v === null) delete target[k];
      else if (Array.isArray(v) && key && Array.isArray(target[k])) {
        for (const item of v as Obj[]) {
          const index = (target[k] as Obj[]).findIndex(t => t[key] === item[key]);
          if (item.$patch === 'delete') {
            if (index >= 0) (target[k] as Obj[]).splice(index, 1);
          } else if (index >= 0) this.strategicMerge((target[k] as Obj[])[index], item);
          else (target[k] as Obj[]).push(item);
        }
      } else if (
        v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        target[k] &&
        typeof target[k] === 'object'
      ) {
        this.strategicMerge(target[k], v as Obj);
      } else target[k] = v;
    }
  }

  /** The routes that change things. Returns whether it answered. */
  private write(
    req: http.IncomingMessage,
    path: string,
    query: Record<string, string>,
    body: any,
    send: (code: number, body: unknown) => void,
    status: (code: number, reason: string, message: string) => void
  ): boolean {
    const m =
      /^\/(?:api\/v1|apis\/([^/]+)\/v1(?:beta1)?)(?:\/namespaces\/([^/]+))?\/([^/]+)\/([^/]+)(?:\/(scale|eviction))?$/.exec(
        path
      );
    if (!m || !['PATCH', 'PUT', 'DELETE', 'POST'].includes(req.method ?? '')) return false;
    const [, group = '', namespace, resource, name, sub] = m;
    const info = this.resources.find(r => r.resource === resource && r.group === group);
    if (!info) return false;
    const object = this.find(info, namespace, name);
    if (!object) {
      // Server-side apply creates what is not there yet.
      if (
        req.method === 'PATCH' &&
        String(req.headers['content-type'] ?? '').includes('apply-patch')
      ) {
        this.lastPatchBody = body;
        this.lastPatchType = String(req.headers['content-type']);
        if (query.dryRun === 'All') {
          send(200, body);
          return true;
        }
        this.add(resource, { ...body, metadata: { ...body.metadata, namespace } }, group);
        send(201, this.find(info, namespace, name));
        return true;
      }
      status(404, 'NotFound', `${resource} "${name}" not found`);
      return true;
    }

    if (req.method === 'POST' && sub === 'eviction') {
      if (this.evictionUnsupported) {
        status(404, 'NotFound', 'the server could not find the requested resource');
        return true;
      }
      if (this.evictionBlocked.has(`${namespace}/${name}`)) {
        status(
          429,
          'TooManyRequests',
          "Cannot evict pod as it would violate the pod's disruption budget."
        );
        return true;
      }
      if (!this.evictionLingers.has(`${namespace}/${name}`)) {
        this.remove(resource, namespace, name, group);
      }
      send(201, { kind: 'Status', status: 'Success' });
      return true;
    }
    if (req.method === 'DELETE') {
      if (this.deleteRefusal) {
        status(403, 'Forbidden', this.deleteRefusal);
        return true;
      }
      if (query.dryRun !== 'All') this.remove(resource, namespace, name, group);
      send(200, { kind: 'Status', status: 'Success' });
      return true;
    }
    if (req.method === 'PUT') {
      this.lastPatchBody = body;
      const sent = body?.metadata?.resourceVersion;
      if (!sent || sent !== object.metadata.resourceVersion) {
        status(
          409,
          'Conflict',
          `Operation cannot be fulfilled on ${resource} "${name}": the object has been modified`
        );
        return true;
      }
      const next = { ...body, metadata: { ...object.metadata, ...body.metadata } };
      if (query.dryRun === 'All') {
        send(200, next);
        return true;
      }
      this.update(
        resource,
        namespace,
        name,
        o => {
          const keep = { uid: o.metadata.uid, creationTimestamp: o.metadata.creationTimestamp };
          for (const k of Object.keys(o)) delete o[k];
          Object.assign(o, body, { metadata: { ...body.metadata, ...keep } });
        },
        group
      );
      send(200, this.find(info, namespace, name));
      return true;
    }
    if (req.method !== 'PATCH') return false;

    const type = String(req.headers['content-type'] ?? '');
    this.lastPatchBody = body;
    this.lastPatchType = type;
    const merge = (target: Obj) =>
      type.includes('strategic-merge-patch')
        ? this.strategicMerge(target, body)
        : this.merge(target, body);
    if (type.includes('apply-patch')) {
      const sent = body?.metadata?.resourceVersion;
      if (sent && sent !== object.metadata.resourceVersion) {
        status(
          409,
          'Conflict',
          `Operation cannot be fulfilled on ${resource} "${name}": the object has been modified`
        );
        return true;
      }
      const next = structuredClone(object);
      this.merge(next, body);
      if (query.dryRun === 'All') {
        send(200, next);
        return true;
      }
      this.update(resource, namespace, name, o => this.merge(o, body), group);
      send(200, this.find(info, namespace, name));
      return true;
    }
    // merge-patch and strategic-merge-patch, to the object or to its scale
    if (sub === 'scale') {
      this.update(
        resource,
        namespace,
        name,
        o => (o.spec = { ...o.spec, replicas: body?.spec?.replicas }),
        group
      );
      send(200, { kind: 'Scale', spec: { replicas: body?.spec?.replicas } });
      return true;
    }
    if (query.dryRun === 'All') {
      const next = structuredClone(object);
      merge(next);
      send(200, next);
      return true;
    }
    this.update(resource, namespace, name, o => merge(o), group);
    send(200, this.find(info, namespace, name));
    return true;
  }

  // ── HTTP ──────────────────────────────────

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (this.isPaused) {
      this.heldRequests.push({ req, res });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://fake');
    const query = Object.fromEntries(url.searchParams);
    this.requests.push({
      method: req.method ?? 'GET',
      path: url.pathname,
      query,
      accept: String(req.headers.accept ?? ''),
      authorization: req.headers.authorization
    });

    const send = (status: number, body: unknown, type = 'application/json') => {
      res.statusCode = status;
      res.setHeader('content-type', type);
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const status = (code: number, reason: string, message: string) =>
      send(code, { kind: 'Status', apiVersion: 'v1', status: 'Failure', code, reason, message });

    if (this.options.token && req.headers.authorization !== `Bearer ${this.options.token}`) {
      return status(401, 'Unauthorized', 'Unauthorized');
    }
    const path = url.pathname;
    if (this.options.forbidden?.some(prefix => path.startsWith(prefix))) {
      return status(403, 'Forbidden', `forbidden: User "fake" cannot access ${path}`);
    }

    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body: any;
    if (raw) {
      if (req.headers['content-type']?.includes('application/x-www-form-urlencoded')) {
        body = Object.fromEntries(new URLSearchParams(raw));
      } else {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
    }

    if (path === '/version')
      return send(200, { major: '1', minor: '30', gitVersion: 'v1.30.4-fake' });
    if (path === '/api') return send(200, { kind: 'APIVersions', versions: ['v1'] });
    if (path === '/apis') {
      const groups = [...new Set(this.resources.filter(r => r.group).map(r => r.group))];
      return send(200, {
        kind: 'APIGroupList',
        groups: groups.map(name => ({
          name,
          preferredVersion: { groupVersion: `${name}/v1`, version: 'v1' }
        }))
      });
    }
    const listing = /^\/apis?\/(?:([^/]+)\/)?v1$/.exec(path);
    if (listing) {
      const group = path.startsWith('/apis/') ? listing[1] : '';
      const flaky = this.options.flakyGroups;
      if (flaky && (flaky[group] ?? 0) > 0) {
        flaky[group] -= 1;
        return status(504, 'Timeout', 'the gateway gave up');
      }
      if (this.options.brokenGroups?.includes(group))
        return status(
          503,
          'ServiceUnavailable',
          'the server is currently unable to handle the request'
        );
      return send(200, {
        kind: 'APIResourceList',
        groupVersion: group ? `${group}/v1` : 'v1',
        resources: [
          ...this.resources
            .filter(r => r.group === group)
            .flatMap(r => [
              {
                name: r.resource,
                singularName: r.kind.toLowerCase(),
                namespaced: r.namespaced,
                kind: r.kind,
                verbs: r.verbs ?? ['get', 'list', 'watch'],
                shortNames: r.shortNames
              },
              {
                name: `${r.resource}/status`,
                namespaced: r.namespaced,
                kind: r.kind,
                verbs: ['get']
              }
            ])
        ]
      });
    }

    if (req.method === 'POST' && path === '/apis/authentication.k8s.io/v1/selfsubjectreviews') {
      return send(200, { status: { userInfo: { username: 'fake-user' } } });
    }
    if (
      req.method === 'POST' &&
      path === '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews'
    ) {
      const allowed =
        !this.options.forbidden?.includes('/api/v1/namespaces') ||
        body?.spec?.resourceAttributes?.resource !== 'namespaces';
      return send(200, { status: { allowed } });
    }

    if (req.method === 'POST' && path === '/apis/authorization.k8s.io/v1/selfsubjectrulesreviews') {
      this.rulesReviews.push(body?.spec?.namespace);
      return send(200, {
        status: {
          resourceRules: this.rbacRules,
          nonResourceRules: [{ verbs: ['get'], nonResourceURLs: ['/healthz'] }],
          incomplete: false
        }
      });
    }

    // ── Create: POST to a collection ──
    const collection =
      /^\/(?:api\/v1|apis\/([^/]+)\/v1(?:beta1)?)(?:\/namespaces\/([^/]+))?\/([^/]+)$/.exec(path);
    if (req.method === 'POST' && collection) {
      const [, group = '', namespace, resource] = collection;
      const info = this.resources.find(r => r.resource === resource && r.group === group);
      if (info) {
        const name = body?.metadata?.name;
        if (!name) return status(422, 'Invalid', 'metadata.name: Required value');
        if (this.find(info, namespace, name)) {
          return status(409, 'AlreadyExists', `${resource} "${name}" already exists`);
        }
        this.creates.push({ resource, namespace, body, dryRun: query.dryRun === 'All' });
        if (query.dryRun === 'All')
          return send(201, { ...body, metadata: { ...body.metadata, uid: 'dry' } });
        const stored = this.add(
          resource,
          { ...body, metadata: { ...body.metadata, namespace } },
          group
        );
        return send(201, stored);
      }
    }

    // ── Changes: patch, delete, scale and evict ──
    const write = this.write(req, path, query, body, send, status);
    if (write) return;

    const logRoute = /^\/api\/v1\/namespaces\/([^/]+)\/pods\/([^/]+)\/log$/.exec(path);
    if (logRoute) {
      const [, ns, pod] = logRoute;
      const log = this.logs.get(`${ns}/${pod}`);
      if (
        !this.find(
          this.resources.find(r => r.resource === 'pods')!,
          ns,
          pod
        )
      ) {
        return status(404, 'NotFound', `pods "${pod}" not found`);
      }
      let text = query.previous === 'true' ? (log?.previous ?? '') : (log?.text ?? '');
      if (query.previous === 'true' && log?.previous === undefined) {
        return status(400, 'BadRequest', 'previous terminated container not found');
      }
      if (query.tailLines)
        text = text.split('\n').filter(Boolean).slice(-Number(query.tailLines)).join('\n') + '\n';
      res.statusCode = 200;
      res.setHeader('content-type', 'text/plain');
      if (query.follow !== 'true') {
        res.end(text);
        return;
      }
      res.flushHeaders();
      res.write(text);
      const entry = log ?? { text: '', followers: new Set<http.ServerResponse>() };
      this.logs.set(`${ns}/${pod}`, entry);
      entry.followers.add(res);
      res.on('close', () => entry.followers.delete(res));
      return;
    }

    // ── Prometheus proxy route ──
    const proxyMatch =
      /^\/api\/v1\/namespaces\/([^/]+)\/services\/([^/]+)\/proxy(.*)\/api\/v1\/(query|query_range)$/.exec(
        path
      );
    if (proxyMatch) {
      const [, ns, serviceRef, _prefix, endpoint] = proxyMatch;
      let serviceName = serviceRef;
      let servicePort: number | undefined;
      if (serviceRef.includes(':')) {
        const parts = serviceRef.split(':');
        serviceName = parts.length >= 2 ? parts[1] : serviceRef;
        servicePort = parts.length >= 3 ? Number(parts[2]) : undefined;
      }
      const svcInfo = this.resources.find(r => r.resource === 'services');
      const svcObj = svcInfo ? this.find(svcInfo, ns, serviceName) : undefined;
      const prom = this.prometheuses.find(
        p =>
          p.namespace === ns && p.name === serviceName && (!servicePort || p.port === servicePort)
      );
      if (!svcObj || !prom) {
        return status(404, 'NotFound', `Service "${serviceName}" not found in namespace "${ns}"`);
      }
      const q = (query.query ??
        (body && typeof body === 'object' ? (body.query as string) : '') ??
        '') as string;
      let matchedPoints:
        | Array<[number, string]>
        | Array<{ metric?: Record<string, string>; values?: Array<[number, string]> }>
        | undefined;
      for (const [substr, pts] of Object.entries(prom.responses).sort(
        (a, b) => b[0].length - a[0].length
      )) {
        if (q.includes(substr)) {
          matchedPoints = pts;
          break;
        }
      }
      if (matchedPoints) {
        let result:
          | NonNullable<typeof matchedPoints>
          | Array<{ metric: Record<string, never>; values: NonNullable<typeof matchedPoints> }>;
        if (
          Array.isArray(matchedPoints) &&
          matchedPoints.length > 0 &&
          !Array.isArray(matchedPoints[0])
        ) {
          result = matchedPoints;
        } else {
          result = [{ metric: {}, values: matchedPoints }];
        }
        return send(200, {
          status: 'success',
          data: {
            resultType: 'matrix',
            result
          }
        });
      }
      if (endpoint === 'query') {
        return send(200, {
          status: 'success',
          data: {
            resultType: 'vector',
            result: [{ metric: {}, value: [Math.floor(Date.now() / 1000), '1'] }]
          }
        });
      }
      return send(200, {
        status: 'success',
        data: {
          resultType: 'matrix',
          result: []
        }
      });
    }

    // /api/v1[/namespaces/{ns}]/{resource}[/{name}]  and  /apis/{group}/v1[/namespaces/{ns}]/{resource}[/{name}]
    const m =
      /^\/(?:api\/v1|apis\/([^/]+)\/v1(?:beta1)?)(?:\/namespaces\/([^/]+))?\/([^/]+)(?:\/([^/]+))?$/.exec(
        path
      );
    if (!m) return status(404, 'NotFound', `no route for ${path}`);
    const [, group = '', namespace, resource, name] = m;
    let info = this.resources.find(r => r.resource === resource && r.group === group);
    // `/api/v1/namespaces/payments` is the namespace named payments, not a namespaced listing.
    if (!info && resource === 'namespaces')
      info = this.resources.find(r => r.resource === 'namespaces');
    if (!info) return status(404, 'NotFound', `the server could not find the requested resource`);

    if (name) {
      const object = this.find(info, namespace, name);
      return object
        ? send(200, object)
        : status(404, 'NotFound', `${resource} "${name}" not found`);
    }

    const inScope = (o: Obj) => !namespace || o.metadata.namespace === namespace;
    let items = this.objects.get(key(info))!.filter(inScope);
    if (query.labelSelector) {
      items = items.filter(o => matchesLabelSelector(o, query.labelSelector));
    }
    if (query.fieldSelector) {
      items = items.filter(o => matchesFieldSelector(o, query.fieldSelector));
    }

    if (query.watch === 'true') {
      if (this.goneOnNextWatch) {
        this.goneOnNextWatch = false;
        return status(410, 'Expired', 'too old resource version');
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.flushHeaders();
      let nameFilter: string | undefined;
      if (query.fieldSelector) {
        for (const clause of query.fieldSelector.split(',')) {
          const eqMatch = /^metadata\.name==?(.*)$/.exec(clause.trim());
          if (eqMatch) nameFilter = eqMatch[1].trim();
        }
      }
      const watcherFilter = {
        resource: info,
        namespace,
        name: nameFilter,
        labelSelector: query.labelSelector,
        fieldSelector: query.fieldSelector
      };
      const matching = this.objects
        .get(key(info))!
        .filter(o => this.matchesWatcher(watcherFilter, info, o));
      const watcher = {
        res,
        ...watcherFilter,
        includeObject: query.includeObject === 'Object',
        matchedUids: new Set(matching.map(o => o.metadata.uid))
      };
      this.watchers.add(watcher);
      res.on('close', () => this.watchers.delete(watcher));
      return;
    }

    const offset = Number(query.continue ?? 0);
    const limit = Number(query.limit ?? items.length);
    const page = items.slice(offset, offset + limit);
    const more = offset + limit < items.length;
    const meta = {
      resourceVersion: String(this.version),
      ...(more
        ? { continue: String(offset + limit), remainingItemCount: items.length - offset - limit }
        : {})
    };
    if (req.headers.accept?.includes('as=PartialObjectMetadataList')) {
      return send(200, {
        kind: 'PartialObjectMetadataList',
        apiVersion: 'meta.k8s.io/v1',
        metadata: meta,
        items: page.map(o => ({
          kind: 'PartialObjectMetadata',
          apiVersion: 'meta.k8s.io/v1',
          metadata: {
            name: o.metadata.name,
            ...(o.metadata.namespace ? { namespace: o.metadata.namespace } : {}),
            uid: o.metadata.uid,
            ...(o.metadata.labels ? { labels: o.metadata.labels } : {})
          }
        }))
      });
    }
    if (req.headers.accept?.includes('as=Table')) {
      const full = query.includeObject === 'Object';
      return send(200, {
        kind: 'Table',
        apiVersion: 'meta.k8s.io/v1',
        metadata: meta,
        columnDefinitions: this.columns(info),
        rows: page.map(o => this.row(info, o, full))
      });
    }
    return send(200, { kind: `${info.kind}List`, apiVersion: 'v1', metadata: meta, items: page });
  }
}
