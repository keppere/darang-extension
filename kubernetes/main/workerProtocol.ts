import type {
  KubeHelmRelease,
  KubeHelmReleaseDetail,
  KubeMetrics,
  KubePromRangeRequest,
  KubePromRangeResult,
  KubePromTestRequest,
  KubePromTestResult,
  KubeActiveForward,
  KubeForwardPair,
  KubeForwardTarget,
  KubeAccessAnswer,
  KubeAccessCheck,
  KubeRbacRules,
  KubeRbacWhoCan,
  KubeConnectResult,
  KubeExecOptions,
  KubeLogOptions,
  KubeTunnelTarget,
  KubePodRef,
  KubeWriteAction,
  KubeWriteResult,
  KubeIndexEntry,
  KubeObjectRef,
  KubeResourceInfo,
  KubeTableResult
} from '@ext/kubernetes/shared/types';
import type { KubeResourceKey, ListOptions, WatchSignal } from './client/KubeClient';
import type { StreamSignal } from './client/streams';

/**
 * What main and the kube-worker say to each other. One request in, one response out, matched by `id`;
 * the only thing the worker volunteers is a watch's signals. Every payload is plain data, so it crosses
 * the utility-process boundary as it is.
 */
export type KubeWorkerRequest =
  | {
      id: number;
      method: 'open';
      /** `readOnly` is the cluster's switch: the worker refuses a shell (and later every change) itself. */
      params: { kubeconfig: string; readOnly?: boolean };
    }
  | { id: number; method: 'connect' }
  | { id: number; method: 'ping'; params?: { timeoutMs?: number } }
  | { id: number; method: 'discover'; params: { refresh?: boolean } }
  | { id: number; method: 'list'; params: { key: KubeResourceKey; options?: ListOptions } }
  | { id: number; method: 'namespaces' }
  | { id: number; method: 'object'; params: { ref: KubeObjectRef; format: 'yaml' | 'json' } }
  | { id: number; method: 'reveal'; params: { ref: KubeObjectRef; key: string } }
  | { id: number; method: 'events'; params: { ref: KubeObjectRef } }
  | {
      id: number;
      method: 'watch-start';
      params: {
        watchId: string;
        key: KubeResourceKey;
        namespace?: string;
        resourceVersion?: string;
        name?: string;
        withObject?: boolean;
        labelSelector?: string;
        fieldSelector?: string;
      };
    }
  | { id: number; method: 'watch-stop'; params: { watchId: string } }
  | { id: number; method: 'index' }
  | { id: number; method: 'helm-releases'; params: { namespace?: string } }
  | {
      id: number;
      method: 'helm-release';
      params: { namespace: string; name: string; revision?: number };
    }
  | { id: number; method: 'metrics'; params: { kind: 'pods' | 'nodes'; namespace?: string } }
  | { id: number; method: 'prom-range'; params: KubePromRangeRequest }
  | { id: number; method: 'prom-test'; params: KubePromTestRequest }
  | { id: number; method: 'rbac-rules'; params: { namespace: string } }
  | { id: number; method: 'rbac-can'; params: { check: KubeAccessCheck } }
  | { id: number; method: 'rbac-who-can'; params: { check: KubeAccessCheck } }
  | {
      id: number;
      method: 'write';
      /** `progressId` names the stream the change reports its progress on (a drain waiting for pods). */
      params: { action: KubeWriteAction; progressId?: string };
    }
  | { id: number; method: 'tunnel-open'; params: { tunnelId: string; target: KubeTunnelTarget } }
  | { id: number; method: 'tunnel-close'; params: { tunnelId: string } }
  | { id: number; method: 'tunnel-problem'; params: { tunnelId: string } }
  | {
      id: number;
      method: 'forward-open';
      params: { forwardId: string; target: KubeForwardTarget; pairs: KubeForwardPair[] };
    }
  | { id: number; method: 'forward-close'; params: { forwardId: string } }
  | { id: number; method: 'forward-list' }
  | {
      id: number;
      method: 'stream-start';
      params: {
        streamId: string;
        spec:
          | { type: 'logs'; pod: KubePodRef; options: KubeLogOptions }
          | { type: 'exec'; pod: KubePodRef; options: KubeExecOptions }
          | {
              type: 'logs-selector';
              namespace: string;
              labelSelector: string;
              container?: string;
              options: Omit<KubeLogOptions, 'container'>;
            };
      };
    }
  | { id: number; method: 'stream-write'; params: { streamId: string; data: string } }
  | {
      id: number;
      method: 'stream-resize';
      params: { streamId: string; cols: number; rows: number };
    }
  | { id: number; method: 'stream-stop'; params: { streamId: string } }
  /** Stops every stream, and answers when the shells among them are ended in their containers. */
  | { id: number; method: 'streams-stop' };

/** The result type of each method, so the manager's `request` is typed end to end. */
export interface KubeWorkerResults {
  open: void;
  connect: KubeConnectResult;
  ping: void;
  discover: KubeResourceInfo[];
  list: KubeTableResult;
  namespaces: string[];
  object: string;
  reveal: string;
  events: KubeTableResult;
  'watch-start': void;
  'watch-stop': void;
  index: KubeIndexEntry[];
  'helm-releases': KubeHelmRelease[];
  'helm-release': KubeHelmReleaseDetail;
  metrics: KubeMetrics;
  'prom-range': KubePromRangeResult;
  'prom-test': KubePromTestResult;
  'rbac-rules': KubeRbacRules;
  'rbac-can': KubeAccessAnswer;
  'rbac-who-can': KubeRbacWhoCan;
  write: KubeWriteResult;
  /** The private socket the tunnel listens on. */
  'tunnel-open': { socketPath: string };
  'tunnel-close': void;
  /** The pairs as bound. */
  'forward-open': KubeActiveForward;
  'forward-close': void;
  'forward-list': KubeActiveForward[];
  /** What the cluster last said went wrong on the tunnel, if that was just now. */
  'tunnel-problem': string | undefined;
  'stream-start': void;
  'stream-write': void;
  'stream-resize': void;
  'stream-stop': void;
  'streams-stop': void;
}

export type KubeWorkerMethod = KubeWorkerRequest['method'];

export type KubeWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { message: string; status?: number; reason?: string } };

export type KubeWorkerEvent =
  | { type: 'watch'; watchId: string; signal: WatchSignal }
  | { type: 'stream'; streamId: string; signal: StreamSignal };

/** A message from the worker: the answer to a request, or an event of its own. */
export type KubeWorkerMessage = KubeWorkerResponse | KubeWorkerEvent;
