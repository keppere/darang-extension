import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Sliders, Plus, ArrowLeft, Trash2 } from 'lucide-react';
import type { DashboardVariable } from '@shared/types/query.types';
import { Combobox, Input, Checkbox, Button } from '@host/renderer/ui';
import { VariableValueControls } from './VariableValueControls';
import { DatasourceOption } from './options';
import type { DataSource } from '../widgetSource';
import { useHostScopedConnectionsKeeping } from '@host/renderer/query';

interface Props {
  variables: DashboardVariable[];
  onSave: (variables: DashboardVariable[]) => void;
  /** Where a variable starts when it becomes a query. */
  startingSource: DataSource;
}

// Single entry point for dashboard template variables: pick the active value
// for each one, or add/edit/delete their definitions — all from one popover
// anchored to the SQL editor's header, instead of a separate dashboard-level
// dialog. Variables stay dashboard-scoped (shared across every widget).
export function VariablesPopover({ variables, onSave, startingSource }: Props) {
  const configs = useHostScopedConnectionsKeeping(...variables.map(v => v.connectionId));
  const [isOpen, setIsOpen] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [coords, setCoords] = useState({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  // A dropdown's list is a portal in `body`, so only React's bubbling tells that a press on it belongs to this popover.
  const pressedInside = useRef(false);

  // Position below the trigger, flipping up / clamping to the viewport so it's
  // never clipped — same approach as the ColorPicker popover.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const update = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const popH = popRef.current?.offsetHeight || 320;
      const popW = popRef.current?.offsetWidth || 300;
      const margin = 8;

      const spaceBelow = window.innerHeight - rect.bottom;
      const showAbove = spaceBelow < popH && rect.top > popH;
      const rawTop = showAbove ? rect.top - popH - 4 : rect.bottom + 4;
      const top = Math.max(margin, Math.min(rawTop, window.innerHeight - popH - margin));

      // Right-align under the trigger — it usually sits near the right edge of the header.
      const rawLeft = rect.right - popW;
      const left = Math.max(margin, Math.min(rawLeft, window.innerWidth - popW - margin));

      setCoords({ top: top + window.scrollY, left: left + window.scrollX });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      const isInside = pressedInside.current;
      pressedInside.current = false;
      if (isInside || triggerRef.current?.contains(e.target as Node)) return;
      setIsOpen(false);
      setEditingIndex(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setEditingIndex(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [isOpen]);

  const updateVar = (index: number, patch: Partial<DashboardVariable>) => {
    onSave(variables.map((v, i) => (i === index ? { ...v, ...patch } : v)));
  };

  const handleAdd = () => {
    const newVar: DashboardVariable = {
      name: `var_${variables.length + 1}`,
      label: `Variable ${variables.length + 1}`,
      type: 'custom',
      options: ['option1', 'option2'],
      value: 'option1',
      multi: false,
      includeAll: true,
      allValue: '*'
    };
    onSave([...variables, newVar]);
    setEditingIndex(variables.length);
  };

  const handleDelete = (index: number) => {
    onSave(variables.filter((_, i) => i !== index));
    setEditingIndex(null);
  };

  const handleChangeValue = (name: string, value: string | string[]) => {
    onSave(variables.map(v => (v.name === name ? { ...v, value } : v)));
  };

  const editingVar = editingIndex !== null ? variables[editingIndex] : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title="Dashboard variables"
        onClick={() => setIsOpen(o => !o)}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
          isOpen
            ? 'border-accent text-accent bg-accent/10'
            : 'border-border text-text-secondary hover:border-accent hover:text-accent'
        }`}
      >
        <Sliders size={13} />
      </button>

      {isOpen &&
        createPortal(
          <div
            ref={popRef}
            onMouseDown={() => {
              pressedInside.current = true;
            }}
            className="bg-bg-surface-high border-border fixed z-1000 w-[300px] rounded-lg border p-3 shadow-xl"
            style={{ top: coords.top, left: coords.left }}
          >
            {editingVar && editingIndex !== null ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setEditingIndex(null)}
                    className="text-text-muted hover:text-text-primary flex items-center gap-1 text-xs"
                  >
                    <ArrowLeft size={13} /> Back
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(editingIndex)}
                    className="text-error hover:text-error-hover flex items-center gap-1 text-xs"
                  >
                    <Trash2 size={12} /> Delete
                  </button>
                </div>

                <Input
                  label="Name (used in SQL as $name)"
                  value={editingVar.name}
                  onChange={e =>
                    updateVar(editingIndex, {
                      name: e.target.value.trim().replace(/[^a-zA-Z0-9_]/g, '')
                    })
                  }
                  placeholder="e.g. status"
                />
                <Input
                  label="Display label"
                  value={editingVar.label || ''}
                  onChange={e => updateVar(editingIndex, { label: e.target.value })}
                  placeholder="e.g. Order Status"
                />

                <div className="flex flex-col gap-1">
                  <label className="text-text-muted text-[10px] font-semibold uppercase">
                    Type
                  </label>
                  <Combobox
                    options={[
                      { value: 'custom', label: 'Custom options (static list)' },
                      { value: 'query', label: 'Query (SQL driven)' },
                      { value: 'textbox', label: 'Text box (free text)' }
                    ]}
                    value={editingVar.type || 'custom'}
                    onChange={val =>
                      updateVar(editingIndex, {
                        type: val as 'query' | 'custom' | 'textbox',
                        ...(val === 'query' && !editingVar.connectionId ? startingSource : {})
                      })
                    }
                  />
                </div>

                {editingVar.type === 'query' && (
                  <DatasourceOption
                    key={editingIndex}
                    connectionId={editingVar.connectionId || ''}
                    database={editingVar.database || ''}
                    onChange={source => updateVar(editingIndex, source)}
                    configs={configs}
                  />
                )}

                {editingVar.type === 'custom' && (
                  <Input
                    label="Comma-separated options"
                    value={editingVar.options.join(', ')}
                    onChange={e => {
                      const opts = e.target.value
                        .split(',')
                        .map(s => s.trim())
                        .filter(Boolean);
                      updateVar(editingIndex, {
                        options: opts,
                        value: editingVar.multi
                          ? Array.isArray(editingVar.value)
                            ? editingVar.value
                            : [editingVar.value]
                          : opts[0] || ''
                      });
                    }}
                    placeholder="e.g. active, pending, completed"
                  />
                )}

                {editingVar.type === 'query' && (
                  <div className="flex flex-col gap-1">
                    <label className="text-text-muted text-[10px] font-semibold uppercase">
                      SQL query (first column populates options)
                    </label>
                    <textarea
                      rows={3}
                      className="border-border bg-bg-surface text-text-primary focus:ring-accent rounded border p-2 font-mono text-[11px] focus:ring-1 focus:outline-none"
                      value={editingVar.querySql || ''}
                      onChange={e => updateVar(editingIndex, { querySql: e.target.value })}
                      placeholder="SELECT DISTINCT status FROM orders ORDER BY status;"
                    />
                  </div>
                )}

                {editingVar.type !== 'textbox' && (
                  <div className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-2">
                    <Checkbox
                      checked={!!editingVar.multi}
                      onChange={e =>
                        updateVar(editingIndex, {
                          multi: e.target.checked,
                          value: e.target.checked
                            ? [String(editingVar.value || '')]
                            : String(
                                Array.isArray(editingVar.value)
                                  ? editingVar.value[0] || ''
                                  : editingVar.value
                              )
                        })
                      }
                      label="Multi-select"
                    />
                    <Checkbox
                      checked={!!editingVar.includeAll}
                      onChange={e => updateVar(editingIndex, { includeAll: e.target.checked })}
                      label='Include "All" option'
                    />
                    {editingVar.includeAll && (
                      <Input
                        label='"All" value (default *)'
                        value={editingVar.allValue || '*'}
                        onChange={e => updateVar(editingIndex, { allValue: e.target.value })}
                        placeholder="*"
                      />
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-text-secondary text-xs font-semibold">
                    Dashboard variables ({variables.length})
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-6! px-2! text-[11px]!"
                    icon={<Plus size={11} />}
                    onClick={handleAdd}
                  >
                    Add
                  </Button>
                </div>

                {variables.length === 0 ? (
                  <div className="text-text-muted text-[11px] italic">
                    No dashboard variables yet. Every widget can reference the same variable, e.g.{' '}
                    <code className="font-mono">$my_group_by</code>.
                  </div>
                ) : (
                  <VariableValueControls
                    variables={variables}
                    onChangeValue={handleChangeValue}
                    onEdit={setEditingIndex}
                    onDelete={handleDelete}
                  />
                )}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
