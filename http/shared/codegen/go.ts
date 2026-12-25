import {
  escapeDispositionName,
  escapeQuotedString,
  isSafeMultilineBase,
  PLACEHOLDER_FILE_NAME,
  PLACEHOLDER_FILE_PATH,
  toHex
} from './shared';
import type { CodeMultipartPart, CodeRequest } from './types';

/** Quotes a string as a Go double-quoted string literal. */
export function quoteGo(value: string): string {
  // Go rejects surrogate code points in \uXXXX escapes, so lone surrogates become U+FFFD.
  return escapeQuotedString(
    value,
    code => `\\x${toHex(code, 2)}`,
    () => '\\uFFFD',
    { 0x0b: '\\v' }
  );
}

/** Uses a raw backtick literal for safe multi-line bodies, otherwise falls back to `quoteGo`. */
export function quoteGoBody(value: string): string {
  if (isSafeMultilineBase(value) && !value.includes('`')) {
    return `\`${value}\``;
  }
  return quoteGo(value);
}

function formatGoTimeout(timeoutMs: number): string {
  if (Number.isInteger(timeoutMs)) return `${timeoutMs} * time.Millisecond`;
  const micros = timeoutMs * 1000;
  if (micros >= 1 && Number.isInteger(micros)) return `${micros} * time.Microsecond`;
  return `${Math.max(1, Math.round(timeoutMs * 1_000_000))} * time.Nanosecond`;
}

function emitGoErrorCheck(lines: string[], indent: string): void {
  lines.push(`${indent}if err != nil {`);
  lines.push(`${indent}\tlog.Fatal(err)`);
  lines.push(`${indent}}`);
}

function emitGoMultipart(
  parts: readonly CodeMultipartPart[],
  lines: string[],
  imports: Set<string>
): void {
  imports.add('bytes');
  imports.add('mime/multipart');
  lines.push('\tvar body bytes.Buffer');
  lines.push('\twriter := multipart.NewWriter(&body)');

  let fileIndex = 0;
  let partIndex = 0;
  for (const part of parts) {
    const escapedName = escapeDispositionName(part.name);
    if (part.kind === 'text') {
      if (!part.contentType) {
        lines.push(
          `\tif err := writer.WriteField(${quoteGo(part.name)}, ${quoteGo(part.value)}); err != nil {`
        );
        lines.push('\t\tlog.Fatal(err)');
        lines.push('\t}');
      } else {
        imports.add('net/textproto');
        const idx = partIndex++;
        const hdr = `header${idx}`;
        const prt = `part${idx}`;
        lines.push(`\t${hdr} := make(textproto.MIMEHeader)`);
        lines.push(
          `\t${hdr}.Set("Content-Disposition", ${quoteGo(`form-data; name="${escapedName}"`)})`
        );
        lines.push(`\t${hdr}.Set("Content-Type", ${quoteGo(part.contentType)})`);
        lines.push(`\t${prt}, err := writer.CreatePart(${hdr})`);
        emitGoErrorCheck(lines, '\t');
        lines.push(`\tif _, err := io.WriteString(${prt}, ${quoteGo(part.value)}); err != nil {`);
        lines.push('\t\tlog.Fatal(err)');
        lines.push('\t}');
      }
    } else {
      imports.add('os');
      const idx = fileIndex++;
      const fVar = `file${idx}`;
      const pVar = `filePart${idx}`;
      if (!part.contentType) {
        lines.push(
          `\t${pVar}, err := writer.CreateFormFile(${quoteGo(part.name)}, ${quoteGo(PLACEHOLDER_FILE_NAME)})`
        );
        emitGoErrorCheck(lines, '\t');
      } else {
        imports.add('net/textproto');
        const hdr = `fileHeader${idx}`;
        lines.push(`\t${hdr} := make(textproto.MIMEHeader)`);
        lines.push(
          `\t${hdr}.Set("Content-Disposition", ${quoteGo(`form-data; name="${escapedName}"; filename="${PLACEHOLDER_FILE_NAME}"`)})`
        );
        lines.push(`\t${hdr}.Set("Content-Type", ${quoteGo(part.contentType)})`);
        lines.push(`\t${pVar}, err := writer.CreatePart(${hdr})`);
        emitGoErrorCheck(lines, '\t');
      }
      lines.push(`\t${fVar}, err := os.Open(${quoteGo(PLACEHOLDER_FILE_PATH)})`);
      emitGoErrorCheck(lines, '\t');
      lines.push(`\tdefer ${fVar}.Close()`);
      lines.push(`\tif _, err := io.Copy(${pVar}, ${fVar}); err != nil {`);
      lines.push('\t\tlog.Fatal(err)');
      lines.push('\t}');
    }
  }
  lines.push('\tif err := writer.Close(); err != nil {');
  lines.push('\t\tlog.Fatal(err)');
  lines.push('\t}');
}

/** Generates a complete Go 1.21+ program using `net/http`. */
export function generateGo(request: CodeRequest): string {
  const imports = new Set<string>(['fmt', 'io', 'log', 'net/http']);
  const bodyLines: string[] = [];
  let bodyExpr = 'nil';
  let setMultipartContentType = false;
  let setFormContentType = false;

  const { body } = request;
  if (body) {
    switch (body.kind) {
      case 'text':
        imports.add('strings');
        bodyExpr = `strings.NewReader(${quoteGoBody(body.text)})`;
        break;
      case 'form':
        imports.add('strings');
        setFormContentType = !request.hasUserContentType;
        if (body.fields.length === 0) {
          bodyExpr = 'strings.NewReader("")';
        } else {
          imports.add('net/url');
          bodyLines.push('\tformFields := []struct{ name, value string }{');
          for (const field of body.fields) {
            bodyLines.push(`\t\t{${quoteGo(field.name)}, ${quoteGo(field.value)}},`);
          }
          bodyLines.push('\t}');
          bodyLines.push('\tvar encoded strings.Builder');
          bodyLines.push('\tfor i, field := range formFields {');
          bodyLines.push('\t\tif i > 0 {');
          bodyLines.push("\t\t\tencoded.WriteByte('&')");
          bodyLines.push('\t\t}');
          bodyLines.push('\t\tencoded.WriteString(url.QueryEscape(field.name))');
          bodyLines.push("\t\tencoded.WriteByte('=')");
          bodyLines.push('\t\tencoded.WriteString(url.QueryEscape(field.value))');
          bodyLines.push('\t}');
          bodyExpr = 'strings.NewReader(encoded.String())';
        }
        break;
      case 'multipart':
        emitGoMultipart(body.parts, bodyLines, imports);
        bodyExpr = '&body';
        setMultipartContentType = true;
        break;
      case 'file':
        // A file read whole has a length to send; an open one goes out in chunks, which some servers refuse.
        imports.add('bytes');
        imports.add('os');
        bodyLines.push(`\tfile, err := os.ReadFile(${quoteGo(PLACEHOLDER_FILE_PATH)})`);
        emitGoErrorCheck(bodyLines, '\t');
        bodyExpr = 'bytes.NewReader(file)';
        break;
      default:
        body satisfies never;
    }
  }

  bodyLines.push(
    `\treq, err := http.NewRequest(${quoteGo(request.method)}, ${quoteGo(request.url)}, ${bodyExpr})`
  );
  emitGoErrorCheck(bodyLines, '\t');

  if (request.basicAuth) {
    bodyLines.push(
      `\treq.SetBasicAuth(${quoteGo(request.basicAuth.username)}, ${quoteGo(request.basicAuth.password)})`
    );
  }
  for (const header of request.headers) {
    if (header.name.toLowerCase() === 'host') {
      // Go ignores a Host entry in req.Header; req.Host is what goes on the wire.
      bodyLines.push(`\treq.Host = ${quoteGo(header.value)}`);
    } else {
      bodyLines.push(`\treq.Header.Add(${quoteGo(header.name)}, ${quoteGo(header.value)})`);
    }
  }
  if (setFormContentType) {
    bodyLines.push('\treq.Header.Set("Content-Type", "application/x-www-form-urlencoded")');
  }
  if (setMultipartContentType) {
    bodyLines.push('\treq.Header.Set("Content-Type", writer.FormDataContentType())');
  }

  if (request.timeoutMs !== undefined || !request.followRedirects) {
    bodyLines.push('\tclient := &http.Client{');
    if (request.timeoutMs !== undefined) {
      imports.add('time');
      bodyLines.push(`\t\tTimeout: ${formatGoTimeout(request.timeoutMs)},`);
    }
    if (!request.followRedirects) {
      bodyLines.push('\t\tCheckRedirect: func(req *http.Request, via []*http.Request) error {');
      bodyLines.push('\t\t\treturn http.ErrUseLastResponse');
      bodyLines.push('\t\t},');
    }
    bodyLines.push('\t}');
  } else {
    bodyLines.push('\tclient := &http.Client{}');
  }

  bodyLines.push('\tresp, err := client.Do(req)');
  emitGoErrorCheck(bodyLines, '\t');
  bodyLines.push('\tdefer resp.Body.Close()');
  bodyLines.push('\trespBody, err := io.ReadAll(resp.Body)');
  emitGoErrorCheck(bodyLines, '\t');
  bodyLines.push('\tfmt.Println(resp.StatusCode)');
  bodyLines.push('\tfmt.Println(string(respBody))');

  const sortedImports = [...imports].sort();
  return [
    'package main',
    '',
    'import (',
    ...sortedImports.map(name => `\t"${name}"`),
    ')',
    '',
    'func main() {',
    ...bodyLines,
    '}'
  ].join('\n');
}
