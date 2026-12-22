import type { GridTone } from '@host/renderer/grid';

const ERROR =
  /fail|error|crashloop|backoff|oomkilled|evicted|notready|not ready|lost|unhealthy|invalid|pressure|unavailable|imagepull|errimage|deadline|forbidden|unschedulable|cannot|rejected|orphaned/;
const WARNING =
  /pending|creating|initializing|^init:|terminating|released|progress|waiting|suspend|unknown|warning|degraded|partial|scaling|rolling|reclaim|unbound|cordon|disabled/;
const SUCCESS =
  /^(running|ready|active|bound|available|complete|completed|succeeded|normal|healthy|true|established|ok|enabled)\b/;

/**
 * The colour a status reads in: Running green, Pending yellow, Failed red, anything else plain. Judged by the words a Kubernetes
 * status uses (a Pod's phase and waiting reasons, a Node's conditions, a volume's phase, an Event's type, a Deployment's state),
 * the worst word winning: `Ready,SchedulingDisabled` is a warning, `NotReady` an error.
 */
export function kubeStatusTone(text: string): GridTone {
  const value = text.trim().toLowerCase();
  if (!value || value === '—' || value === '-') return 'neutral';
  if (ERROR.test(value)) return 'error';
  if (WARNING.test(value)) return 'warning';
  if (SUCCESS.test(value)) return 'success';
  return 'neutral';
}
