import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { generateCSharp } from './csharp';
import { generateGo } from './go';
import { generateJava } from './java';
import { generateJavaScript } from './javascript';
import { prepareCodeRequest } from './prepareCodeRequest';
import { generatePython } from './python';
import { CODE_TARGETS, type CodeResult, type CodeTarget, type CodeTargetInfo } from './types';

export { CODE_TARGETS };
export type { CodeResult, CodeTarget, CodeTargetInfo };

/** Generates runnable code for a request template in the given language target. */
export function generateCode(target: CodeTarget, request: HttpRequestTemplate): CodeResult {
  const prepared = prepareCodeRequest(request);
  if (!prepared.ok) return prepared;

  switch (target) {
    case 'javascript': {
      const code = generateJavaScript(prepared.request);
      return { ok: true, code, notes: prepared.notes };
    }
    case 'python': {
      const code = generatePython(prepared.request);
      return { ok: true, code, notes: prepared.notes };
    }
    case 'go': {
      const code = generateGo(prepared.request);
      return { ok: true, code, notes: prepared.notes };
    }
    case 'java': {
      const { code, notes } = generateJava(prepared.request);
      return { ok: true, code, notes: [...prepared.notes, ...notes] };
    }
    case 'csharp': {
      const code = generateCSharp(prepared.request);
      return { ok: true, code, notes: prepared.notes };
    }
    default:
      return target satisfies never;
  }
}
