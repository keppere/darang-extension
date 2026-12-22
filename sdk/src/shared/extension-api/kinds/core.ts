import type { AiSettableSetting, ExtensionActionSpec } from '../ai';
import type { RemoteKindWords } from '../remoteKinds';
import type { ShellCommandClassifier } from '../shellRisk';

/** A connection kind an extension owns (remote hosts, clusters): any string, like `DialectId`. */
export type RemoteKindId = string;

/**
 * The process-neutral half of a connection-kind package (docs/RUNTIME_EXTENSIONS_PLAN.md K5, decision 14): what main, the
 * renderer and `shared/` read about the kind. Registered through `ctx.kinds.register` before anything else in `activate`.
 */
export interface KindCore {
  readonly id: RemoteKindId;
  /** Where the kind sits in every host list (picker, Home, settings, the assistant's lines); unique among kinds. */
  readonly order: number;
  /** How the assistant names the kind. */
  readonly words: RemoteKindWords;
  /** Whether the navigator lists the kind as a root of its own (remote hosts); the renderer pack then has a `navigatorRoot`. */
  readonly navigatorRoot: boolean;
  readonly ai: {
    /** The actions that open the kind's pages (merged into `ExtensionAppActionMap` by the kind's own types). */
    readonly actions: Readonly<Record<string, ExtensionActionSpec<'remote'>>>;
    /** Those actions as the assistant's instructions describe them: one line each, newline-terminated. */
    readonly promptLine: string;
    /** The settings on the kind's own Settings pages that the assistant may change. */
    readonly settableSettings: readonly AiSettableSetting[];
  };
  /** Operation kinds that audit rows written before kinds were named by id carry for this kind. */
  readonly legacyOperationKinds?: readonly string[];
  /** The commands the kind classifies for the assistant's shell policy, by command name (`kubectl`). */
  readonly shellClassifiers: Readonly<Record<string, ShellCommandClassifier>>;
}
