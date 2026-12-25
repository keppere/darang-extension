import type { Node } from 'acorn';

/** Text the reader does not accept, with the range that is at fault (UTF-16 offsets). */
export class MongoScriptError extends Error {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number
  ) {
    super(message);
    this.name = 'MongoScriptError';
  }
}

export function refuse(node: Pick<Node, 'start' | 'end'>, message: string): never {
  throw new MongoScriptError(message, node.start, node.end);
}
