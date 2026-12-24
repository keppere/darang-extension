// ──────────────────────────────────────────────
// pipelineBuilder.ts: the state of the pipeline builder: one text and the stages read from it. A change of the text reads the
// stages again, a change of a stage writes the text again. The second would drop what no stage holds, so the stages are
// locked while the text has such a part.
// ──────────────────────────────────────────────

import { starterBody, type PipelineStage } from './pipelineStages';
import { readPipelineText, writePipelineText, type PipelineTextProblem } from './pipelineText';

export interface PipelineBuilder {
  readonly text: string;
  /** Those of the last text that was a list. */
  readonly stages: readonly PipelineStage[];
  /** Positions count from the start of the text. */
  readonly problems: readonly PipelineTextProblem[];
  /** Why the stages cannot be changed; the text can. */
  readonly lock?: {
    /** `unreadable`: the stages are not those of the text. */
    readonly kind: 'unreadable' | 'partly';
    readonly message: string;
  };
  readonly nextId: number;
}

export type PipelineAction =
  | { readonly type: 'setText'; readonly text: string }
  /** Without an `afterId` it becomes the first stage. */
  | { readonly type: 'add'; readonly operator: string; readonly afterId?: string }
  | { readonly type: 'setOperator'; readonly id: string; readonly operator: string }
  | { readonly type: 'setBody'; readonly id: string; readonly body: string }
  | { readonly type: 'setEnabled'; readonly id: string; readonly enabled: boolean }
  | { readonly type: 'move'; readonly id: string; readonly by: 1 | -1 }
  | { readonly type: 'duplicate'; readonly id: string }
  | { readonly type: 'remove'; readonly id: string };

const EMPTY: PipelineBuilder = { text: '[]', stages: [], problems: [], nextId: 1 };

export function openPipeline(text = ''): PipelineBuilder {
  return withText(EMPTY, text.trim() === '' ? EMPTY.text : text);
}

export function pipelineReducer(state: PipelineBuilder, action: PipelineAction): PipelineBuilder {
  if (action.type === 'setText') return withText(state, action.text);
  if (state.lock) return state;
  const { stages, nextId } = state;
  const at = 'id' in action ? stages.findIndex(({ id }) => id === action.id) : -1;
  if ('id' in action && at === -1) return state;
  const change = (patch: Partial<PipelineStage>) =>
    withStages(state, spliced(stages, at, 1, { ...stages[at], ...patch }));

  switch (action.type) {
    case 'add': {
      const { operator, afterId } = action;
      const stage = { id: `s${nextId}`, operator, body: starterBody(operator), enabled: true };
      const place = stages.findIndex(({ id }) => id === afterId) + 1;
      return withStages(state, spliced(stages, place, 0, stage), nextId + 1);
    }
    case 'setOperator': {
      const { operator, body } = stages[at];
      const isUntouched = body.trim() === '' || body === starterBody(operator);
      return change({
        operator: action.operator,
        ...(isUntouched ? { body: starterBody(action.operator) } : {})
      });
    }
    case 'setBody':
      return change({ body: action.body });
    case 'setEnabled':
      return change({ enabled: action.enabled });
    case 'move': {
      const place = at + action.by;
      if (place < 0 || place >= stages.length) return state;
      return withStages(state, spliced(spliced(stages, at, 1), place, 0, stages[at]));
    }
    case 'duplicate': {
      const copy = { ...stages[at], id: `s${nextId}` };
      return withStages(state, spliced(stages, at + 1, 0, copy), nextId + 1);
    }
    case 'remove':
      return withStages(state, spliced(stages, at, 1));
    default:
      return action satisfies never;
  }
}

function spliced(
  stages: readonly PipelineStage[],
  at: number,
  removed: number,
  ...added: readonly PipelineStage[]
): PipelineStage[] {
  return [...stages.slice(0, at), ...added, ...stages.slice(at + removed)];
}

function withText(state: PipelineBuilder, text: string): PipelineBuilder {
  let { nextId } = state;
  const read = readPipelineText(text, state.stages, () => `s${nextId++}`);
  if (!read.ok) {
    const { problem } = read;
    const lock = { kind: 'unreadable', message: problem.message } as const;
    return { ...state, text, problems: [problem], lock };
  }
  const { stages, problems } = read;
  const isWhole = holdsAll(writePipelineText(stages), text);
  const message = 'The text has a part that belongs to no stage. Changing a stage would lose it.';
  return {
    text,
    stages,
    problems,
    nextId,
    ...(isWhole ? {} : { lock: { kind: 'partly', message } })
  };
}

function withStages(
  { nextId: lastNextId }: PipelineBuilder,
  stages: readonly PipelineStage[],
  nextId = lastNextId
): PipelineBuilder {
  const text = writePipelineText(stages);
  const read = readPipelineText(text, stages, () => '');
  return { text, stages, problems: read.ok ? read.problems : [read.problem], nextId };
}

/** What the writer sets itself: white space, separators, quotes and the marks of a comment. */
const LAYOUT_RE = /[\s,;/*'"]/;

/** Whether `written` has every character of `original`, in any order: a comment may move, brackets may be added. */
function holdsAll(written: string, original: string): boolean {
  const counts = new Map<string, number>();
  for (const char of written) counts.set(char, (counts.get(char) ?? 0) + 1);
  for (const char of original) {
    if (LAYOUT_RE.test(char)) continue;
    const left = counts.get(char) ?? 0;
    if (left === 0) return false;
    counts.set(char, left - 1);
  }
  return true;
}
