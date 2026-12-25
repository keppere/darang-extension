import type { HttpDocs } from '@ext/http/shared/collection.types';
import { LazyTextBox } from './LazyTextBox';

export interface DocsSectionProps {
  docs: HttpDocs | undefined;
  onChange: (docs: HttpDocs | undefined) => void;
}

export function DocsSection({ docs, onChange }: DocsSectionProps) {
  return (
    <LazyTextBox
      label="Notes, in Markdown"
      language="markdown"
      value={docs?.markdown ?? ''}
      onChange={markdown => onChange(markdown === '' ? undefined : { ...docs, markdown })}
      exposeAs="e2eHttpDocs"
    />
  );
}
