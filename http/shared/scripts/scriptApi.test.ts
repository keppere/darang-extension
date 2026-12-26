import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { ScriptPhase } from './script.types';
import { scriptDeclarations } from './scriptApi';
import { SCRIPT_EXAMPLES, withExample } from './scriptExamples';

/** What TypeScript says of a script, with JavaScript's own names and these declarations and nothing else. */
function problemsOf(phase: ScriptPhase, script: string): string[] {
  const files = new Map([
    ['api.d.ts', scriptDeclarations(phase)],
    ['script.ts', script]
  ]);
  const options: ts.CompilerOptions = {
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    lib: ['lib.es2022.d.ts'],
    types: []
  };
  const host = ts.createCompilerHost(options);
  const readLibrary = host.getSourceFile;
  host.getSourceFile = (name, target) => {
    const text = files.get(name);
    return text === undefined ? readLibrary(name, target) : ts.createSourceFile(name, text, target);
  };
  const program = ts.createProgram([...files.keys()], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
}

describe('the declarations of the script API', () => {
  it.each(['before', 'after'] as const)('fit the examples, one below the other: %s', phase => {
    const examples = [...SCRIPT_EXAMPLES[phase], ...SCRIPT_EXAMPLES[phase]];
    expect(problemsOf(phase, examples.reduce(withExample, ''))).toEqual([]);
  });

  it('describe a script before a request', () => {
    expect(
      problemsOf(
        'before',
        `request.method = 'PUT';
         request.body = undefined;
         request.headers.set('X-Signature', hmac('SHA-256', 'key', request.url, 'base64'));
         variables.set('id', crypto.randomUUID());
         const bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(4));
         console.log(run.iteration, run.row.name, btoa('a'), new TextDecoder().decode(bytes));`
      )
    ).toEqual([]);
    expect(problemsOf('before', 'check("a", response.status)')).toHaveLength(2);
  });

  it('describe a script after a reply', () => {
    expect(
      problemsOf(
        'after',
        `const passed: boolean = check('status', response.status === 200);
         const later: Promise<boolean> = check('later', async () => response.json().id === 1);
         variables.set('id', response.json().id);
         console.log(passed, later, response.headers.getAll('set-cookie').length);`
      )
    ).toEqual([]);
    expect(problemsOf('after', "request.url = 'x'; request.headers.set('a', 'b')")).toHaveLength(2);
  });

  it('offer nothing that a script does not have', () => {
    expect(problemsOf('after', "fetch('x'); setTimeout(() => {}); process.exit()")).toHaveLength(3);
  });
});
