import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Select, Toggle } from '@host/renderer/ui';
import { confirmChange, sendChange } from '../changeObject';
import { fromControl, readField, toControl, writeField } from '../crd/form';
import type { CrEditor } from '../crd/registry';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';

/**
 * The form for a custom resource that has one (cert-manager, Argo CD, Flux): its common settings over the object's
 * own YAML, and the quick actions its tooling offers. A change in the form is a change to the YAML text; Review
 * hands that text to the editor, so the dry run, the diff, the conflict check and Apply are the ones every edit has.
 */
export function KubeCrForm({
  clusterId,
  object,
  editor,
  yaml,
  parsed,
  locked,
  onReview,
  onChanged
}: {
  clusterId: string;
  object: KubeObjectRef;
  editor: CrEditor;
  /** The manifest as it is now. */
  yaml: string;
  /** The object as the cluster has it, for the quick actions to read. */
  parsed: Record<string, unknown> | null;
  locked: boolean;
  onReview: (draft: string) => void;
  /** A quick action was made: reload the object. */
  onChanged: () => void;
}) {
  const [draft, setDraft] = useState(yaml);
  const [busy, setBusy] = useState<string | null>(null);

  // The object was reloaded (an action, Refresh): the form follows, unless it holds edits that are not reviewed yet.
  const shown = useRef(yaml);
  useEffect(() => {
    setDraft(current => (current === shown.current ? yaml : current));
    shown.current = yaml;
  }, [yaml]);

  const changed = draft !== yaml;
  const actions = useMemo(
    () => editor.actions.filter(a => !a.when || (parsed ? a.when(parsed) : true)),
    [editor, parsed]
  );

  const run = async (id: string) => {
    const action = editor.actions.find(a => a.id === id);
    if (!action) return;
    const asked = await confirmChange(clusterId, {
      title: `${action.label} ${object.name}?`,
      message: action.describe,
      confirmText: action.label
    });
    if (!asked) return;
    setBusy(id);
    try {
      const done = await sendChange(
        clusterId,
        { type: 'patch', ref: object, patch: action.patch(parsed ?? {}, new Date()) },
        asked.confirm
      );
      if (done) onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="text-text-muted text-xs">
        {editor.title} settings. Changes are reviewed against the cluster before they are applied.
      </div>
      <div className="grid max-w-2xl grid-cols-1 gap-3 md:grid-cols-2">
        {editor.fields.map(field => {
          const value = toControl(readField(draft, field.path), field.type);
          const set = (raw: string | boolean) =>
            setDraft(text => writeField(text, field.path, fromControl(raw, field.type)));
          const name = field.path.join('.');
          if (field.type === 'boolean') {
            return (
              <div key={name} className="flex flex-col gap-0.5">
                <Toggle
                  label={field.label}
                  checked={value === true}
                  disabled={locked}
                  onChange={e => set(e.target.checked)}
                />
                {field.help && <span className="text-text-muted text-[11px]">{field.help}</span>}
              </div>
            );
          }
          if (field.type === 'select') {
            return (
              <Select
                key={name}
                size="sm"
                label={field.label}
                value={String(value)}
                disabled={locked}
                onChange={e => set(e.target.value)}
                options={[
                  { value: '', label: '—' },
                  ...(field.options ?? []).map(o => ({ value: o, label: o }))
                ]}
              />
            );
          }
          return (
            <Input
              key={name}
              size="sm"
              label={field.label}
              hint={field.help}
              value={String(value)}
              disabled={locked}
              placeholder={field.placeholder}
              onChange={e => set(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={!changed || locked}
          title={locked ? 'This cluster is read-only' : undefined}
          onClick={() => onReview(draft)}
        >
          Review changes
        </Button>
        {changed && (
          <Button size="sm" onClick={() => setDraft(yaml)}>
            Discard
          </Button>
        )}
        {actions.length > 0 && <span className="bg-border mx-1 h-4 w-px" />}
        {actions.map(action => (
          <Button
            key={action.id}
            size="sm"
            disabled={locked || busy !== null}
            loading={busy === action.id}
            title={locked ? 'This cluster is read-only' : action.describe}
            onClick={() => void run(action.id)}
          >
            {action.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
