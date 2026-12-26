/* eslint-disable no-restricted-imports -- this test runs the generated programs, which needs Node */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeCurl } from '@ext/http/shared/transfer/writeCurl';
import { generateCode } from './index';
import { NASTY_STRINGS } from './nastyStrings';
import { quotePython, quotePythonBody } from './python';
import { buildSampleCases, type SampleCase } from './sampleRequests';

const execFileAsync = promisify(execFile);

interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  rawHeaders: string[];
  body: string;
  bodyBase64: string;
}

const IGNORED_HEADERS = new Set([
  'host',
  'user-agent',
  'accept',
  'accept-encoding',
  'connection',
  'content-length',
  'sec-fetch-mode',
  'accept-language',
  'expect'
]);

function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (IGNORED_HEADERS.has(lower)) continue;
    if (lower === 'content-type' && value.toLowerCase().startsWith('multipart/form-data;')) {
      out[lower] = 'multipart/form-data';
      continue;
    }
    if (
      lower === 'content-type' &&
      value.toLowerCase().startsWith('application/x-www-form-urlencoded')
    ) {
      out[lower] = 'application/x-www-form-urlencoded';
      continue;
    }
    out[lower] = value;
  }
  return out;
}

function parseMultipart(
  body: string,
  contentType: string
): Array<{ name: string; filename?: string; contentType?: string; value: string }> {
  const match = /boundary=("?)([^";\s]+)\1/i.exec(contentType);
  if (!match) return [];
  const boundary = `--${match[2]}`;
  const chunks = body.split(boundary).slice(1);
  const parts: Array<{ name: string; filename?: string; contentType?: string; value: string }> = [];
  for (const raw of chunks) {
    if (raw.startsWith('--')) break;
    const trimmed = raw.startsWith('\r\n') ? raw.slice(2) : raw;
    const sep = trimmed.indexOf('\r\n\r\n');
    if (sep === -1) continue;
    const headerBlock = trimmed.slice(0, sep);
    const content = trimmed.slice(sep + 4).replace(/\r\n$/, '');
    const nameMatch = /name="([^"]*)"/i.exec(headerBlock);
    const fileMatch = /filename="([^"]*)"/i.exec(headerBlock);
    const typeMatch = /^content-type:\s*(.+)$/im.exec(headerBlock);
    parts.push({
      name: nameMatch ? nameMatch[1] : '',
      ...(fileMatch ? { filename: fileMatch[1] } : {}),
      ...(typeMatch ? { contentType: typeMatch[1].trim() } : {}),
      value: content
    });
  }
  return parts;
}

function headersFromRaw(rawHeaders: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const key = rawHeaders[i].toLowerCase();
    const val = rawHeaders[i + 1];
    out[key] = out[key] === undefined ? val : `${out[key]}, ${val}`;
  }
  return out;
}

describe('generated code runs against a local HTTP server', () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = '';
  let tempDir = '';
  let lastRequest: RecordedRequest | undefined;
  // Set by the server while a program runs, which the compiler cannot see.
  const recorded = (): RecordedRequest | undefined => lastRequest;
  let followedCount = 0;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'darang-codegen-'));
    await mkdir(join(tempDir, 'path', 'to'), { recursive: true });
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const url = req.url ?? '/';
        if (url === '/followed') {
          followedCount++;
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('followed');
          return;
        }
        lastRequest = {
          method: req.method ?? '',
          url,
          headers: headersFromRaw(req.rawHeaders),
          rawHeaders: req.rawHeaders,
          body: buffer.toString('utf8'),
          bodyBase64: buffer.toString('base64')
        };
        if (url.startsWith('/redirect')) {
          res.writeHead(302, { Location: `${baseUrl}/followed`, 'Content-Type': 'text/plain' });
          res.end('redirecting');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      });
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP server address');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  async function runCase(sample: SampleCase, runner: 'javascript' | 'python' | 'curl') {
    if (sample.fileBytes !== undefined) {
      await writeFile(join(tempDir, 'path', 'to', 'file'), sample.fileBytes, 'utf8');
    }
    lastRequest = undefined;
    const beforeFollowed = followedCount;

    if (runner === 'javascript') {
      const generated = generateCode('javascript', sample.request);
      if (!generated.ok) throw new Error(generated.message);
      const file = join(tempDir, `${sample.id}.mjs`);
      await writeFile(file, generated.code, 'utf8');
      const { stdout } = await execFileAsync('node', [file], { cwd: tempDir });
      return { recorded: recorded(), stdout, followedDelta: followedCount - beforeFollowed };
    }
    if (runner === 'python') {
      const generated = generateCode('python', sample.request);
      if (!generated.ok) throw new Error(generated.message);
      const file = join(tempDir, `${sample.id}.py`);
      await writeFile(file, generated.code, 'utf8');
      const { stdout } = await execFileAsync('python3', [file], { cwd: tempDir });
      return { recorded: recorded(), stdout, followedDelta: followedCount - beforeFollowed };
    }
    const exported = writeCurl(sample.request);
    if (!exported.ok) throw new Error(exported.message);
    // The command names no local file, so the test puts its own there.
    const cmd = exported.command
      .replace('=@;type=', '=@path/to/file;type=')
      .replace("--data-binary '@'", "--data-binary '@path/to/file'");
    const { stdout } = await execFileAsync('sh', ['-c', `${cmd} -s -o - -w '\\n%{http_code}'`], {
      cwd: tempDir
    });
    return { recorded: recorded(), stdout, followedDelta: followedCount - beforeFollowed };
  }

  it('sends matching method, path, headers and body across JavaScript, Python and cURL', async () => {
    const cases = buildSampleCases(baseUrl);

    for (const sample of cases) {
      const follows = sample.request.settings?.followRedirects === false ? 0 : 1;
      const js = await runCase(sample, 'javascript');
      const py = await runCase(sample, 'python');
      const curl = await runCase(sample, 'curl');

      expect(js.recorded, sample.id).toBeDefined();
      expect(py.recorded, sample.id).toBeDefined();
      expect(curl.recorded, sample.id).toBeDefined();
      if (!js.recorded || !py.recorded || !curl.recorded) continue;

      expect(js.followedDelta, `${sample.id} js redirect`).toBe(follows);
      expect(py.followedDelta, `${sample.id} py redirect`).toBe(follows);
      expect(curl.followedDelta, `${sample.id} curl redirect`).toBe(follows);

      expect(js.recorded.method, `${sample.id} js method`).toBe(curl.recorded.method);
      expect(py.recorded.method, `${sample.id} py method`).toBe(curl.recorded.method);
      expect(js.recorded.url, `${sample.id} js url`).toBe(curl.recorded.url);
      expect(py.recorded.url, `${sample.id} py url`).toBe(curl.recorded.url);

      const curlHeaders = normalizeHeaders(curl.recorded.headers);
      const jsHeaders = normalizeHeaders(js.recorded.headers);
      const pyHeaders = normalizeHeaders(py.recorded.headers);

      if (sample.request.body?.kind === 'multipart') {
        expect(jsHeaders, `${sample.id} js headers`).toEqual(pyHeaders);
        const jsParts = parseMultipart(js.recorded.body, js.recorded.headers['content-type'] ?? '');
        const pyParts = parseMultipart(py.recorded.body, py.recorded.headers['content-type'] ?? '');
        const curlParts = parseMultipart(
          curl.recorded.body,
          curl.recorded.headers['content-type'] ?? ''
        );
        const simplify = (parts: ReturnType<typeof parseMultipart>) =>
          parts.map(p => ({ name: p.name, contentType: p.contentType, value: p.value }));
        expect(simplify(jsParts), `${sample.id} js multipart`).toEqual(simplify(pyParts));
        // Ignore curl's text/plain default when our sample sends a typed part.
        expect(
          jsParts.map(p => p.value),
          `${sample.id} multipart values`
        ).toEqual(curlParts.map(p => p.value));
      } else {
        expect(jsHeaders, `${sample.id} js headers`).toEqual(curlHeaders);
        expect(pyHeaders, `${sample.id} py headers`).toEqual(curlHeaders);
        expect(js.recorded.bodyBase64, `${sample.id} js body`).toBe(curl.recorded.bodyBase64);
        expect(py.recorded.bodyBase64, `${sample.id} py body`).toBe(curl.recorded.bodyBase64);
      }

      if (sample.id.startsWith('10-')) {
        expect(js.stdout.startsWith('302')).toBe(true);
        expect(py.stdout.startsWith('302')).toBe(true);
      } else {
        expect(js.stdout.startsWith('200')).toBe(true);
        expect(py.stdout.startsWith('200')).toBe(true);
      }
    }
  }, 60_000);

  it('signs in with a password outside ASCII that is written in place of its variable', async () => {
    const request = {
      method: 'GET',
      url: `${baseUrl}/basic`,
      params: [],
      headers: [],
      auth: { kind: 'basic', username: '{{user}}', password: '{{pass}}' }
    } as const;
    for (const [user, password] of [
      ['ada', 'pw-ünï'],
      ['zażółć', '日本 😀'],
      ['ada', 'plain']
    ]) {
      for (const [target, program, extension] of [
        ['javascript', 'node', 'mjs'],
        ['python', 'python3', 'py']
      ] as const) {
        const generated = generateCode(target, { ...request, params: [], headers: [] });
        if (!generated.ok) throw new Error(generated.message);
        const file = join(tempDir, `basic.${extension}`);
        const code = generated.code.replace('{{user}}', user).replace('{{pass}}', password);
        await writeFile(file, code, 'utf8');
        lastRequest = undefined;
        await execFileAsync(program, [file], { cwd: tempDir });
        expect(recorded()?.headers.authorization, `${target} ${user}`).toBe(
          `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`
        );
      }
    }
  }, 60_000);

  it('round-trips every nasty string through Python 3', async () => {
    const scriptLines = ['import json', 'results = []'];
    const expectedCodePoints = NASTY_STRINGS.map(value => {
      const points: number[] = [];
      for (const ch of value) {
        const cp = ch.codePointAt(0);
        if (cp !== undefined) points.push(cp);
      }
      return points;
    });
    for (const value of NASTY_STRINGS) {
      scriptLines.push(
        `results.append(([ord(c) for c in ${quotePython(value)}], [ord(c) for c in ${quotePythonBody(value)}]))`
      );
    }
    scriptLines.push('print(json.dumps(results))');
    const file = join(tempDir, 'nasty-strings.py');
    await writeFile(file, scriptLines.join('\n'), 'utf8');
    const { stdout } = await execFileAsync('python3', [file], { cwd: tempDir });
    const actual = JSON.parse(stdout) as Array<[number[], number[]]>;
    expect(actual).toHaveLength(NASTY_STRINGS.length);
    for (let i = 0; i < NASTY_STRINGS.length; i++) {
      expect(actual[i][0], `quotePython index ${i}`).toEqual(expectedCodePoints[i]);
      expect(actual[i][1], `quotePythonBody index ${i}`).toEqual(expectedCodePoints[i]);
    }
  });
});
