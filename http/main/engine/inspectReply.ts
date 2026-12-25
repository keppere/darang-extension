import { MAX_FORMATTED_BYTES } from '@ext/http/shared/bodyFormat';
import { captureValues, longEnoughToHide } from '@ext/http/shared/checks/captureValues';
import { evaluateChecks } from '@ext/http/shared/checks/evaluateChecks';
import { readReplyJson, type ReplyJson } from '@ext/http/shared/checks/replyJson';
import type { SecretValue } from '@ext/http/shared/environment';
import type { ScriptHeader } from '@ext/http/shared/scripts/script.types';
import type { HttpReply } from '@ext/http/shared/send.types';
import type { ReplyHead } from './hop';
import type { KnownSecrets } from './knownSecrets';
import { createPatternMatcher } from './matchPattern';
import type { EngineRequest } from './protocol';
import type { WrittenBody } from './replyBody';

export interface ReplyInspection {
  /** Takes the captured values, which are secrets from then on, before the body can be read. */
  look(head: ReplyHead, body: WrittenBody): Promise<void>;
  /** The results. A check of the time needs the end of the request. */
  end(
    head: ReplyHead,
    timeMs: number
  ): Pick<HttpReply, 'checks' | 'captured'> & { capturedValues?: readonly SecretValue[] };
}

const headerPairs = ({ rawHeaders }: ReplyHead): [string, string][] => {
  const pairs: [string, string][] = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    pairs.push([rawHeaders[index], rawHeaders[index + 1]]);
  }
  return pairs;
};

export const headersAsTheyCame = (head: ReplyHead): ScriptHeader[] =>
  headerPairs(head).map(([name, value]) => ({ name, value }));

/** Only a whole body: in a part of one, a value that is not there may still have been sent. */
async function readJson({ size, charset, problem, read }: WrittenBody): Promise<ReplyJson> {
  if (!read) return { ok: false, problem: 'The body went to a file.' };
  if (problem) return { ok: false, problem: 'The body did not come whole.' };
  if (size === 0) return { ok: false, problem: 'The reply has no body.' };
  if (size > MAX_FORMATTED_BYTES) {
    const limit = `${MAX_FORMATTED_BYTES / 1024 / 1024} MB`;
    return { ok: false, problem: `The body is larger than ${limit}.` };
  }
  return readReplyJson(new TextDecoder(charset).decode(await read()));
}

/** Looks at the reply of one request as it came: its checks, and the values it takes for later requests. */
export function inspectReply(
  { checks = [], captures = [] }: Pick<EngineRequest, 'checks' | 'captures'>,
  secrets: KnownSecrets
): ReplyInspection {
  let json: ReplyJson = { ok: false, problem: 'The reply has no body.' };
  let taken: ReturnType<typeof captureValues> | undefined;
  const needsJson =
    checks.some(({ check }) => check?.kind === 'body') ||
    captures.some(capture => 'source' in capture && capture.source.kind === 'body');
  return {
    async look(head, body) {
      if (needsJson) json = await readJson(body);
      if (captures.length === 0) return;
      taken = captureValues(captures, { headers: headerPairs(head), json });
      const hidden = longEnoughToHide(taken.values);
      if (hidden.length > 0) secrets.learn(hidden);
    },
    end: (head, timeMs) => ({
      checks:
        checks.length > 0
          ? evaluateChecks(
              checks,
              { status: head.status, timeMs, headers: headerPairs(head), json },
              { hide: secrets.hide, matches: createPatternMatcher() }
            )
          : undefined,
      captured: taken?.results,
      capturedValues: taken && taken.values.length > 0 ? taken.values : undefined
    })
  };
}
