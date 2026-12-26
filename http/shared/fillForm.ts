import type { HttpField } from './collection.types';
import { encodeMarked, joinMarked, plainText, type MarkedText } from './markedText';
import { encodeFormValue } from './percentEncoding';
import { fillText, type FillProblem, type Filled, type VariableScope } from './variables';

/** The `application/x-www-form-urlencoded` body of a form's enabled fields. */
export function fillForm(fields: readonly HttpField[], scope: VariableScope): Filled<MarkedText> {
  const problems: FillProblem[] = [];
  const pieces: MarkedText[] = [];
  for (const field of fields) {
    if (field.enabled === false || (field.name === '' && field.value === '')) continue;
    const name = fillText(field.name, scope);
    const value = fillText(field.value, scope);
    if (name.ok && value.ok) {
      if (pieces.length > 0) pieces.push(plainText('&'));
      pieces.push(
        encodeMarked(name.value, encodeFormValue),
        plainText('='),
        encodeMarked(value.value, encodeFormValue)
      );
    }
    for (const filled of [name, value]) {
      if (filled.ok) continue;
      problems.push(...filled.problems.map(problem => ({ ...problem, fieldId: field.id })));
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: joinMarked(pieces) };
}
