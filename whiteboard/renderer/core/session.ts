import {
  WHITEBOARD_FORMAT_VERSION,
  createEmptyScene,
  type WhiteboardElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { registerBuiltInElements } from '@ext/whiteboard/renderer/elements/index';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { findLimitProblem } from './boardLimits';
import type { MeasureEnv } from './drawOps';
import type { ViewportState } from './editorContext';
import { createWhiteboardHistory } from './history';
import { createReconciler } from './reconcile';
import { createTextMeasureEnv } from './textLayout';
import { DEFAULT_VIEWPORT } from './viewport';

export type ReconcileFn = (previous: WhiteboardScene, next: WhiteboardScene) => WhiteboardScene;

export type SessionChangeKind = 'commit' | 'undo' | 'redo' | 'replace' | 'viewport' | 'readonly';

export interface WhiteboardSessionChange {
  readonly kind: SessionChangeKind;
  readonly dirtyRevision: number;
  readonly sceneRevision: number;
  readonly isDirty: boolean;
}

export interface WhiteboardSessionOptions {
  scene?: WhiteboardScene;
  viewport?: ViewportState;
  readOnly?: boolean;
  elements?: ElementRegistry;
  env?: MeasureEnv;
  reconcile?: ReconcileFn;
}

export interface WhiteboardSession {
  readonly elements: ElementRegistry;
  getScene(): WhiteboardScene;
  getElements(): readonly WhiteboardElement[];
  getElement(id: string): WhiteboardElement | undefined;
  getViewport(): ViewportState;
  setViewport(next: ViewportState): void;
  isReadOnly(): boolean;
  setReadOnly(readOnly: boolean): void;
  getDirtyRevision(): number;
  getSceneRevision(): number;
  isDirty(): boolean;
  markSaved(revision?: number): void;
  commit(mutator: (scene: WhiteboardScene) => WhiteboardScene, description?: string): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): boolean;
  redo(): boolean;
  replaceScene(nextScene: WhiteboardScene, options?: { readOnly?: boolean }): void;
  subscribe(listener: (change: WhiteboardSessionChange) => void): () => void;
  subscribeDirty(listener: (dirtyRevision: number) => void): () => void;
  /** Called with the reason when a commit is refused because the board could not be opened again. */
  subscribeRefused(listener: (problem: string) => void): () => void;
}

const defaultMeasureEnv: MeasureEnv = createTextMeasureEnv(
  (text, _font, fontSize) => text.length * fontSize * 0.58
);

function viewportsEqual(a: ViewportState, b: ViewportState): boolean {
  return a.scrollX === b.scrollX && a.scrollY === b.scrollY && a.zoom === b.zoom;
}

/**
 * Host-owned whiteboard document session holding scene, bounded patch/order history,
 * dirty revision tracking for autosave, viewport, and read-only enforcement.
 */
export function createWhiteboardSession(options: WhiteboardSessionOptions = {}): WhiteboardSession {
  const elements = options.elements ?? elementRegistry;
  if (options.elements === undefined) {
    registerBuiltInElements(elements);
  }
  const measureEnv = options.env ?? defaultMeasureEnv;
  const reconcile = options.reconcile ?? createReconciler({ elements, env: measureEnv });
  const history = createWhiteboardHistory();

  let scene: WhiteboardScene = options.scene ?? createEmptyScene();
  let viewport: ViewportState = options.viewport ?? DEFAULT_VIEWPORT;
  let explicitReadOnly = options.readOnly ?? false;
  let dirtyRevision = 0;
  let savedRevision = 0;
  let sceneRevision = 0;

  const listeners = new Set<(change: WhiteboardSessionChange) => void>();
  const dirtyListeners = new Set<(revision: number) => void>();
  const refusedListeners = new Set<(problem: string) => void>();

  const computeReadOnly = (): boolean =>
    explicitReadOnly || scene.version > WHITEBOARD_FORMAT_VERSION;

  const notify = (kind: SessionChangeKind): void => {
    const change: WhiteboardSessionChange = {
      kind,
      dirtyRevision,
      sceneRevision,
      isDirty: dirtyRevision !== savedRevision
    };
    for (const listener of [...listeners]) {
      listener(change);
    }
    if (kind === 'commit' || kind === 'undo' || kind === 'redo') {
      for (const listener of [...dirtyListeners]) {
        listener(dirtyRevision);
      }
    }
  };

  return {
    elements,
    getScene: () => scene,
    getElements: () => scene.elements,
    getElement: id => scene.elements.find(el => el.id === id),
    getViewport: () => viewport,
    setViewport: next => {
      if (viewportsEqual(viewport, next)) return;
      viewport = next;
      notify('viewport');
    },
    isReadOnly: computeReadOnly,
    setReadOnly: next => {
      const prevEffective = computeReadOnly();
      explicitReadOnly = next;
      if (computeReadOnly() !== prevEffective) {
        notify('readonly');
      }
    },
    getDirtyRevision: () => dirtyRevision,
    getSceneRevision: () => sceneRevision,
    isDirty: () => dirtyRevision !== savedRevision,
    markSaved: (revision = dirtyRevision) => {
      savedRevision = Math.min(dirtyRevision, Math.max(savedRevision, revision));
    },
    commit: (mutator, description) => {
      if (computeReadOnly()) return false;
      const rawNext = mutator(scene);
      const reconciled = reconcile(scene, rawNext);
      const problem = findLimitProblem(scene.elements, reconciled.elements);
      if (problem) {
        for (const listener of [...refusedListeners]) listener(problem);
        return false;
      }
      const pushed = history.push(scene, reconciled, description);
      if (!pushed) return false;
      scene = reconciled;
      dirtyRevision += 1;
      sceneRevision += 1;
      notify('commit');
      return true;
    },
    canUndo: () => !computeReadOnly() && history.canUndo(),
    canRedo: () => !computeReadOnly() && history.canRedo(),
    undo: () => {
      if (computeReadOnly()) return false;
      const previous = history.undo(scene);
      if (!previous) return false;
      scene = previous;
      dirtyRevision += 1;
      sceneRevision += 1;
      notify('undo');
      return true;
    },
    redo: () => {
      if (computeReadOnly()) return false;
      const next = history.redo(scene);
      if (!next) return false;
      scene = next;
      dirtyRevision += 1;
      sceneRevision += 1;
      notify('redo');
      return true;
    },
    replaceScene: (nextScene, replaceOptions) => {
      history.clear();
      scene = nextScene;
      if (replaceOptions?.readOnly !== undefined) {
        explicitReadOnly = replaceOptions.readOnly;
      }
      savedRevision = dirtyRevision;
      sceneRevision += 1;
      notify('replace');
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeDirty: listener => {
      dirtyListeners.add(listener);
      return () => {
        dirtyListeners.delete(listener);
      };
    },
    subscribeRefused: listener => {
      refusedListeners.add(listener);
      return () => {
        refusedListeners.delete(listener);
      };
    }
  };
}
