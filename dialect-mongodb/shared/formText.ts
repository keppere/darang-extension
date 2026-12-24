// ──────────────────────────────────────────────
// formText.ts: what a person typed into a form, read as what a request needs or as the reason it cannot be.
// ──────────────────────────────────────────────

import { writeEjson } from './mongoEjson';
import { readObjectText } from './mongoFilterText';
import { storedValueRefusal } from './mongoGuard';
import type { MongoScriptProblem } from './mongoScript';
import type { MongoValue } from './mongoValue';
import { readStageBody } from './pipelineStages';

/** `value` is absent when the field is blank. */
export type FieldResult<T> =
  { readonly ok: true; readonly value?: T } | { readonly ok: false; readonly problem: string };

export function readWholeNumber(text: string, min: number, max: number): FieldResult<number> {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true };
  const value = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (value >= min && value <= max) return { ok: true, value };
  const [from, to] = [min, max].map(bound => bound.toLocaleString('en-US'));
  return { ok: false, problem: `Write a whole number from ${from} to ${to}` };
}

const placeOf = ({ line, column, message }: MongoScriptProblem) =>
  `Line ${line}, column ${column}: ${message}`;

/** The server keeps the value and runs it again later, so it may neither write nor run JavaScript. */
function storedEjson(value: MongoValue): FieldResult<string> {
  const refusal = storedValueRefusal(value);
  return refusal ? { ok: false, problem: refusal } : { ok: true, value: writeEjson(value) };
}

/** An object in shell syntax, as Extended JSON. */
export function readStoredObject(text: string, example?: string): FieldResult<string> {
  const result = readObjectText(text, example);
  if (!result.ok) return { ok: false, problem: placeOf(result.problem) };
  return result.object ? storedEjson(result.object) : { ok: true };
}

/** A pipeline in shell syntax, as Extended JSON. */
export function readStoredPipeline(text: string): FieldResult<string> {
  if (text.trim() === '') return { ok: true };
  const result = readStageBody(text);
  if (!result.ok) return { ok: false, problem: placeOf(result.problem) };
  if (result.value.kind !== 'array') {
    return { ok: false, problem: 'Write a list of stages, as in [{ $match: { … } }]' };
  }
  return storedEjson(result.value);
}
