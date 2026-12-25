import type { ExportNote } from '@ext/http/shared/transfer/importResult';
import {
  escapeDispositionName,
  escapeQuotedString,
  isSafeMultilineBase,
  PLACEHOLDER_FILE_NAME,
  PLACEHOLDER_FILE_PATH,
  toHex
} from './shared';
import type { CodeMultipartPart, CodeRequest } from './types';

const JAVA_BOUNDARY = '----darang-boundary';
/** OpenJDK 17 rejects these headers with IllegalArgumentException in HttpRequest.Builder. */
const JAVA_RESTRICTED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'expect',
  'upgrade'
]);

/** Quotes a string as a Java double-quoted literal using 3-digit octal escapes for controls. */
export function quoteJava(value: string): string {
  // Control chars use 3-digit octal instead of \u00XX because Java decodes \uXXXX before lexing.
  return escapeQuotedString(
    value,
    code => `\\${code.toString(8).padStart(3, '0')}`,
    code => `\\u${toHex(code, 4)}`
  );
}

/** Uses a Java text block when incidental whitespace and characters cannot alter the value. */
export function quoteJavaBody(value: string): string {
  if (!isSafeMultilineBase(value)) return quoteJava(value);
  if (value.includes('\\') || value.includes('"""') || value.endsWith('"')) {
    return quoteJava(value);
  }
  const lines = value.split('\n');
  if (lines.some(line => /[ \t]$/.test(line))) return quoteJava(value);
  const nonEmptyLines = value.endsWith('\n') ? lines.slice(0, -1) : lines;
  const hasUnindentedLine = nonEmptyLines.some(line => line.length > 0 && !/^[ \t]/.test(line));
  if (!hasUnindentedLine) return quoteJava(value);
  return `"""\n${value}"""`;
}

function formatJavaDuration(timeoutMs: number): string {
  if (Number.isInteger(timeoutMs)) return `Duration.ofMillis(${timeoutMs}L)`;
  return `Duration.ofNanos(${Math.max(1, Math.round(timeoutMs * 1_000_000))}L)`;
}

function emitJavaMultipart(
  parts: readonly CodeMultipartPart[],
  bodyLines: string[],
  imports: Set<string>
): void {
  imports.add('java.io.ByteArrayOutputStream');
  imports.add('java.nio.charset.StandardCharsets');
  bodyLines.push('        var body = new ByteArrayOutputStream();');

  for (const part of parts) {
    const escapedName = escapeDispositionName(part.name);
    if (part.kind === 'text') {
      const typeLine = part.contentType ? `Content-Type: ${part.contentType}\r\n` : '';
      const partHeader = `--${JAVA_BOUNDARY}\r\nContent-Disposition: form-data; name="${escapedName}"\r\n${typeLine}\r\n`;
      bodyLines.push(
        `        body.write(${quoteJava(partHeader)}.getBytes(StandardCharsets.UTF_8));`
      );
      bodyLines.push(
        `        body.write(${quoteJava(part.value)}.getBytes(StandardCharsets.UTF_8));`
      );
      bodyLines.push('        body.write("\\r\\n".getBytes(StandardCharsets.UTF_8));');
    } else {
      imports.add('java.nio.file.Files');
      imports.add('java.nio.file.Path');
      const typeLine = part.contentType ? `Content-Type: ${part.contentType}\r\n` : '';
      const partHeader = `--${JAVA_BOUNDARY}\r\nContent-Disposition: form-data; name="${escapedName}"; filename="${PLACEHOLDER_FILE_NAME}"\r\n${typeLine}\r\n`;
      bodyLines.push(
        `        body.write(${quoteJava(partHeader)}.getBytes(StandardCharsets.UTF_8));`
      );
      bodyLines.push(
        `        body.write(Files.readAllBytes(Path.of(${quoteJava(PLACEHOLDER_FILE_PATH)})));`
      );
      bodyLines.push('        body.write("\\r\\n".getBytes(StandardCharsets.UTF_8));');
    }
  }
  bodyLines.push(
    `        body.write(${quoteJava(`--${JAVA_BOUNDARY}--\r\n`)}.getBytes(StandardCharsets.UTF_8));`
  );
}

/** Generates a complete Java 17+ `Main` class using `java.net.http.HttpClient`. */
export function generateJava(request: CodeRequest): { code: string; notes: ExportNote[] } {
  const imports = new Set<string>([
    'java.net.URI',
    'java.net.http.HttpClient',
    'java.net.http.HttpRequest',
    'java.net.http.HttpResponse'
  ]);
  const notes: ExportNote[] = [];
  const bodyLines: string[] = [];
  const builderCalls: string[] = [`.uri(URI.create(${quoteJava(request.url)}))`];

  if (request.basicAuth) {
    imports.add('java.nio.charset.StandardCharsets');
    imports.add('java.util.Base64');
    const pair = `${request.basicAuth.username}:${request.basicAuth.password}`;
    builderCalls.push(
      `.header("Authorization", "Basic " + Base64.getEncoder().encodeToString(${quoteJava(pair)}.getBytes(StandardCharsets.UTF_8)))`
    );
  }
  for (const header of request.headers) {
    if (JAVA_RESTRICTED_HEADERS.has(header.name.toLowerCase())) {
      notes.push({ kind: 'restricted-header-omitted', name: header.name });
      continue;
    }
    builderCalls.push(`.header(${quoteJava(header.name)}, ${quoteJava(header.value)})`);
  }

  let publisherExpr = 'HttpRequest.BodyPublishers.noBody()';
  const { body } = request;
  if (body) {
    switch (body.kind) {
      case 'text':
        imports.add('java.nio.charset.StandardCharsets');
        publisherExpr = `HttpRequest.BodyPublishers.ofString(${quoteJavaBody(body.text)}, StandardCharsets.UTF_8)`;
        break;
      case 'form':
        imports.add('java.nio.charset.StandardCharsets');
        if (!request.hasUserContentType) {
          builderCalls.push('.header("Content-Type", "application/x-www-form-urlencoded")');
        }
        if (body.fields.length === 0) {
          publisherExpr = 'HttpRequest.BodyPublishers.ofString("", StandardCharsets.UTF_8)';
        } else {
          imports.add('java.net.URLEncoder');
          imports.add('java.util.List');
          imports.add('java.util.Map');
          imports.add('java.util.StringJoiner');
          bodyLines.push('        var formFields = List.of(');
          for (let i = 0; i < body.fields.length; i++) {
            const field = body.fields[i];
            const comma = i + 1 < body.fields.length ? ',' : '';
            bodyLines.push(
              `            Map.entry(${quoteJava(field.name)}, ${quoteJava(field.value)})${comma}`
            );
          }
          bodyLines.push('        );');
          bodyLines.push('        var encoded = new StringJoiner("&");');
          bodyLines.push('        for (var field : formFields) {');
          bodyLines.push(
            '            encoded.add(URLEncoder.encode(field.getKey(), StandardCharsets.UTF_8) + "=" + URLEncoder.encode(field.getValue(), StandardCharsets.UTF_8));'
          );
          bodyLines.push('        }');
          publisherExpr =
            'HttpRequest.BodyPublishers.ofString(encoded.toString(), StandardCharsets.UTF_8)';
        }
        break;
      case 'multipart':
        emitJavaMultipart(body.parts, bodyLines, imports);
        builderCalls.push(
          `.header("Content-Type", ${quoteJava(`multipart/form-data; boundary=${JAVA_BOUNDARY}`)})`
        );
        publisherExpr = 'HttpRequest.BodyPublishers.ofByteArray(body.toByteArray())';
        break;
      case 'file':
        imports.add('java.nio.file.Path');
        publisherExpr = `HttpRequest.BodyPublishers.ofFile(Path.of(${quoteJava(PLACEHOLDER_FILE_PATH)}))`;
        break;
      default:
        body satisfies never;
    }
  }

  if (request.timeoutMs !== undefined) {
    imports.add('java.time.Duration');
    builderCalls.push(`.timeout(${formatJavaDuration(request.timeoutMs)})`);
  }
  builderCalls.push(`.method(${quoteJava(request.method)}, ${publisherExpr})`);

  const redirectMode = request.followRedirects
    ? 'HttpClient.Redirect.NORMAL'
    : 'HttpClient.Redirect.NEVER';
  bodyLines.push(
    `        var client = HttpClient.newBuilder()`,
    `            .followRedirects(${redirectMode})`,
    '            .build();',
    '        var request = HttpRequest.newBuilder()',
    ...builderCalls.map(call => `            ${call}`),
    '            .build();',
    '        var response = client.send(request, HttpResponse.BodyHandlers.ofString());',
    '        System.out.println(response.statusCode());',
    '        System.out.println(response.body());'
  );

  const sortedImports = [...imports].sort();
  const code = [
    ...sortedImports.map(name => `import ${name};`),
    '',
    'public class Main {',
    '    public static void main(String[] args) throws Exception {',
    ...bodyLines,
    '    }',
    '}'
  ].join('\n');

  return { code, notes };
}
