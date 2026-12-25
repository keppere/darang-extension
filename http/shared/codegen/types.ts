import type { ExportNote } from '@ext/http/shared/transfer/importResult';

export type CodeTarget = 'javascript' | 'python' | 'go' | 'java' | 'csharp';

export interface CodeTargetInfo {
  id: CodeTarget;
  label: string;
  /** The text editor's name for it. */
  language: CodeTarget;
}

export const CODE_TARGETS: readonly CodeTargetInfo[] = [
  { id: 'javascript', label: 'JavaScript (fetch)', language: 'javascript' },
  { id: 'python', label: 'Python (requests)', language: 'python' },
  { id: 'go', label: 'Go (net/http)', language: 'go' },
  { id: 'java', label: 'Java (HttpClient)', language: 'java' },
  { id: 'csharp', label: 'C# (HttpClient)', language: 'csharp' }
];

export type CodeResult =
  { ok: true; code: string; notes: ExportNote[] } | { ok: false; message: string };

export interface CodeHeader {
  name: string;
  value: string;
}

export interface CodeFormField {
  name: string;
  value: string;
}

export type CodeMultipartPart =
  | { kind: 'text'; name: string; value: string; contentType?: string }
  | { kind: 'file'; name: string; contentType?: string };

export type CodeBody =
  | { kind: 'text'; text: string }
  | { kind: 'form'; fields: readonly CodeFormField[] }
  | { kind: 'multipart'; parts: readonly CodeMultipartPart[] }
  | { kind: 'file' };

export interface CodeBasicAuth {
  username: string;
  password: string;
}

/** Language-neutral form of an HTTP request, with template variables kept verbatim. */
export interface CodeRequest {
  method: string;
  url: string;
  headers: readonly CodeHeader[];
  basicAuth?: CodeBasicAuth;
  body?: CodeBody;
  hasUserContentType: boolean;
  timeoutMs?: number;
  followRedirects: boolean;
}
