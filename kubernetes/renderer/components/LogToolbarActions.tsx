import { useCallback, useEffect, useRef, useState } from 'react';
import { showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import type { ReactNode } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { Button, Toggle, Tooltip } from '@host/renderer/ui';
import { splitHighlight } from '../logLines';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-logs');

export interface LogToolbarActionsProps {
  lines: readonly string[];
  fileName: string;
  wrap?: boolean;
  onWrapChange?: (wrap: boolean) => void;
  onError?: (err: Error) => void;
}

function ToolbarIconButton({
  label,
  icon,
  disabled,
  onClick
}: {
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip content={label}>
      <span className="inline-flex" tabIndex={disabled ? 0 : undefined}>
        <Button
          variant="icon"
          size="sm"
          aria-label={label}
          icon={icon}
          disabled={disabled}
          onClick={onClick}
        >
          <span className="sr-only">{label}</span>
        </Button>
      </span>
    </Tooltip>
  );
}

/**
 * Shared controls for pod and merged logs: Wrap toggle, Copy to clipboard, and Save… to file.
 */
export function LogToolbarActions({
  lines,
  fileName,
  wrap,
  onWrapChange,
  onError
}: LogToolbarActionsProps) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    []
  );

  const handleCopy = useCallback(async () => {
    try {
      if (!navigator?.clipboard?.writeText) throw new Error('The clipboard is not available here.');
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      onError?.(err as Error);
    }
  }, [lines, onError]);

  const handleSave = useCallback(async () => {
    try {
      const filePath = await bestEffort(
        showSaveFileDialog({
          defaultPath: fileName,
          filters: [{ name: 'Log files', extensions: ['log', 'txt'] }]
        }),
        'show the save dialog',
        log
      );
      if (!filePath) return;
      await writeLocalFile(filePath, lines.length > 0 ? `${lines.join('\n')}\n` : '');
    } catch (err) {
      onError?.(err as Error);
    }
  }, [lines, fileName, onError]);

  return (
    <div className="flex items-center gap-2">
      {wrap !== undefined && onWrapChange && (
        <Toggle label="Wrap" checked={wrap} onChange={e => onWrapChange(e.target.checked)} />
      )}
      <ToolbarIconButton
        label={copied ? 'Copied' : 'Copy'}
        icon={copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
        disabled={lines.length === 0}
        onClick={() => void handleCopy()}
      />
      <ToolbarIconButton
        label="Save…"
        icon={<Download size={14} />}
        disabled={lines.length === 0}
        onClick={() => void handleSave()}
      />
    </div>
  );
}

/**
 * Renders text with filter matches highlighted in `<mark>` elements styled with Tier 2 tokens.
 * Non-matching parts and empty filters render text unchanged without any DOM overhead.
 */
export function HighlightedText({ text, filter }: { text: string; filter: string }) {
  if (!text) return ' ';
  if (!filter.trim()) return text;
  const parts = splitHighlight(text, filter);
  if (parts.length === 1 && !parts[0].match) return parts[0].text;
  return (
    <>
      {parts.map((part, i) =>
        part.match ? (
          <mark key={i} className="bg-warning-subtle text-text-primary rounded-sm">
            {part.text}
          </mark>
        ) : (
          part.text
        )
      )}
    </>
  );
}
