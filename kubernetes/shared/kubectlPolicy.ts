import { SHELL_RISK_RANK, type ShellAssessment } from '@host/shared/shellRisk';
import { followsLogs, mentionsSecrets, usesRaw, verbCandidates } from './kubectlArgs';

/** Verbs of `kubectl` by effect. Unknown verbs are writes. */
const KUBECTL_READ = new Set([
  'get',
  'describe',
  'logs',
  'top',
  'explain',
  'api-resources',
  'api-versions',
  'version',
  'cluster-info',
  'diff',
  'events',
  'wait'
]);
const KUBECTL_DESTRUCTIVE = new Set(['delete', 'drain', 'replace']);

/** The risk of one reading of the verb. */
function assessKubectlVerb(verb: string, rest: string[]): ShellAssessment {
  if (KUBECTL_DESTRUCTIVE.has(verb) || (verb === 'rollout' && rest.includes('undo'))) {
    return { risk: 'destructive', reason: `\`kubectl ${verb}\` removes or replaces resources` };
  }
  if (
    verb === 'exec' ||
    verb === 'cp' ||
    verb === 'port-forward' ||
    verb === 'attach' ||
    verb === 'proxy' ||
    verb === 'debug'
  ) {
    return { risk: 'write', reason: `\`kubectl ${verb}\` reaches into a running workload` };
  }
  if (
    verb === 'config' &&
    ['view', 'current-context', 'get-contexts', 'get-clusters'].includes(rest[0] ?? '')
  ) {
    return rest[0] === 'view' && rest.includes('--raw')
      ? { risk: 'write', reason: 'prints credentials (--raw)' }
      : { risk: 'read', reason: '' };
  }
  if (verb === 'auth' && (rest[0] === 'can-i' || rest[0] === 'whoami')) {
    return { risk: 'read', reason: '' };
  }
  if (verb === 'rollout' && (rest[0] === 'status' || rest[0] === 'history')) {
    return { risk: 'read', reason: '' };
  }
  if (KUBECTL_READ.has(verb)) return { risk: 'read', reason: '' };
  return { risk: 'write', reason: `\`kubectl ${verb || '…'}\` changes the cluster` };
}

export function assessKubectl(args: string[]): ShellAssessment {
  // The verb is found the way kubectl finds it (`kubectlArgs.ts`). Where a flag before the verb may or may
  // not take a value, every reading is judged and the worst counts.
  const candidates = verbCandidates(args);
  let result: ShellAssessment = candidates.length
    ? { risk: 'read', reason: '' }
    : { risk: 'write', reason: '`kubectl …` changes the cluster' };
  for (const { verb, rest } of candidates) {
    const a = assessKubectlVerb(verb, rest);
    if (SHELL_RISK_RANK[a.risk] > SHELL_RISK_RANK[result.risk]) result = a;
  }
  // Looked for in the whole line: kubectl takes a command's flags before the command too.
  if (
    result.risk === 'read' &&
    candidates.some(({ verb }) => verb === 'logs') &&
    followsLogs(args)
  ) {
    return { risk: 'write', reason: 'follows logs forever' };
  }
  // Whatever the verb, a line that names Secrets anywhere (a flag's value, after `=`, a resource list) or
  // goes straight to an API path with --raw can print their values.
  if (result.risk === 'read') {
    if (mentionsSecrets(args))
      return { risk: 'write', reason: 'names Secrets, whose values it could print' };
    if (usesRaw(args))
      return { risk: 'write', reason: 'sends a raw request to the API server (--raw)' };
  }
  return result;
}
