/** Methods that ask for something and change nothing. Any other may change data, a made-up one included. */
const READING_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

/** `X-HTTP-Method-Override` and its like: the server does what it says, whatever the method is. */
const METHOD_OVERRIDE = /^x-(?:http-)?method(?:-override)?$/i;

export const overridesMethod = (headers: readonly { name: string }[]): boolean =>
  headers.some(({ name }) => METHOD_OVERRIDE.test(name.trim()));

export const canChangeData = (method: string): boolean =>
  !READING_METHODS.has(method.trim().toUpperCase());
