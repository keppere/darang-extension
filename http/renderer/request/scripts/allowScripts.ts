import type { HttpScripts } from '@ext/http/shared/collection.types';
import { isBlankScript, scriptTextsOf } from '@ext/http/shared/scripts/scriptTexts';
import { httpApi } from '@ext/http/renderer/http.api';
import { askAboutScripts, type ReviewedScript, type ReviewPurpose } from './scriptReview.store';
import { forgetOrigins, originOf } from './typedScripts';

export interface ScriptedRequest {
  name?: string;
  scripts?: HttpScripts;
}

const PHASES = ['before', 'after'] as const;

/** The scripts of `requests` whose text is one of `texts`, each once, in the order they would run. */
export function reviewedScripts(
  requests: readonly ScriptedRequest[],
  texts: ReadonlySet<string>
): ReviewedScript[] {
  const found = new Map<string, ReviewedScript & { requestNames: string[] }>();
  for (const { name = '', scripts } of requests) {
    for (const phase of PHASES) {
      const text = scripts?.[phase]?.text;
      if (isBlankScript(text) || !texts.has(text)) continue;
      const key = `${phase}:${text}`;
      const known = found.get(key);
      if (known) known.requestNames.push(name);
      else found.set(key, { phase, text, requestNames: [name] });
    }
  }
  return [...found.values()];
}

const notAllowed = async (texts: readonly string[]): Promise<string[]> => {
  const known = await httpApi.checkScripts([...texts]);
  return texts.filter((_, index) => !known[index]);
};

/** Settles when the question before is answered: that answer can cover this one. */
let questions: Promise<unknown> = Promise.resolve();

/**
 * Sees to it that the scripts of these requests may run on this device, and answers whether they may. What the user
 * typed here is allowed without a question. Anything else is shown first, and exactly what was shown is allowed.
 */
export async function ensureScriptsAllowed(
  requests: readonly ScriptedRequest[],
  purpose: ReviewPurpose
): Promise<boolean> {
  const texts = [...new Set(requests.flatMap(({ scripts }) => scriptTextsOf(scripts)))];
  if (texts.length === 0 || (await notAllowed(texts)).length === 0) return true;
  const answer = questions.then(() => allowMissing(requests, texts, purpose));
  questions = answer.catch(() => undefined);
  return answer;
}

async function allowMissing(
  requests: readonly ScriptedRequest[],
  texts: readonly string[],
  purpose: ReviewPurpose
): Promise<boolean> {
  const missing = await notAllowed(texts);
  if (missing.length === 0) return true;

  // A script that was allowed and then changed by the user is theirs too.
  const origins = [...new Set(missing.flatMap(text => originOf(text) ?? []))];
  const allowed = origins.length > 0 ? await httpApi.checkScripts(origins) : [];
  const allowedOrigins = new Set(origins.filter((_, index) => allowed[index]));
  const foreign = missing.filter(text => {
    const origin = originOf(text);
    return origin !== undefined && !allowedOrigins.has(origin);
  });
  if (foreign.length > 0) {
    const shown = reviewedScripts(requests, new Set(foreign));
    if (!(await askAboutScripts(purpose, shown))) return false;
  }
  await httpApi.allowScripts(missing);
  forgetOrigins(missing);
  return true;
}
