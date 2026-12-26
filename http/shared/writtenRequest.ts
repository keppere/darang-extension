import type { HttpRequestTemplate } from './collection.types';

/** A request as an assistant writes it. */
export interface WrittenRequest {
  method?: string;
  url: string;
  headers?: readonly { name: string; value: string }[];
  /** JSON, unless a `Content-Type` header says otherwise. */
  body?: string;
}

export function templateOf({
  method,
  url,
  headers = [],
  body
}: WrittenRequest): HttpRequestTemplate {
  const contentType = headers.find(({ name }) => name.trim().toLowerCase() === 'content-type');
  const template: HttpRequestTemplate = {
    method: method?.trim().toUpperCase() || 'GET',
    url: url.trim(),
    params: [],
    headers: headers.map(({ name, value }) => ({
      id: crypto.randomUUID(),
      name: name.trim(),
      value
    }))
  };
  if (!body) return template;
  return {
    ...template,
    body: contentType
      ? { kind: 'text', text: body, contentType: contentType.value }
      : { kind: 'json', text: body }
  };
}
