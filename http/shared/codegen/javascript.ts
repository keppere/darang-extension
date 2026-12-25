import {
  escapeQuotedString,
  hasRepeatedHeader,
  isContentTypeHeader,
  isSafeMultilineBase,
  mayHoldNonAscii,
  PLACEHOLDER_FILE_NAME,
  PLACEHOLDER_FILE_PATH,
  toHex
} from './shared';
import type { CodeHeader, CodeRequest } from './types';

/** Quotes a string as a JavaScript double-quoted literal. */
export function quoteJs(value: string): string {
  return escapeQuotedString(
    value,
    code => `\\u${toHex(code, 4)}`,
    code => `\\u${toHex(code, 4)}`
  );
}

/** Uses a template literal for safe multi-line bodies, otherwise falls back to `quoteJs`. */
export function quoteJsBody(value: string): string {
  if (
    isSafeMultilineBase(value) &&
    !value.includes('`') &&
    !value.includes('${') &&
    !value.includes('\\')
  ) {
    return `\`${value}\``;
  }
  return quoteJs(value);
}

function basicAuthExpression(username: string, password: string): string {
  const pair = `${username}:${password}`;
  if (!mayHoldNonAscii(pair)) {
    return `\`Basic \${btoa(${quoteJs(pair)})}\``;
  }
  return `\`Basic \${btoa(Array.from(new TextEncoder().encode(${quoteJs(pair)}), (b) => String.fromCharCode(b)).join(""))}\``;
}

/** Generates a standalone ES module using `fetch` (Node 22 and browsers; `node:fs` only for file uploads). */
export function generateJavaScript(request: CodeRequest): string {
  const upperMethod = request.method.toUpperCase();
  const isBodyForbidden =
    request.body !== undefined && (upperMethod === 'GET' || upperMethod === 'HEAD');
  const body = isBodyForbidden ? undefined : request.body;

  const needsOpenAsBlob =
    body?.kind === 'file' ||
    (body?.kind === 'multipart' && body.parts.some(part => part.kind === 'file'));

  const lines: string[] = [];
  if (needsOpenAsBlob) {
    lines.push('import { openAsBlob } from "node:fs";', '');
  }
  if (isBodyForbidden) {
    lines.push('// fetch does not support a body on GET or HEAD requests; the body was omitted.');
  }

  const headers: Array<{ name: string; valueExpr: string }> = [];
  if (request.basicAuth) {
    headers.push({
      name: 'Authorization',
      valueExpr: basicAuthExpression(request.basicAuth.username, request.basicAuth.password)
    });
  }
  for (const header of request.headers) {
    if (isBodyForbidden && !request.hasUserContentType && isContentTypeHeader(header.name)) {
      continue;
    }
    headers.push({ name: header.name, valueExpr: quoteJs(header.value) });
  }

  const headerEntries: CodeHeader[] = headers.map(h => ({ name: h.name, value: '' }));
  const useHeadersObject = hasRepeatedHeader(headerEntries);
  if (useHeadersObject) {
    lines.push('const headers = new Headers();');
    for (const header of headers) {
      lines.push(`headers.append(${quoteJs(header.name)}, ${header.valueExpr});`);
    }
  }

  let bodyExpr: string | undefined;
  if (body) {
    switch (body.kind) {
      case 'text':
        bodyExpr = quoteJsBody(body.text);
        break;
      case 'form':
        if (body.fields.length === 0) {
          bodyExpr = 'new URLSearchParams()';
        } else {
          lines.push('const form = new URLSearchParams([');
          for (const field of body.fields) {
            lines.push(`  [${quoteJs(field.name)}, ${quoteJs(field.value)}],`);
          }
          lines.push(']);');
          bodyExpr = 'form';
        }
        break;
      case 'multipart':
        lines.push('const form = new FormData();');
        if (body.parts.some(part => part.kind === 'text' && part.contentType)) {
          lines.push('// FormData sends a text part with a content type as a file named "blob".');
        }
        for (const part of body.parts) {
          if (part.kind === 'text') {
            const valueExpr = part.contentType
              ? `new Blob([${quoteJs(part.value)}], { type: ${quoteJs(part.contentType)} })`
              : quoteJs(part.value);
            lines.push(`form.append(${quoteJs(part.name)}, ${valueExpr});`);
          } else {
            const options = part.contentType ? `, { type: ${quoteJs(part.contentType)} }` : '';
            lines.push(
              `form.append(${quoteJs(part.name)}, await openAsBlob(${quoteJs(PLACEHOLDER_FILE_PATH)}${options}), ${quoteJs(PLACEHOLDER_FILE_NAME)});`
            );
          }
        }
        bodyExpr = 'form';
        break;
      case 'file':
        bodyExpr = `await openAsBlob(${quoteJs(PLACEHOLDER_FILE_PATH)})`;
        break;
      default:
        body satisfies never;
    }
  }

  const options: string[] = [];
  options.push(`  method: ${quoteJs(request.method)},`);
  if (useHeadersObject) {
    options.push('  headers,');
  } else if (headers.length > 0) {
    options.push('  headers: {');
    for (const header of headers) {
      options.push(`    ${quoteJs(header.name)}: ${header.valueExpr},`);
    }
    options.push('  },');
  }
  if (bodyExpr !== undefined) {
    options.push(`  body: ${bodyExpr},`);
  }
  options.push(`  redirect: ${request.followRedirects ? '"follow"' : '"manual"'},`);
  if (request.timeoutMs !== undefined) {
    const ms = request.timeoutMs < 1 ? Math.ceil(request.timeoutMs) : Math.round(request.timeoutMs);
    options.push(`  signal: AbortSignal.timeout(${ms}),`);
  }

  lines.push(`const response = await fetch(${quoteJs(request.url)}, {`);
  lines.push(...options);
  lines.push('});');
  lines.push('');
  lines.push('console.log(response.status);');
  lines.push('console.log(await response.text());');
  return lines.join('\n');
}
