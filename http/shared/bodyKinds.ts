import type { HttpBody, HttpField, HttpPart } from './collection.types';

export type EditableBodyKind = 'none' | Exclude<HttpBody['kind'], 'unsupported'>;

/** What each kind of body last held, so that going through the kinds loses nothing. */
export type BodyDrafts = Readonly<Partial<Record<HttpBody['kind'], HttpBody>>>;

const toParts = (fields: readonly HttpField[]): HttpPart[] =>
  fields.map(({ id, name, value, enabled }) => ({
    kind: 'text',
    id,
    name,
    value,
    ...(enabled === false && { enabled })
  }));

const toFields = (parts: readonly HttpPart[]): HttpField[] =>
  parts.flatMap(part =>
    part.kind === 'text'
      ? [
          {
            id: part.id,
            name: part.name,
            value: part.value,
            ...(part.enabled === false && { enabled: false })
          }
        ]
      : []
  );

/** A body of another kind: what it held before, else as much of the present one as fits. */
export function changeBodyKind(
  body: HttpBody | undefined,
  kind: EditableBodyKind,
  drafts: BodyDrafts
): HttpBody | undefined {
  if (kind === 'none') return undefined;
  const draft = drafts[kind];
  if (draft) return draft;
  switch (kind) {
    case 'json':
    case 'text':
      return { kind, text: body?.kind === 'json' || body?.kind === 'text' ? body.text : '' };
    case 'form':
      return { kind, fields: body?.kind === 'multipart' ? toFields(body.parts) : [] };
    case 'multipart':
      return { kind, parts: body?.kind === 'form' ? toParts(body.fields) : [] };
    case 'file':
      return { kind, path: '' };
    default:
      return kind satisfies never;
  }
}
