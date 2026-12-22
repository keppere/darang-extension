// ──────────────────────────────────────────────
// Kubernetes operations by effect.
//
// The worker already refuses writes on a read-only cluster and the main process asks for the
// cluster's name on production. This says how the *assistant's* use of each operation is tiered,
// so the policy gate can allow reads and dry-runs, ask for writes, and always ask for destructive
// operations. `reveal` (decoded Secret values) is not an operation the assistant has at all.
// ──────────────────────────────────────────────

import { assessShellCommand, type ActionTier } from '@host/shared/aiPolicy';
import type { ShellAssessment } from '@host/shared/shellRisk';

export type KubeAssistantOp =
  | { op: 'list' | 'get' | 'events' | 'logs' | 'metrics' | 'rbac' | 'helm-releases' }
  | { op: 'apply' | 'create' | 'helm-rollback'; dryRun?: boolean }
  | { op: 'patch' | 'scale' | 'restart' | 'cordon' | 'secret-set' }
  | { op: 'delete' | 'drain' | 'secret-delete-key' }
  | { op: 'exec'; command: string };

export interface KubeAssessment {
  tier: ActionTier;
  reason: string;
}

export function assessKubeOperation(operation: KubeAssistantOp): KubeAssessment {
  switch (operation.op) {
    case 'list':
    case 'get':
    case 'events':
    case 'logs':
    case 'metrics':
    case 'rbac':
    case 'helm-releases':
      return { tier: 'read', reason: '' };
    case 'apply':
    case 'create':
    case 'helm-rollback':
      return operation.dryRun
        ? { tier: 'read', reason: '' }
        : { tier: 'write', reason: `${operation.op} changes the cluster` };
    case 'patch':
    case 'scale':
    case 'restart':
    case 'cordon':
    case 'secret-set':
      return { tier: 'write', reason: `${operation.op} changes the cluster` };
    case 'delete':
    case 'drain':
    case 'secret-delete-key':
      return { tier: 'destructive', reason: `${operation.op} removes or evicts things` };
    case 'exec': {
      // A command inside a pod is never free: the pod's environment is full of secrets and a
      // "read" can still be heavy. Its own risk can only raise the tier.
      const shell: ShellAssessment = assessShellCommand(operation.command);
      return {
        tier: shell.risk === 'destructive' ? 'destructive' : 'write',
        reason: shell.reason || 'runs a command inside a running container'
      };
    }
  }
}
