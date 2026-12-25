import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type {
  ScriptInput,
  ScriptOutcome,
  ScriptPhase
} from '@ext/http/shared/scripts/script.types';
import { createScriptRunner } from '../interpreter';

const wasm = readFileSync(
  createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
);

/** The real interpreter. A handle that is not disposed fails the test: the interpreter then refuses to be put away. */
export const runner = await createScriptRunner(new Uint8Array(wasm), {
  error(message, meta) {
    throw new Error(message, { cause: meta });
  }
});

type AnyInput = Omit<ScriptInput, 'phase' | 'code'> & {
  reply: Extract<ScriptInput, { phase: 'after' }>['reply'];
};

export function inputOf(
  phase: ScriptPhase,
  code: string,
  changes: Partial<AnyInput> = {}
): ScriptInput {
  const { reply, ...common } = {
    request: {
      method: 'POST',
      url: 'https://api.test/users',
      headers: [
        { name: 'Accept', value: 'text/plain' },
        { name: 'X-Tag', value: 'one' },
        { name: 'x-tag', value: 'two' }
      ],
      body: { text: 'name=Ada' }
    },
    reply: {
      status: 200,
      statusText: 'OK',
      headers: [
        { name: 'Set-Cookie', value: 'a=1' },
        { name: 'set-cookie', value: 'b=2' }
      ],
      body: { text: '{"id":7}' },
      timeMs: 12.5
    },
    variables: [{ name: 'user', value: 'ada' }],
    secretNames: ['token'],
    ...changes
  };
  return phase === 'after' ? { ...common, phase, code, reply } : { ...common, phase, code };
}

export const before = (code: string, changes?: Partial<AnyInput>): Promise<ScriptOutcome> =>
  runner(inputOf('before', code, changes));

export const afterReply = (code: string, changes?: Partial<AnyInput>): Promise<ScriptOutcome> =>
  runner(inputOf('after', code, changes));

/** What a script logged, or how it failed. */
export async function logged(code: string, changes?: Partial<AnyInput>): Promise<string[]> {
  const outcome = await afterReply(code, changes);
  if (outcome.status === 'failed') throw new Error(`${outcome.message} (line ${outcome.line})`);
  return outcome.logs.map(log => log.text);
}
