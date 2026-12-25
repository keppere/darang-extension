/** Methods that ask for something and change nothing. Any other may change data, a made-up one included. */
const READING_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

export const canChangeData = (method: string): boolean =>
  !READING_METHODS.has(method.trim().toUpperCase());
