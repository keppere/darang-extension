import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  Scope,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSSyncVariant
} from 'quickjs-emscripten-core';
import releaseVariant from '@jitl/quickjs-wasmfile-release-sync';
import type { Logger } from '@shared/utils/logger';
import type { ScriptInput, ScriptOutcome } from '@ext/http/shared/scripts/script.types';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import { GUEST_API, type GuestInput } from './guestApi';
import { withHelp } from './missingGlobals';
import { createHostCalls, type HostAnswer, type HostArgument, type HostCalls } from './hostCalls';

/** Strict mode, and a script whose top level may `await`. `import` statements stay a syntax error. */
const STRICT_ASYNC_SCRIPT = (1 << 3) | (1 << 7);
/** As stacks name the user's code. */
const SCRIPT_FILE = 'script.js';
const JOBS_BETWEEN_CLOCK_LOOKS = 100;
const WASM_PAGE = 64 * 1024;
/** What the interpreter is built to start with. */
const FIRST_PAGES = 256;
/** For the script's own code that turns what it threw into text. */
const EXPLAIN_MS = 100;

const UNKNOWN_FAILURE = 'The script threw a value that cannot be shown.';
const TOO_DEEP = 'The script or the data it reads is nested too deeply.';
const TIME_OVER = `The script was stopped: it ran for more than ${SCRIPT_LIMITS.timeMs / 1000} seconds.`;
const OUT_OF_MEMORY = `The script needs more than the ${SCRIPT_LIMITS.memoryBytes / 1024 / 1024} MB of memory it may have.`;
const BROKEN = 'The script could not be run to its end.';
const WAITS_FOR_EVER = 'The script waited for something that never happens, and ended there.';

export type RunScript = (input: ScriptInput) => Promise<ScriptOutcome>;

/**
 * Stops the interpreter from inside. It asks after some thousand steps, however long each takes: a script of long
 * operations is stopped late, or by main, which ends the process.
 */
function createClock() {
  let endsAt = performance.now() + SCRIPT_LIMITS.timeMs;
  let isOver = false;
  return {
    look: () => (isOver ||= performance.now() > endsAt),
    isOver: () => isOver,
    allow(ms: number) {
      isOver = false;
      endsAt = performance.now() + ms;
    }
  };
}

function argumentOf(context: QuickJSContext, handle: QuickJSHandle): HostArgument {
  switch (context.typeof(handle)) {
    case 'string': {
      const text: unknown = JSON.parse(context.getString(handle));
      return typeof text === 'string' ? text : undefined;
    }
    case 'object':
      // Fails for any object that is not an ArrayBuffer. A copy, since the memory it lies in is the interpreter's.
      return context.getArrayBuffer(handle).consume(bytes => bytes.value.slice());
    default:
      return undefined;
  }
}

function answerHandle(context: QuickJSContext, answer: HostAnswer): QuickJSHandle {
  if (answer === undefined) return context.undefined;
  if (answer instanceof Uint8Array) return context.newArrayBuffer(new Uint8Array(answer).buffer);
  return context.newString(JSON.stringify(answer));
}

/** Puts the API into a fresh context. Returns the function that explains a thrown value to `host`. */
function installApi(
  context: QuickJSContext,
  scope: Scope,
  { calls }: HostCalls,
  input: ScriptInput,
  look: () => boolean
): QuickJSHandle {
  const guestInput: GuestInput = {
    phase: input.phase,
    ...(input.phase === 'after'
      ? {
          reply: {
            status: input.reply.status,
            statusText: input.reply.statusText,
            timeMs: input.reply.timeMs
          }
        }
      : {}),
    iteration: input.iteration,
    row: (input.row ?? []).map(({ name, value }) => [name, value])
  };
  const host = scope.manage(
    context.newFunction('host', (nameHandle, ...handles) => {
      const name = argumentOf(context, nameHandle);
      const call = typeof name === 'string' ? calls.get(name) : undefined;
      if (!call) throw new TypeError('There is no such call.');
      // A script can catch this, but does no more work here while it gets to where the interpreter asks.
      if (look()) throw new Error(TIME_OVER);
      return answerHandle(context, call(...handles.map(handle => argumentOf(context, handle))));
    })
  );
  const install = scope.manage(context.unwrapResult(context.evalCode(GUEST_API, 'api.js')));
  const json = scope.manage(context.newString(JSON.stringify(guestInput)));
  return scope.manage(
    context.unwrapResult(context.callFunction(install, context.undefined, host, json))
  );
}

interface Ending {
  /** What was thrown, when the script did not end by itself. */
  thrown?: QuickJSHandle;
  isPending?: boolean;
}

/** Runs the user's code and then what its promises left to do, until nothing is left or the time is over. */
function runToEnd(
  { runtime, context, scope }: { runtime: QuickJSRuntime; context: QuickJSContext; scope: Scope },
  code: string,
  look: () => boolean
): Ending {
  const evaluated = scope.manage(context.evalCode(code, SCRIPT_FILE, STRICT_ASYNC_SCRIPT));
  if (evaluated.error) return { thrown: evaluated.error };
  while (runtime.hasPendingJob() && !look()) {
    const jobs = scope.manage(runtime.executePendingJobs(JOBS_BETWEEN_CLOCK_LOOKS));
    if (jobs.error) return { thrown: jobs.error };
  }
  const whole = context.getPromiseState(evaluated.value);
  if (whole.type === 'pending') return { isPending: true };
  if (whole.type === 'rejected') return { thrown: scope.manage(whole.error) };
  // The value of its last statement, so that a script which ends in `main()` fails when `main` does.
  const result = scope.manage(whole.value);
  const last = context.getPromiseState(scope.manage(context.getProp(result, 'value')));
  if (last.type === 'rejected') return { thrown: scope.manage(last.error) };
  if (last.type === 'fulfilled' && !last.notAPromise) scope.manage(last.value);
  return {};
}

const isFull = (memory: WebAssembly.Memory): boolean =>
  memory.buffer.byteLength > SCRIPT_LIMITS.memoryBytes * 0.9;

/** The first line of the user's own code in a stack. The script can write that text, so it is only ever a number. */
function lineIn(stack: string, code: string): number | undefined {
  const line = Number(/\(?script\.js:(\d{1,7}):\d+\)?$/m.exec(stack)?.[1]);
  return line >= 1 && line <= code.split('\n').length ? line : undefined;
}

/** What the interpreter says of its own limits, in words for the user. `line` is the one it stopped in. */
function worded(text: string, line = ''): string {
  if (text === 'InternalError: out of memory') return OUT_OF_MEMORY;
  if (/^(?:InternalError|SyntaxError): stack overflow$/.test(text)) return TOO_DEEP;
  const message =
    text.trim() === '' ? 'The script threw an error without a message.' : withHelp(text, line);
  return message.length > SCRIPT_LIMITS.failureMessage
    ? `${message.slice(0, SCRIPT_LIMITS.failureMessage - 1)}…`
    : message;
}

/**
 * Compiles the interpreter once, for a function that runs one script at a time. Every run gets a new instance of it,
 * with memory of its own: nothing is left of the script before, and one that broke its interpreter broke no other.
 */
export async function createScriptRunner(
  wasm: Uint8Array<ArrayBuffer>,
  log: Pick<Logger, 'error'>
): Promise<RunScript> {
  const wasmModule = await WebAssembly.compile(wasm);

  return async input => {
    const { code } = input;
    const host = createHostCalls(input);
    // The limit is the memory itself, which cannot grow further. The interpreter's own limit counts wrongly in
    // WebAssembly: under one of 64 MB, a script got 2 GB.
    const memory = new WebAssembly.Memory({
      initial: FIRST_PAGES,
      maximum: SCRIPT_LIMITS.memoryBytes / WASM_PAGE
    });
    const variant: QuickJSSyncVariant = newVariant(releaseVariant, {
      wasmModule,
      wasmMemory: memory
    });
    const interpreter = await newQuickJSWASMModuleFromVariant(variant);
    const clock = createClock();
    const runtime = interpreter.newRuntime({
      maxStackSizeBytes: SCRIPT_LIMITS.stackBytes,
      interruptHandler: clock.look
    });
    const context = runtime.newContext();
    const scope = new Scope();

    let outcome: ScriptOutcome;
    try {
      const explain = installApi(context, scope, host, input, clock.look);
      const { thrown, isPending } = runToEnd({ runtime, context, scope }, code, clock.look);
      if (clock.isOver()) {
        // Without a line: the interpreter does not know the one of a loop, and names another.
        outcome = { status: 'failed', message: TIME_OVER, ...host.record() };
      } else if (thrown) {
        clock.allow(EXPLAIN_MS);
        scope.manage(context.callFunction(explain, context.undefined, thrown));
        const { text = UNKNOWN_FAILURE, stack = '' } = host.explained() ?? {};
        // With no memory left for an error, the interpreter throws `null`, or cannot explain what it threw.
        const isOutOfMemory = isFull(memory) && (text === 'null' || text === UNKNOWN_FAILURE);
        const line = lineIn(stack, code);
        outcome = {
          status: 'failed',
          message: isOutOfMemory
            ? OUT_OF_MEMORY
            : worded(text, line === undefined ? '' : code.split('\n')[line - 1]),
          ...(line === undefined ? {} : { line }),
          ...host.record()
        };
      } else if (isPending && input.phase === 'before') {
        // What comes after the `await` may be the signature: without it, the request is not the one that was meant.
        outcome = { status: 'failed', message: WAITS_FOR_EVER, ...host.record() };
      } else {
        if (isPending) host.warn(WAITS_FOR_EVER);
        outcome = { status: 'ok', ...host.changes(), ...host.record() };
      }
    } catch (err) {
      // What is left of this instance cannot be used, not even to put it away. A RangeError is the stack of the engine
      // around the interpreter, which a script or its data can use up.
      if (err instanceof RangeError) {
        return { status: 'failed', message: TOO_DEEP, ...host.record() };
      }
      // The interpreter does not look after every allocation, and one that fails then breaks it.
      if (err instanceof WebAssembly.RuntimeError && isFull(memory)) {
        return { status: 'failed', message: OUT_OF_MEMORY, ...host.record() };
      }
      log.error('the interpreter of scripts broke', err);
      return { status: 'failed', message: BROKEN, ...host.record() };
    }

    // What still waits to run holds on to the context, which then cannot be put away.
    if (runtime.hasPendingJob()) return outcome;
    try {
      scope.dispose();
      context.dispose();
      runtime.dispose();
    } catch (err) {
      log.error('a script left something behind in its interpreter', err);
    }
    return outcome;
  };
}
