import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import { readStageBody } from '@ext/dialect-mongodb/shared/pipelineStages';

/** A value from shell syntax, as a test writes it. */
export function parseTestValue(text: string): MongoValue {
  const result = readStageBody(text);
  if (!result.ok) throw new Error(result.problem.message);
  return result.value;
}

export const mongoValueText = shellText;
