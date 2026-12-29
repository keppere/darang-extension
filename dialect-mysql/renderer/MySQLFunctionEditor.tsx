import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { FunctionDefinition } from '@shared/types/query.types';
import {
  ObjectTitle,
  SQLCodeView,
  TabWorkspace,
  saveRoutine,
  setTabDirty,
  useEditorSave,
  useMonacoViewState,
  useObjectEditorTab
} from '@host/renderer/objectEditors';
import { useThemeMode } from '@host/renderer/uiState';
import { Button, Input, Select, Combobox, Toggle } from '@host/renderer/ui';
import { TrashIcon, PlusIcon } from '@host/renderer/icons';
import {
  parseMySQLFunction,
  buildMySQLFunctionDdl,
  buildParamList,
  defaultFunctionFields,
  normalizeRoutineDdl,
  type MySQLFunctionFields
} from './mysqlRoutineDdl';
import type { DataAccess, SqlSecurity } from '../shared/mysqlRoutineText';
import { errorMessage } from '@shared/utils/errors';
import { mysqlColumnTypeCatalog } from '@ext/dialect-mysql/shared/caps/tableEditor';

const SqlEditor = lazy(() =>
  import('@host/renderer/sqlEditor').then(m => ({ default: m.SqlEditor }))
);

interface Props {
  tabId: string;
}

const DATA_ACCESS_OPTIONS: DataAccess[] = [
  'CONTAINS SQL',
  'NO SQL',
  'READS SQL DATA',
  'MODIFIES SQL DATA'
];
const SECURITY_OPTIONS: SqlSecurity[] = ['DEFINER', 'INVOKER'];

const TYPE_OPTIONS = mysqlColumnTypeCatalog.typeGroups.flatMap(g =>
  g.types.map(t => ({ value: t, label: t }))
);

/**
 * Structured editor for MySQL / MariaDB stored functions. Fields drive an assembled
 * `CREATE FUNCTION` DDL (shown read-only under "SQL Preview"); the adapter turns save into a
 * drop-then-create. Dirty state compares the parsed field set against the routine's original
 * definition, so a `SHOW CREATE FUNCTION` that differs only in whitespace / DEFINER doesn't open
 * the editor dirty.
 */
export function MySQLFunctionEditor({ tabId }: Props) {
  const tab = useObjectEditorTab(tabId);
  const computedTheme = useThemeMode();
  const { initialViewState, onSaveViewState } = useMonacoViewState(tabId, 'body');

  const connectionId = tab?.connectionId ?? '';
  const database = tab?.database ?? '';
  const schema = tab?.schema;
  const initialDefinition = tab?.initialDefinition;

  const baseline = useMemo<MySQLFunctionFields>(
    () =>
      initialDefinition?.definition
        ? parseMySQLFunction(initialDefinition.definition)
        : defaultFunctionFields(),
    [initialDefinition]
  );

  const [fields, setFields] = useState<MySQLFunctionFields>(baseline);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<'editor' | 'preview'>('editor');

  // The form starts over from the stored definition when the tab or the definition changes.
  const [opened, setOpened] = useState({ tabId, baseline });
  if (opened.tabId !== tabId || opened.baseline !== baseline) {
    setOpened({ tabId, baseline });
    setError('');
    setIsSaving(false);
    setActiveTab('editor');
    setFields(baseline);
  }

  const ddl = useMemo(() => buildMySQLFunctionDdl(fields, database), [fields, database]);

  const isChanged = useMemo(
    () => JSON.stringify(fields) !== JSON.stringify(baseline),
    [fields, baseline]
  );

  useEffect(() => {
    setTabDirty(tabId, isChanged);
  }, [tabId, isChanged]);

  const patch = (p: Partial<MySQLFunctionFields>) => setFields(f => ({ ...f, ...p }));

  const setParam = (idx: number, key: 'name' | 'type', value: string) =>
    setFields(f => ({
      ...f,
      params: f.params.map((p, i) => (i === idx ? { ...p, [key]: value } : p))
    }));
  const addParam = () =>
    setFields(f => ({ ...f, params: [...f.params, { name: '', type: 'INT' }] }));
  const removeParam = (idx: number) =>
    setFields(f => ({ ...f, params: f.params.filter((_, i) => i !== idx) }));

  const handleDiscard = () => {
    setError('');
    setFields(baseline);
  };

  const handleSave = async () => {
    if (!fields.name.trim()) {
      setError('Function name is required');
      return;
    }
    if (!fields.body.trim()) {
      setError('Function body is empty');
      return;
    }
    setError('');
    setIsSaving(true);
    try {
      const saved: FunctionDefinition = {
        name: fields.name.trim(),
        argTypes: buildParamList(fields.params),
        returnType: fields.returns.trim(),
        language: 'sql',
        definition: ddl
      };
      await saveRoutine({
        tabId,
        connectionId,
        database,
        schema,
        ddl,
        saved
      });
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg || 'Failed to save function');
    } finally {
      setIsSaving(false);
    }
  };

  useEditorSave(tabId, handleSave);

  if (!tab) {
    return (
      <div style={{ padding: 20, color: 'var(--color-error)' }}>
        Function editor state not found.
      </div>
    );
  }

  return (
    <TabWorkspace
      bodyClassName="font-(--font-ui)"
      title={<ObjectTitle kind="function">{fields.name.trim() || 'Function'}</ObjectTitle>}
      actions={
        <>
          {isChanged && (
            <Button variant="secondary" size="sm" onClick={handleDiscard} disabled={isSaving}>
              Discard
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            className="saveBtn"
            onClick={handleSave}
            disabled={isSaving || !fields.name.trim() || !fields.body.trim() || !isChanged}
            loading={isSaving}
          >
            Save
          </Button>
        </>
      }
    >
      {/* Tabs */}
      <div className="border-border flex shrink-0 border-b px-4">
        <button
          className={`cursor-pointer border-x-0 border-t-0 border-b-2 bg-transparent px-5 py-3 text-sm font-medium transition-all duration-150 ${activeTab === 'editor' ? 'text-accent border-b-accent font-semibold' : 'text-text-secondary hover:text-text-primary border-b-transparent'}`}
          onClick={() => setActiveTab('editor')}
        >
          Definition
        </button>
        <button
          className={`cursor-pointer border-x-0 border-t-0 border-b-2 bg-transparent px-5 py-3 text-sm font-medium transition-all duration-150 ${activeTab === 'preview' ? 'text-accent border-b-accent font-semibold' : 'text-text-secondary hover:text-text-primary border-b-transparent'}`}
          onClick={() => setActiveTab('preview')}
        >
          SQL Preview
        </button>
      </div>

      {activeTab === 'editor' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Header fields */}
          <div className="border-border grid shrink-0 grid-cols-2 gap-3 border-b px-4 py-3">
            <Input
              label="Function Name"
              value={fields.name}
              onChange={e => patch({ name: e.target.value })}
              placeholder="function_name"
              disabled={isSaving}
            />
            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-xs font-semibold">Returns</label>
              <Combobox
                options={TYPE_OPTIONS}
                value={fields.returns}
                onChange={v => patch({ returns: v })}
                placeholder="e.g. INT, VARCHAR(255)"
                disabled={isSaving}
              />
            </div>
            <Select
              label="Data Access"
              value={fields.dataAccess}
              onChange={e => patch({ dataAccess: e.target.value as DataAccess })}
              disabled={isSaving}
            >
              {DATA_ACCESS_OPTIONS.map(o => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
            <Select
              label="SQL Security"
              value={fields.sqlSecurity}
              onChange={e => patch({ sqlSecurity: e.target.value as SqlSecurity })}
              disabled={isSaving}
            >
              {SECURITY_OPTIONS.map(o => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
            <Input
              label="Comment"
              value={fields.comment}
              onChange={e => patch({ comment: e.target.value })}
              placeholder="Optional description"
              disabled={isSaving}
            />
            <div className="flex items-end pb-1">
              <Toggle
                label="Deterministic"
                checked={fields.deterministic}
                onChange={e => patch({ deterministic: e.target.checked })}
                disabled={isSaving}
              />
            </div>
          </div>

          {/* Parameters */}
          <div className="border-border shrink-0 border-b px-4 py-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-text-primary text-xs font-semibold">Parameters</span>
              <Button variant="secondary" size="sm" onClick={addParam} disabled={isSaving}>
                <PlusIcon /> Add
              </Button>
            </div>
            <div className="flex max-h-32 flex-col gap-2 overflow-y-auto">
              {fields.params.length === 0 && (
                <div className="text-text-muted text-xs">No parameters.</div>
              )}
              {fields.params.map((p, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    size="sm"
                    className="w-40"
                    value={p.name}
                    onChange={e => setParam(idx, 'name', e.target.value)}
                    placeholder="param_name"
                    disabled={isSaving}
                  />
                  <Combobox
                    options={TYPE_OPTIONS}
                    value={p.type}
                    onChange={v => setParam(idx, 'type', v)}
                    placeholder="type"
                    disabled={isSaving}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeParam(idx)}
                    disabled={isSaving}
                    className="hover:text-error!"
                  >
                    <TrashIcon />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          {/* Body */}
          <div className="text-text-muted border-border shrink-0 border-b px-4 py-1.5 font-mono text-xs">
            Routine body — <span className="text-text-secondary">BEGIN … END</span> or{' '}
            <span className="text-text-secondary">RETURN &lt;expr&gt;</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Suspense fallback={null}>
              <SqlEditor
                value={fields.body}
                onChange={v => patch({ body: v })}
                connectionId={connectionId}
                database={database}
                theme={computedTheme}
                readOnly={isSaving}
                initialViewState={initialViewState}
                onSaveViewState={onSaveViewState}
              />
            </Suspense>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <SQLCodeView sql={normalizeRoutineDdl(ddl)} />
        </div>
      )}

      {error && (
        <div className="border-border shrink-0 border-t px-4 py-2">
          <div className="errorBanner text-error text-sm font-medium" title={error}>
            {error}
          </div>
        </div>
      )}
    </TabWorkspace>
  );
}
