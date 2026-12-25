import type { WidgetSourceEditorProps } from '@host/renderer/widgetSources';
import { Combobox } from '@host/renderer/ui';
import {
  listPathIn,
  referenceIn,
  withListPath,
  withReference
} from '@ext/http/shared/blocks/requestReference';
import { useKnownLists } from './knownLists.store';
import { RequestReferenceFields } from './RequestReferenceFields';

const FIRST_LIST = '';

/** The settings of a widget that takes its rows from a request. */
export function WidgetRequestEditor({ config, onConfigChange }: WidgetSourceEditorProps) {
  const reference = referenceIn(config);
  const path = listPathIn(config);
  const lists = useKnownLists(reference);
  const isKnown = path === undefined || lists.some(list => list.path === path);
  return (
    <div className="flex flex-col gap-3">
      <RequestReferenceFields
        isForWidget
        value={reference}
        onChange={next => {
          // Another request has other lists.
          const isSame =
            next.collectionId === reference.collectionId && next.requestId === reference.requestId;
          onConfigChange(withReference(isSame ? config : withListPath(config, undefined), next));
        }}
      />
      <div className="w-full max-w-xl">
        <Combobox
          label="Rows from"
          hint={
            lists.length === 0
              ? 'Run it to see the lists in its reply. Each row of the list is a row of the chart.'
              : 'Each row of the list is a row of the chart.'
          }
          disabled={reference.requestId === undefined}
          options={[
            { value: FIRST_LIST, label: 'Automatic: the longest list of objects' },
            ...(isKnown ? [] : [{ value: path, label: path }]),
            ...lists.map(list => ({
              value: list.path,
              label: `${list.path} (${list.count.toLocaleString()})`
            }))
          ]}
          value={path ?? FIRST_LIST}
          onChange={next =>
            onConfigChange(withListPath(config, next === FIRST_LIST ? undefined : next))
          }
        />
      </div>
    </div>
  );
}
