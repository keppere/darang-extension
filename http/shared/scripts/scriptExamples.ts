import type { ScriptPhase } from './script.types';

export interface ScriptExample {
  label: string;
  code: string;
}

/** Short scripts to start from. None declares a name, so that one can be added below another. */
export const SCRIPT_EXAMPLES: Readonly<Record<ScriptPhase, readonly ScriptExample[]>> = {
  before: [
    {
      label: 'Hash of the body',
      code: `request.headers.set('X-Content-SHA256', hash('SHA-256', request.body ?? ''));`
    },
    {
      label: 'Id and time',
      code: `request.headers.set('X-Request-Id', crypto.randomUUID());
request.headers.set('X-Timestamp', new Date().toISOString());`
    },
    {
      label: 'Secret in a header',
      code: `// The name of a secret of the environment. Its value is filled in after the script.
request.headers.set('X-Api-Key', '{{apiKey}}');`
    }
  ],
  after: [
    {
      label: 'Check the reply',
      code: `check('The status is 200', response.status === 200);
check('The reply has an id', () => response.json().id !== undefined);`
    },
    {
      label: 'Save a value',
      code: `// Later requests use it as {{id}}.
variables.set('id', response.json().id);`
    },
    {
      label: 'Log a header',
      code: `console.log('Content type:', response.headers.get('Content-Type'));`
    }
  ]
};

/** The script with an example added at its end. */
export const withExample = (script: string, { code }: ScriptExample): string =>
  script.trim() === '' ? `${code}\n` : `${script.trimEnd()}\n\n${code}\n`;
