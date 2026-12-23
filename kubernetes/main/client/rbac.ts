import type {
  KubeAccessAnswer,
  KubeAccessCheck,
  KubeRbacRule,
  KubeRbacRules,
  KubeRbacSubject,
  KubeRbacWhoCan
} from '@ext/kubernetes/shared/types';
import { KubeApiError } from './errors';
import type { KubeHttp } from './http';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

type Obj = Record<string, unknown>;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const objects = (value: unknown): Obj[] => (Array.isArray(value) ? value.filter(isRecord) : []);

const DNS = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const TOKEN = /^[A-Za-z0-9*._:/-]{1,253}$/;

function checkQuery(check: KubeAccessCheck): void {
  if (!TOKEN.test(check.verb ?? '') || !TOKEN.test(check.resource ?? '')) {
    throw new KubeApiError('Choose a verb and a resource.');
  }
  if ((check.group ?? '') !== '' && !TOKEN.test(check.group)) {
    throw new KubeApiError('That is not an API group.');
  }
  for (const value of [check.namespace, check.name, check.subresource]) {
    if (value && !TOKEN.test(value)) throw new KubeApiError('That is not a name.');
  }
}

/** What the signed-in account may do in a namespace (or cluster-wide with an empty one). */
export async function rulesReview(http: KubeHttp, namespace: string): Promise<KubeRbacRules> {
  if (namespace && !DNS.test(namespace)) throw new KubeApiError('That is not a namespace.');
  // The API refuses an empty namespace for this review: "default" answers for the cluster-wide rules too.
  const asked = namespace || 'default';
  const review = await http.json<{ status?: Obj }>({
    method: 'POST',
    path: '/apis/authorization.k8s.io/v1/selfsubjectrulesreviews',
    body: {
      apiVersion: 'authorization.k8s.io/v1',
      kind: 'SelfSubjectRulesReview',
      spec: { namespace: asked }
    }
  });
  const status = review.status ?? {};
  const rules: KubeRbacRule[] = objects(status.resourceRules).map(rule => ({
    verbs: strings(rule.verbs),
    apiGroups: strings(rule.apiGroups),
    resources: strings(rule.resources),
    resourceNames: strings(rule.resourceNames)
  }));
  return {
    namespace,
    rules,
    nonResourceRules: objects(status.nonResourceRules).map(rule => ({
      verbs: strings(rule.verbs),
      urls: strings(rule.nonResourceURLs)
    })),
    incomplete: status.incomplete === true,
    ...(typeof status.evaluationError === 'string' && status.evaluationError
      ? { evaluationError: status.evaluationError }
      : {})
  };
}

/** One check: may the signed-in account do this? */
export async function canI(http: KubeHttp, check: KubeAccessCheck): Promise<KubeAccessAnswer> {
  checkQuery(check);
  const review = await http.json<{ status?: { allowed?: boolean; reason?: string } }>({
    method: 'POST',
    path: '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews',
    body: {
      apiVersion: 'authorization.k8s.io/v1',
      kind: 'SelfSubjectAccessReview',
      spec: {
        resourceAttributes: {
          verb: check.verb,
          group: check.group ?? '',
          resource: check.resource,
          ...(check.subresource ? { subresource: check.subresource } : {}),
          ...(check.namespace ? { namespace: check.namespace } : {}),
          ...(check.name ? { name: check.name } : {})
        }
      }
    }
  });
  return {
    allowed: review.status?.allowed === true,
    ...(review.status?.reason ? { reason: review.status.reason } : {})
  };
}

// ── who can ──────────────────────────────────

interface Role {
  kind: 'Role' | 'ClusterRole';
  namespace?: string;
  name: string;
  rules: Obj[];
}

interface Binding {
  kind: 'RoleBinding' | 'ClusterRoleBinding';
  namespace?: string;
  name: string;
  roleKind: string;
  roleName: string;
  subjects: Obj[];
}

/** The part of a rule that matches this check: nothing, the whole kind, or only some named objects. */
function ruleGrants(rule: Obj, check: KubeAccessCheck): { names?: string[] } | undefined {
  const verbs = strings(rule.verbs);
  const groups = strings(rule.apiGroups);
  const resources = strings(rule.resources);
  if (!verbs.includes('*') && !verbs.includes(check.verb)) return undefined;
  if (!groups.includes('*') && !groups.includes(check.group ?? '')) return undefined;
  const wanted = check.subresource ? `${check.resource}/${check.subresource}` : check.resource;
  const resourceMatches = resources.some(
    r =>
      r === '*' ||
      r === wanted ||
      (check.subresource && (r === `*/${check.subresource}` || r === `${check.resource}/*`))
  );
  if (!resourceMatches) return undefined;
  const names = strings(rule.resourceNames);
  if (names.length === 0) return {};
  // A rule for named objects: it answers a check for one of them, and "some" for a check about the kind.
  if (check.name) return names.includes(check.name) ? {} : undefined;
  return { names };
}

/**
 * Who can do `check`, from the roles and bindings of the cluster (pure: the caller reads them). A
 * ClusterRoleBinding reaches every namespace; a RoleBinding only its own, so it counts for a namespaced check in
 * that namespace and never for a cluster-wide one. `system:masters` can do anything and is always listed.
 */
export function evaluateWhoCan(
  check: KubeAccessCheck,
  roles: Role[],
  bindings: Binding[]
): KubeRbacSubject[] {
  const byKey = new Map<string, KubeRbacSubject>();
  const add = (subject: Obj, via: string, names?: string[], fallbackNamespace?: string) => {
    const kind = subject.kind as KubeRbacSubject['kind'];
    if (kind !== 'User' && kind !== 'Group' && kind !== 'ServiceAccount') return;
    const name = String(subject.name ?? '');
    if (!name) return;
    // A ServiceAccount in a RoleBinding that names no namespace is one of the binding's own.
    const namespace =
      kind === 'ServiceAccount' ? String(subject.namespace || fallbackNamespace || '') : undefined;
    const key = `${kind}/${namespace ?? ''}/${name}`;
    const found = byKey.get(key);
    if (!found) {
      byKey.set(key, {
        kind,
        name,
        ...(namespace ? { namespace } : {}),
        via: [via],
        ...(names ? { onlyNamed: [...names] } : {})
      });
      return;
    }
    if (!found.via.includes(via)) found.via.push(via);
    // Once anything grants the whole kind, "only some" no longer holds.
    if (!names) delete found.onlyNamed;
    else if (found.onlyNamed) found.onlyNamed = [...new Set([...found.onlyNamed, ...names])];
  };

  const roleOf = (binding: Binding): Role | undefined =>
    roles.find(role =>
      binding.roleKind === 'ClusterRole'
        ? role.kind === 'ClusterRole' && role.name === binding.roleName
        : role.kind === 'Role' &&
          role.name === binding.roleName &&
          role.namespace === binding.namespace
    );

  for (const binding of bindings) {
    const clusterWide = binding.kind === 'ClusterRoleBinding';
    // A RoleBinding grants inside its namespace only.
    if (!clusterWide && (!check.namespace || binding.namespace !== check.namespace)) continue;
    const role = roleOf(binding);
    if (!role) continue;
    let whole = false;
    const named: string[] = [];
    for (const rule of role.rules) {
      const grant = ruleGrants(rule, check);
      if (!grant) continue;
      if (grant.names) named.push(...grant.names);
      else whole = true;
    }
    if (!whole && named.length === 0) continue;
    const bindingLabel = clusterWide
      ? `ClusterRoleBinding ${binding.name}`
      : `RoleBinding ${binding.namespace}/${binding.name}`;
    const via = `${bindingLabel} → ${role.kind} ${role.name}`;
    for (const subject of binding.subjects) {
      add(subject, via, whole ? undefined : named, binding.namespace);
    }
  }
  add({ kind: 'Group', name: 'system:masters' }, 'built in: can do anything');

  return [...byKey.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)
  );
}

const enc = encodeURIComponent;

async function listItems(http: KubeHttp, path: string): Promise<Obj[]> {
  const items: Obj[] = [];
  let token: string | undefined;
  do {
    const page = await http.json<{ metadata?: { continue?: string }; items?: Obj[] }>({
      path,
      query: { limit: 500, continue: token }
    });
    items.push(...(page.items ?? []));
    token = page.metadata?.continue || undefined;
  } while (token && items.length < 20_000);
  return items;
}

/** Read the roles and bindings that can matter for the check and say who the rules let in. */
export async function whoCan(http: KubeHttp, check: KubeAccessCheck): Promise<KubeRbacWhoCan> {
  checkQuery(check);
  const warnings: string[] = [];
  const read = async (path: string, what: string): Promise<Obj[]> => {
    try {
      return await listItems(http, path);
    } catch (err) {
      const status = (err as KubeApiError).status;
      warnings.push(
        status === 403
          ? `This account cannot list ${what}, so the answer leaves them out.`
          : `${what}: ${errorMessage(err)}`
      );
      return [];
    }
  };
  const base = '/apis/rbac.authorization.k8s.io/v1';
  const ns = check.namespace ? `/namespaces/${enc(check.namespace)}` : undefined;
  const [clusterRoles, clusterBindings, nsRoles, nsBindings] = await Promise.all([
    read(`${base}/clusterroles`, 'cluster roles'),
    read(`${base}/clusterrolebindings`, 'cluster role bindings'),
    ns ? read(`${base}${ns}/roles`, 'roles') : Promise.resolve([]),
    ns ? read(`${base}${ns}/rolebindings`, 'role bindings') : Promise.resolve([])
  ]);

  const role = (kind: Role['kind'], o: Obj): Role => ({
    kind,
    name: String((o.metadata as Obj | undefined)?.name ?? ''),
    namespace:
      kind === 'Role' ? String((o.metadata as Obj | undefined)?.namespace ?? '') : undefined,
    rules: objects(o.rules)
  });
  const binding = (kind: Binding['kind'], o: Obj): Binding => {
    const ref = isRecord(o.roleRef) ? o.roleRef : {};
    return {
      kind,
      name: String((o.metadata as Obj | undefined)?.name ?? ''),
      namespace:
        kind === 'RoleBinding'
          ? String((o.metadata as Obj | undefined)?.namespace ?? '')
          : undefined,
      roleKind: String(ref.kind ?? ''),
      roleName: String(ref.name ?? ''),
      subjects: objects(o.subjects)
    };
  };
  return {
    check,
    subjects: evaluateWhoCan(
      check,
      [...clusterRoles.map(o => role('ClusterRole', o)), ...nsRoles.map(o => role('Role', o))],
      [
        ...clusterBindings.map(o => binding('ClusterRoleBinding', o)),
        ...nsBindings.map(o => binding('RoleBinding', o))
      ]
    ),
    warnings
  };
}
