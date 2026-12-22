// ──────────────────────────────────────────────
// DslTranslationView.tsx — Shows the Query DSL Elasticsearch translated a SQL EXPLAIN into
// ──────────────────────────────────────────────

import { useState, useMemo, useRef, useEffect } from 'react';
import { Button } from '@host/renderer/ui';
import { Copy, Check, ExternalLink, Code } from 'lucide-react';
import { log as rootLog } from '@host/renderer/log';
import { useThemeMode } from '@host/renderer/uiState';
import { dialectLabel } from '@host/shared/dialects/registry';
import { errorMessage } from '@shared/utils/errors';
import type { QueryModeTranslationViewProps } from '@host/renderer/dialects';
import { DslJsonEditor } from './DslJsonEditor';

const log = rootLog.child('es-explain');

export function DslTranslationView({
  jsonString,
  dialect,
  connectionId,
  onOpenInTab
}: QueryModeTranslationViewProps) {
  const engine = dialectLabel(dialect);
  const theme = useThemeMode();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    []
  );

  const formattedJson = useMemo(() => {
    try {
      const parsed = JSON.parse(jsonString);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return jsonString;
    }
  }, [jsonString]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formattedJson);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      log.error('Failed to copy DSL', { error: errorMessage(err) });
    }
  };

  const handleOpenInEditor = () => {
    if (!connectionId || !onOpenInTab) return;
    onOpenInTab(formattedJson, 'Translated DSL', 'dsl');
  };

  return (
    <div className="bg-bg-base flex h-full w-full flex-col overflow-hidden">
      <div className="bg-bg-surface-low border-border flex shrink-0 items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-2">
          <Code className="text-accent h-4 w-4" />
          <span className="text-text-primary text-xs font-semibold">
            {engine} Query DSL Translation (EXPLAIN)
          </span>
          <span className="text-text-muted text-[11px]">
            {engine} engine translation via <code className="font-mono">_sql/translate</code>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleCopy}
            title="Copy Query DSL to clipboard"
            icon={
              copied ? (
                <Check className="text-success h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )
            }
          >
            <span>{copied ? 'Copied' : 'Copy DSL'}</span>
          </Button>

          {connectionId && onOpenInTab && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleOpenInEditor}
              title="Open translated DSL in a new editor tab"
              icon={<ExternalLink className="h-3.5 w-3.5" />}
            >
              <span>Open in DSL Tab</span>
            </Button>
          )}
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden">
        <DslJsonEditor value={formattedJson} onChange={() => {}} theme={theme} readOnly />
      </div>
    </div>
  );
}
