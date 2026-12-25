import {
  escapeDispositionName,
  escapeQuotedString,
  isContentTypeHeader,
  isSafeMultilineBase,
  PLACEHOLDER_FILE_NAME,
  PLACEHOLDER_FILE_PATH,
  toHex
} from './shared';
import type { CodeHeader, CodeRequest } from './types';

/** .NET requires these headers on `HttpContent.Headers`, not `HttpRequestMessage.Headers`. */
const CSHARP_CONTENT_HEADERS = new Set([
  'allow',
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-md5',
  'content-range',
  'content-type',
  'expires',
  'last-modified'
]);

/** Quotes a string as a C# double-quoted literal using `\u00XX` so hex escapes never bleed into neighbors. */
export function quoteCSharp(value: string): string {
  return escapeQuotedString(
    value,
    code => `\\u${toHex(code, 4)}`,
    code => `\\u${toHex(code, 4)}`,
    { 0x0b: '\\v' }
  );
}

/** Uses a C# 11 raw string literal when nothing in the value can terminate or alter it. */
export function quoteCSharpBody(value: string): string {
  if (isSafeMultilineBase(value) && !value.includes('"""')) {
    return `"""\n${value}\n"""`;
  }
  return quoteCSharp(value);
}

function formatCSharpTimeout(timeoutMs: number): string {
  if (Number.isInteger(timeoutMs)) return `TimeSpan.FromMilliseconds(${timeoutMs})`;
  return `TimeSpan.FromTicks(${Math.max(1, Math.round(timeoutMs * 10_000))})`;
}

/** The name of a part with the quotes the format asks for: .NET writes it as it is given. */
const partName = (name: string): string => quoteCSharp(`"${escapeDispositionName(name)}"`);

/** Generates .NET 8 top-level statements using `HttpClient`. */
export function generateCSharp(request: CodeRequest): string {
  const usings = new Set<string>(['System', 'System.Net.Http']);
  const lines: string[] = [];

  if (!request.followRedirects) {
    lines.push('using var handler = new HttpClientHandler { AllowAutoRedirect = false };');
    lines.push('using var client = new HttpClient(handler);');
  } else {
    lines.push('using var client = new HttpClient();');
  }
  if (request.timeoutMs !== undefined) {
    lines.push(`client.Timeout = ${formatCSharpTimeout(request.timeoutMs)};`);
  }

  lines.push(
    `using var request = new HttpRequestMessage(new HttpMethod(${quoteCSharp(request.method)}), new Uri(${quoteCSharp(request.url)}));`
  );

  const requestHeaders: CodeHeader[] = [];
  const contentHeaders: CodeHeader[] = [];
  for (const header of request.headers) {
    if (CSHARP_CONTENT_HEADERS.has(header.name.toLowerCase())) {
      contentHeaders.push(header);
    } else {
      requestHeaders.push(header);
    }
  }

  if (request.basicAuth) {
    usings.add('System.Text');
    const pair = `${request.basicAuth.username}:${request.basicAuth.password}`;
    lines.push(
      `request.Headers.TryAddWithoutValidation("Authorization", "Basic " + Convert.ToBase64String(Encoding.UTF8.GetBytes(${quoteCSharp(pair)})));`
    );
  }
  for (const header of requestHeaders) {
    lines.push(
      `request.Headers.TryAddWithoutValidation(${quoteCSharp(header.name)}, ${quoteCSharp(header.value)});`
    );
  }

  let hasBody = false;
  let contentSetsDefaultType = false;
  const { body } = request;
  if (body) {
    hasBody = true;
    switch (body.kind) {
      case 'text':
        usings.add('System.Text');
        lines.push(
          `request.Content = new ByteArrayContent(Encoding.UTF8.GetBytes(${quoteCSharpBody(body.text)}));`
        );
        break;
      case 'form':
        usings.add('System.Collections.Generic');
        contentSetsDefaultType = true;
        if (body.fields.length === 0) {
          lines.push(
            'request.Content = new FormUrlEncodedContent(Array.Empty<KeyValuePair<string, string>>());'
          );
        } else {
          lines.push('request.Content = new FormUrlEncodedContent(new[]');
          lines.push('{');
          for (const field of body.fields) {
            lines.push(
              `    new KeyValuePair<string, string>(${quoteCSharp(field.name)}, ${quoteCSharp(field.value)}),`
            );
          }
          lines.push('});');
        }
        break;
      case 'multipart': {
        lines.push('using var multipart = new MultipartFormDataContent();');
        let fileIndex = 0;
        let partIndex = 0;
        for (const part of body.parts) {
          if (part.kind === 'text') {
            usings.add('System.Text');
            const content = `new ByteArrayContent(Encoding.UTF8.GetBytes(${quoteCSharp(part.value)}))`;
            if (part.contentType) {
              const partVar = `part${partIndex++}`;
              lines.push(`var ${partVar} = ${content};`);
              lines.push(
                `${partVar}.Headers.TryAddWithoutValidation("Content-Type", ${quoteCSharp(part.contentType)});`
              );
              lines.push(`multipart.Add(${partVar}, ${partName(part.name)});`);
            } else {
              lines.push(`multipart.Add(${content}, ${partName(part.name)});`);
            }
          } else {
            usings.add('System.IO');
            const idx = fileIndex++;
            const streamVar = `fileStream${idx}`;
            const contentVar = `fileContent${idx}`;
            lines.push(
              `using var ${streamVar} = File.OpenRead(${quoteCSharp(PLACEHOLDER_FILE_PATH)});`
            );
            lines.push(`var ${contentVar} = new StreamContent(${streamVar});`);
            if (part.contentType) {
              lines.push(
                `${contentVar}.Headers.TryAddWithoutValidation("Content-Type", ${quoteCSharp(part.contentType)});`
              );
            }
            lines.push(
              `multipart.Add(${contentVar}, ${partName(part.name)}, ${quoteCSharp(PLACEHOLDER_FILE_NAME)});`
            );
          }
        }
        lines.push('request.Content = multipart;');
        break;
      }
      case 'file':
        usings.add('System.IO');
        lines.push(`using var fileStream = File.OpenRead(${quoteCSharp(PLACEHOLDER_FILE_PATH)});`);
        lines.push('request.Content = new StreamContent(fileStream);');
        break;
      default:
        body satisfies never;
    }
  }

  if (contentHeaders.length > 0) {
    if (!hasBody) {
      lines.push('request.Content = new ByteArrayContent(Array.Empty<byte>());');
    }
    const hasCustomContentType = contentHeaders.some(h => isContentTypeHeader(h.name));
    if (contentSetsDefaultType && hasCustomContentType) {
      lines.push('request.Content.Headers.Remove("Content-Type");');
    }
    for (const header of contentHeaders) {
      lines.push(
        `request.Content.Headers.TryAddWithoutValidation(${quoteCSharp(header.name)}, ${quoteCSharp(header.value)});`
      );
    }
  }

  lines.push('');
  lines.push('using var response = await client.SendAsync(request);');
  lines.push('Console.WriteLine((int)response.StatusCode);');
  lines.push('Console.WriteLine(await response.Content.ReadAsStringAsync());');

  const sortedUsings = [...usings].sort();
  return [...sortedUsings.map(name => `using ${name};`), '', ...lines].join('\n');
}
