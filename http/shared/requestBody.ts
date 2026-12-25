import { baseNameOf } from './fileGrants';
import { maskMarked, type MarkedText } from './markedText';

/** A body as the parts it is sent in. A file is named here and read where it is sent, one chunk at a time. */
export type BodyPiece = { kind: 'text'; content: MarkedText } | { kind: 'file'; path: string };

export const textsOf = (pieces: readonly BodyPiece[]): MarkedText[] =>
  pieces.flatMap(piece => (piece.kind === 'text' ? [piece.content] : []));

/** For a preview: secrets masked, and each file by its name. */
export const shownBody = (pieces: readonly BodyPiece[]): string =>
  pieces
    .map(piece =>
      piece.kind === 'text' ? maskMarked(piece.content) : `[contents of ${baseNameOf(piece.path)}]`
    )
    .join('');
