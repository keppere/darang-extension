import type { ReadOnlyQuery, ReadOnlyRows } from '@host/main/readOnlyQuery';
import { sleep } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import { clamp } from '@shared/utils/math';
import type { DatabaseCheck, HttpCheck } from '@ext/http/shared/collection.types';
import { checkDemand, checkSubject } from '@ext/http/shared/checks/checkTexts';
import { databaseFinding, type DatabaseFinding } from '@ext/http/shared/checks/databaseFinding';
import { databaseChecksOf, fillExpected } from '@ext/http/shared/checks/prepareChecks';
import { fillProblemText } from '@ext/http/shared/fillProblemText';
import { maskMarked, type MarkedText } from '@ext/http/shared/markedText';
import { createSecretFinder, maskSecrets } from '@ext/http/shared/secretFinder';
import type { SecretValue } from '@ext/http/shared/environment';
import type { HttpCheckResult, HttpReply } from '@ext/http/shared/send.types';
import { fillText, type VariableScope } from '@ext/http/shared/variables';
import type { FinalOutcome } from '../exchange';
import { withReply } from '../withReply';

/** Each can wait for a minute, one after another. */
export const MAX_DATABASE_CHECKS = 20;
const MAX_ROWS = 1000;
const QUERY_TIMEOUT_MS = 30_000;
const FIRST_PAUSE_MS = 250;
const LONGEST_PAUSE_MS = 4000;
const MAX_SHOWN = 300;
/** Masking looks through all of a value, so that no secret is cut in two. */
const MAX_MASKED = 100_000;

export type RunReadOnlyQuery = (query: ReadOnlyQuery) => Promise<ReadOnlyRows>;

export interface DatabaseCheckInput {
  /** The variables as they are after the reply, its captured values among them. */
  scope: VariableScope;
  /** The names a query may not have: what a database logs is no place for a secret. */
  secretNames: ReadonlySet<string>;
  /** Everything to mask in what is shown. */
  secrets: readonly SecretValue[];
  signal: AbortSignal;
}

/** The value a placeholder of a query is bound to. A captured value may go there, a secret of the environment never. */
function bindable(name: string, { scope, secretNames }: DatabaseCheckInput): string {
  const filled = fillText(`{{${name}}}`, scope);
  if (!filled.ok) throw new Error(fillProblemText(filled.problems[0]));
  const { text, secrets } = filled.value;
  const secret = secrets.flatMap(({ names }) => names).find(used => secretNames.has(used));
  if (secret !== undefined) {
    throw new Error(`:${name} is the secret "${secret}", which is not sent to a database.`);
  }
  return text;
}

function queryProblem({ connectionId, query }: DatabaseCheck): string | undefined {
  if (connectionId === '') return 'Choose a connection.';
  if (query.text.trim() === '') return 'Enter a query.';
  const [, name] = /\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/.exec(query.text) ?? [];
  return name === undefined
    ? undefined
    : `Write :${name} for the variable ${name}, without quotes. Its value is bound, and never becomes part of the query.`;
}

/** Asks until the answer is as expected or the time is over. */
async function ask(
  check: DatabaseCheck,
  expected: string,
  input: DatabaseCheckInput,
  runQuery: RunReadOnlyQuery
): Promise<DatabaseFinding> {
  const { signal } = input;
  const end = Date.now() + (check.waitMs ?? 0);
  for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LONGEST_PAUSE_MS)) {
    const limit = AbortSignal.timeout(QUERY_TIMEOUT_MS);
    let finding: DatabaseFinding;
    try {
      const rows = await runQuery({
        connectionId: check.connectionId,
        database: check.database,
        sql: check.query.text,
        valueFor: name => bindable(name, input),
        maxRows: MAX_ROWS,
        signal: AbortSignal.any([signal, limit])
      });
      finding = databaseFinding(check, rows, expected);
    } catch (err) {
      signal.throwIfAborted();
      const reason = limit.aborted
        ? `The query took longer than ${QUERY_TIMEOUT_MS / 1000} s.`
        : errorMessage(err);
      return { isPassed: false, problem: reason };
    }
    const left = end - Date.now();
    if (finding.isPassed || left <= 0) return finding;
    await sleep(clamp(pause, 0, left), signal);
  }
}

const NOT_ASKED = 'It was cancelled before the database gave the expected answer.';

async function askUnlessCancelled(...asked: Parameters<typeof ask>): Promise<DatabaseFinding> {
  const [, , { signal }] = asked;
  try {
    signal.throwIfAborted();
    return await ask(...asked);
  } catch (err) {
    if (!signal.aborted) throw err;
    return { isPassed: false, problem: NOT_ASKED };
  }
}

/** Makes the checks that ask a database, one after another. Those that a cancel leaves open fail, and say so. */
export async function runDatabaseChecks(
  checks: readonly DatabaseCheck[],
  input: DatabaseCheckInput,
  runQuery: RunReadOnlyQuery
): Promise<HttpCheckResult[]> {
  const findSecrets = createSecretFinder(input.secrets);
  const show = (text: string): string => {
    if (text.length > MAX_MASKED) return 'a value too long to show';
    const masked = maskSecrets(text, findSecrets);
    return masked.length > MAX_SHOWN ? `${masked.slice(0, MAX_SHOWN)}…` : masked;
  };
  const results: HttpCheckResult[] = [];
  // The first one too many says so for all of them.
  for (const [index, check] of checks.slice(0, MAX_DATABASE_CHECKS + 1).entries()) {
    const filled = fillExpected(check.expected, input.scope);
    const expected: MarkedText | undefined = 'value' in filled ? filled.value : undefined;
    const known =
      index >= MAX_DATABASE_CHECKS
        ? `A request asks a database ${MAX_DATABASE_CHECKS} times at most.`
        : 'problem' in filled
          ? filled.problem
          : queryProblem(check);
    const finding: DatabaseFinding =
      known === undefined && expected
        ? await askUnlessCancelled(check, expected.text, input, runQuery)
        : { isPassed: false, problem: known };
    results.push({
      id: check.id,
      subject: checkSubject(check),
      demand: checkDemand(check, show(expected ? maskMarked(expected) : check.expected)),
      isPassed: finding.isPassed,
      actual: finding.actual === undefined ? undefined : show(finding.actual),
      problem: finding.problem === undefined ? undefined : show(finding.problem)
    });
  }
  return results;
}

/** All results in the order of the checks. What belongs to none of them, such as a limit, comes last. */
function inOrderOf(
  checks: readonly HttpCheck[],
  results: readonly HttpCheckResult[]
): HttpCheckResult[] {
  const places = new Map(checks.map(({ id }, index) => [id, index]));
  const placeOf = ({ id }: HttpCheckResult): number => places.get(id) ?? checks.length;
  return [...results].sort((a, b) => placeOf(a) - placeOf(b));
}

export interface WithDatabaseDeps {
  runQuery: RunReadOnlyQuery;
  /** For somebody who waits for the reply. A cancel then only ends the asking: the request was sent and answered. */
  onAsking?: (status: number) => void;
  discard(replyIds: string[]): void;
  signal: AbortSignal;
}

/** Asks the database once a reply is there, and puts the answers among those about the reply. */
export async function withDatabaseChecks(
  outcome: FinalOutcome,
  checks: readonly HttpCheck[],
  readInput: () => Omit<DatabaseCheckInput, 'signal'>,
  { runQuery, onAsking, discard, signal }: WithDatabaseDeps
): Promise<FinalOutcome> {
  const ofDatabase = databaseChecksOf(checks);
  if (outcome.kind !== 'reply' || ofDatabase.length === 0) return outcome;
  const work = async (reply: HttpReply): Promise<HttpReply> => {
    const input = { ...readInput(), signal };
    const results = await runDatabaseChecks(ofDatabase, input, runQuery);
    return { ...reply, checks: inOrderOf(checks, [...(reply.checks ?? []), ...results]) };
  };
  if (!onAsking || signal.aborted) return withReply(outcome, work, { signal, discard });
  onAsking(outcome.reply.status);
  try {
    return { ...outcome, reply: await work(outcome.reply) };
  } catch (err) {
    discard([outcome.reply.replyId]);
    throw err;
  }
}
