import { useMemo } from 'react';
import { VirtualTree } from '@host/renderer/ui';
import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import { documentLines, type DocumentLine } from '@ext/dialect-mongodb/shared/documentRows';
import { readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import { DocumentLineRow } from '../documents/DocumentLineRow';
import { openDepths, useOpenNodes } from '../documents/openNodes';

/** Documents as text whose objects and lists open and close. */
export function PreviewDocuments({
  documentEjsons,
  isVisible
}: {
  readonly documentEjsons: readonly string[];
  readonly isVisible: boolean;
}) {
  const { isOpenTo, toggle } = useOpenNodes();
  const documents = useMemo(() => documentEjsons.map(readEjsonObject), [documentEjsons]);
  const lines = useMemo(() => {
    const depths = openDepths(
      documents.map(value => ({ kind: 'document', value, byteLength: bsonByteLength(value) }))
    );
    return documents.flatMap((document, at) =>
      documentLines(document, 'shell', `d${at}`, isOpenTo(depths[at]))
    );
  }, [documents, isOpenTo]);
  return (
    <VirtualTree<DocumentLine>
      rows={lines}
      getRowId={line => line.id}
      renderRow={line => (
        <DocumentLineRow
          line={line}
          startsDocument={line.depth === 0 && line.text !== '}'}
          onToggle={toggle}
        />
      )}
      estimateRowSize={() => 20}
      isVisible={isVisible}
      className="h-full overflow-y-auto"
    />
  );
}
