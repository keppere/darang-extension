import { formatPlainDecimalSeconds } from '@ext/http/shared/transfer/writeCurl';
import {
  escapeQuotedString,
  hasLoneSurrogate,
  hasNonAscii,
  isSafeMultilineBase,
  mayHoldNonAscii,
  PLACEHOLDER_FILE_NAME,
  PLACEHOLDER_FILE_PATH,
  toHex
} from './shared';
import type { CodeRequest } from './types';

/** Quotes a string as a Python double-quoted string literal (never an f-string). */
export function quotePython(value: string): string {
  return escapeQuotedString(
    value,
    code => `\\x${toHex(code, 2)}`,
    code => `\\u${toHex(code, 4)}`
  );
}

/** Uses a triple-quoted string for safe multi-line bodies, otherwise falls back to `quotePython`. */
export function quotePythonBody(value: string): string {
  if (
    isSafeMultilineBase(value) &&
    !value.includes('\\') &&
    !value.includes('"""') &&
    !value.endsWith('"')
  ) {
    return `"""${value}"""`;
  }
  return quotePython(value);
}

interface PythonHeaderEntry {
  name: string;
  valueExpr: string;
}

/** Combines repeated headers (RFC 9110) because `requests` accepts a single-value dict. */
function buildPythonHeaders(request: CodeRequest): PythonHeaderEntry[] {
  const indexByName = new Map<string, number>();
  const combined: Array<{ name: string; valueExprs: string[] }> = [];

  const pushHeader = (name: string, valueExpr: string): void => {
    const key = name.toLowerCase();
    const existing = indexByName.get(key);
    if (existing !== undefined) {
      combined[existing].valueExprs.push(valueExpr);
    } else {
      indexByName.set(key, combined.length);
      combined.push({ name, valueExprs: [valueExpr] });
    }
  };

  for (const header of request.headers) {
    pushHeader(header.name, quotePython(header.value));
  }

  return combined.map(({ name, valueExprs }) => {
    if (valueExprs.length === 1) return { name, valueExpr: valueExprs[0] };
    const separator = name.toLowerCase() === 'cookie' ? '; ' : ', ';
    return { name, valueExpr: valueExprs.join(` + ${quotePython(separator)} + `) };
  });
}

// requests encodes a str as Latin-1, in a body and in a sign-in.
function encodedForPython(literal: string, text: string, needsUtf8 = hasNonAscii(text)): string {
  if (hasLoneSurrogate(text)) return `${literal}.encode("utf-8", "replace")`;
  if (needsUtf8) return `${literal}.encode("utf-8")`;
  return literal;
}

const pythonCredential = (text: string): string =>
  encodedForPython(quotePython(text), text, mayHoldNonAscii(text));

function buildPythonMultipart(
  parts: Extract<CodeRequest['body'], { kind: 'multipart' }>['parts']
): { opens: string[]; entries: string[] } {
  const opens: string[] = [];
  const entries: string[] = [];
  let fileIndex = 0;

  for (const part of parts) {
    if (part.kind === 'text') {
      const tuple = part.contentType
        ? `(None, ${quotePython(part.value)}, ${quotePython(part.contentType)})`
        : `(None, ${quotePython(part.value)})`;
      entries.push(`    (${quotePython(part.name)}, ${tuple}),`);
    } else {
      const fileVar = `file_${fileIndex++}`;
      opens.push(`open(${quotePython(PLACEHOLDER_FILE_PATH)}, "rb") as ${fileVar}`);
      const tuple = part.contentType
        ? `(${quotePython(PLACEHOLDER_FILE_NAME)}, ${fileVar}, ${quotePython(part.contentType)})`
        : `(${quotePython(PLACEHOLDER_FILE_NAME)}, ${fileVar})`;
      entries.push(`    (${quotePython(part.name)}, ${tuple}),`);
    }
  }
  return { opens, entries };
}

/** Generates a Python 3.9+ script using the `requests` package. */
export function generatePython(request: CodeRequest): string {
  const lines: string[] = [];
  lines.push('import requests', '');

  const headers = buildPythonHeaders(request);
  const callArgs: string[] = [quotePython(request.method), quotePython(request.url)];

  if (headers.length > 0) {
    lines.push('headers = {');
    for (const header of headers) {
      lines.push(`    ${quotePython(header.name)}: ${header.valueExpr},`);
    }
    lines.push('}');
    callArgs.push('headers=headers');
  }

  if (request.basicAuth) {
    const { username, password } = request.basicAuth;
    callArgs.push(`auth=(${pythonCredential(username)}, ${pythonCredential(password)})`);
  }

  let withOpens: string[] = [];
  let withBodyLines: string[] = [];
  const { body } = request;
  if (body) {
    switch (body.kind) {
      case 'text':
        callArgs.push(`data=${encodedForPython(quotePythonBody(body.text), body.text)}`);
        break;
      case 'form':
        if (body.fields.length === 0) {
          callArgs.push('data=[]');
        } else {
          lines.push('data = [');
          for (const field of body.fields) {
            lines.push(`    (${quotePython(field.name)}, ${quotePython(field.value)}),`);
          }
          lines.push(']');
          callArgs.push('data=data');
        }
        break;
      case 'multipart': {
        const multipart = buildPythonMultipart(body.parts);
        withOpens = multipart.opens;
        if (multipart.entries.length === 0) {
          callArgs.push('files=[]');
        } else {
          const filesLines = ['files = [', ...multipart.entries, ']'];
          if (withOpens.length > 0) withBodyLines = filesLines;
          else lines.push(...filesLines);
          callArgs.push('files=files');
        }
        break;
      }
      case 'file':
        withOpens = [`open(${quotePython(PLACEHOLDER_FILE_PATH)}, "rb") as file_0`];
        callArgs.push('data=file_0');
        break;
      default:
        body satisfies never;
    }
  }

  callArgs.push(`allow_redirects=${request.followRedirects ? 'True' : 'False'}`);
  if (request.timeoutMs !== undefined) {
    callArgs.push(`timeout=${formatPlainDecimalSeconds(request.timeoutMs)}`);
  }

  const requestCall =
    callArgs.length <= 3
      ? `response = requests.request(${callArgs.join(', ')})`
      : `response = requests.request(\n${callArgs.map(arg => `    ${arg},`).join('\n')}\n)`;

  if (withOpens.length > 0) {
    lines.push(`with ${withOpens.join(', ')}:`);
    for (const bodyLine of withBodyLines) {
      lines.push(`    ${bodyLine}`);
    }
    for (const callLine of requestCall.split('\n')) {
      lines.push(`    ${callLine}`);
    }
  } else {
    lines.push(requestCall);
  }

  lines.push('');
  lines.push('print(response.status_code)');
  lines.push('print(response.text)');
  return lines.join('\n');
}
