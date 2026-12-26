import type { HttpCheck } from '../collection.types';
import { checkDemand, expectsTypedCredential } from '../checks/checkTexts';
import { SECRET_MASK } from '../markedText';
import type { HttpCheckResult } from '../send.types';
import type {
  HttpRunEntry,
  HttpRunExportFormat,
  HttpRunInfo,
  HttpRunState,
  HttpRunTotals
} from './run.types';

/** A run that ended, for a file. */
export interface EndedRun {
  info: HttpRunInfo;
  state: HttpRunState;
  endedAt: number;
  totals: HttpRunTotals;
  entries: readonly HttpRunEntry[];
  /** Of each request of `info`, to know which ones expect a credential. */
  checks: readonly (readonly HttpCheck[])[];
}

interface ExportedCheck {
  subject: string;
  demand?: string;
  problem?: string;
}

/** A failed check without what the reply held: that is a piece of its body or headers. */
function exportedCheck(
  { id, subject, demand, problem }: HttpCheckResult,
  checks: readonly HttpCheck[]
): ExportedCheck {
  const check = checks.find(candidate => candidate.id === id);
  const isCredential =
    check !== undefined && check.kind !== 'unsupported' && expectsTypedCredential(check);
  return { subject, demand: isCredential ? checkDemand(check, SECRET_MASK) : demand, problem };
}

const roundMs = (ms: number | undefined): number | undefined =>
  ms === undefined ? undefined : Math.round(ms);

function* jsonParts({ info, state, endedAt, totals, entries, checks }: EndedRun) {
  const head = {
    collection: info.name,
    folder: info.folderName,
    environment: info.environmentName,
    startedAt: new Date(info.startedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    result: state,
    iterations: info.iterations,
    totals
  };
  yield `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "requests": [`;
  let isFirst = true;
  for (const { iteration, request, status, timeMs, failure, notes, ...counts } of entries) {
    const { name, path, method, environment } = info.requests[request];
    const row = {
      iteration,
      name,
      folders: path,
      method,
      environment: environment?.name,
      isPassed: failure === undefined,
      status,
      timeMs: roundMs(timeMs),
      ...counts,
      failure: failure && {
        kind: failure.kind,
        message: failure.message,
        url: failure.url,
        isCut: failure.isCut,
        checks: failure.checks?.map(result => exportedCheck(result, checks[request]))
      },
      notes
    };
    yield `${isFirst ? '' : ','}\n    ${JSON.stringify(row)}`;
    isFirst = false;
  }
  yield '\n  ]\n}\n';
}

/** Everything XML 1.0 cannot hold, not even escaped: control characters, halves of pairs, and two that are none. */
// eslint-disable-next-line no-control-regex -- these are the characters to find
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/gu;

const XML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
  // A reader would make a space of these in an attribute, and drop a carriage return anywhere.
  '\t': '&#9;',
  '\n': '&#10;',
  '\r': '&#13;'
};

export const xmlText = (text: string): string =>
  text.replace(NOT_XML, '\uFFFD').replace(/[&<>"'\t\n\r]/g, character => XML_ESCAPES[character]);

const attributes = (values: Record<string, string | number>): string =>
  Object.entries(values)
    .map(([name, value]) => ` ${name}="${xmlText(String(value))}"`)
    .join('');

const seconds = (ms: number): string => (ms / 1000).toFixed(3);

function failureXml(entry: HttpRunEntry, checks: readonly HttpCheck[]): string {
  const { failure, status } = entry;
  if (!failure) return '';
  const lines = (failure.checks ?? []).map(result => {
    const { subject, demand = '', problem } = exportedCheck(result, checks);
    return `Failed: ${`${subject} ${demand}`.trim()}${problem ? `. ${problem}` : ''}`;
  });
  const message =
    failure.message ??
    (failure.isCut ? 'The details were too many to keep' : undefined) ??
    (entry.checksFailed === 1 ? '1 check failed' : `${entry.checksFailed ?? 0} checks failed`);
  const details = [
    ...lines,
    ...(status === undefined ? [] : [`Status: ${status}`]),
    ...(failure.url === undefined ? [] : [`URL: ${failure.url}`])
  ];
  // An error is a test that could not be made, a failure one whose answer was wrong.
  const tag = failure.kind === 'no-reply' ? 'error' : 'failure';
  return `<${tag}${attributes({ message, type: failure.kind })}>${xmlText(details.join('\n'))}</${tag}>`;
}

/** The entries of each iteration: they are in that order. */
function* byIteration(entries: readonly HttpRunEntry[]): Generator<HttpRunEntry[]> {
  let group: HttpRunEntry[] = [];
  for (const entry of entries) {
    if (group.length > 0 && group[0].iteration !== entry.iteration) {
      yield group;
      group = [];
    }
    group.push(entry);
  }
  if (group.length > 0) yield group;
}

function countsOf(entries: readonly HttpRunEntry[]) {
  let errors = 0;
  let failures = 0;
  let time = 0;
  for (const { failure, timeMs = 0 } of entries) {
    if (failure?.kind === 'no-reply') errors++;
    else if (failure) failures++;
    time += timeMs;
  }
  return { tests: entries.length, failures, errors, time: seconds(time) };
}

function* junitParts({ info, entries, checks }: EndedRun) {
  const name = info.folderName === undefined ? info.name : `${info.name} / ${info.folderName}`;
  yield `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites${attributes({ name, ...countsOf(entries) })}>\n`;
  const timestamp = new Date(info.startedAt).toISOString();
  for (const group of byIteration(entries)) {
    const suite = {
      name: `Iteration ${group[0].iteration}`,
      ...countsOf(group),
      skipped: 0,
      timestamp
    };
    yield `  <testsuite${attributes(suite)}>\n`;
    for (const entry of group) {
      const request = info.requests[entry.request];
      const testcase = {
        name: `${request.method} ${request.name}`,
        classname: [name, ...request.path].join(' / '),
        time: seconds(entry.timeMs ?? 0)
      };
      yield `    <testcase${attributes(testcase)}>${failureXml(entry, checks[entry.request])}</testcase>\n`;
    }
    yield '  </testsuite>\n';
  }
  yield '</testsuites>\n';
}

/** The text of a report, a piece at a time: a long one would hold up the process that writes it. */
export const reportParts = (run: EndedRun, format: HttpRunExportFormat): Generator<string> =>
  format === 'json' ? jsonParts(run) : junitParts(run);
