import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Input } from '@host/renderer/ui';

export interface NotebookTitleInputProps {
  id?: string;
  title: string;
  onTitleChange: (nextTitle: string) => void;
  onEnterToBody: () => void;
  onBlur?: () => void;
}

/** Strip line-break characters from a notebook title without collapsing intentional spaces. */
export function sanitizeNotebookTitle(raw: string): string {
  return raw.replace(/[\r\n]+/g, (match, offset: number, source: string) => {
    const before = offset > 0 ? source[offset - 1] : '';
    const after = source[offset + match.length] ?? '';
    if (!before || !after || before === ' ' || after === ' ') return '';
    return ' ';
  });
}

export function NotebookTitleInput({
  id,
  title,
  onTitleChange,
  onEnterToBody,
  onBlur
}: NotebookTitleInputProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef(false);
  const [composingValue, setComposingValue] = useState<string | null>(null);

  const syncHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${el.scrollHeight}px`;
    }
  }, []);

  useLayoutEffect(() => {
    syncHeight();
  }, [title, composingValue, syncHeight]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => syncHeight());
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncHeight]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || isComposingRef.current) return;

    if (e.key === 'Enter') {
      e.preventDefault();
      onEnterToBody();
      return;
    }
    if (e.key === 'ArrowDown') {
      const el = e.currentTarget;
      if (el.selectionStart === el.value.length && el.selectionEnd === el.value.length) {
        e.preventDefault();
        onEnterToBody();
      }
    }
  };

  return (
    <Input
      ref={textareaRef as React.Ref<HTMLInputElement | HTMLTextAreaElement>}
      id={id}
      bare
      multiline
      rows={1}
      aria-label="Notebook title"
      data-testid="notebook-title-input"
      className="notebook-title-input"
      placeholder="Untitled Notebook"
      value={composingValue ?? title}
      onCompositionStart={e => {
        isComposingRef.current = true;
        setComposingValue(e.currentTarget.value);
      }}
      onCompositionUpdate={e => {
        setComposingValue(e.currentTarget.value);
      }}
      onCompositionEnd={e => {
        isComposingRef.current = false;
        setComposingValue(null);
        onTitleChange(sanitizeNotebookTitle(e.currentTarget.value));
      }}
      onChange={e => {
        const nativeComposing =
          'isComposing' in e.nativeEvent &&
          Boolean((e.nativeEvent as { isComposing?: boolean }).isComposing);
        if (isComposingRef.current || nativeComposing) {
          setComposingValue(e.target.value);
          return;
        }
        setComposingValue(null);
        onTitleChange(sanitizeNotebookTitle(e.target.value));
      }}
      onKeyDown={handleKeyDown}
      onBlur={e => {
        if (isComposingRef.current) {
          isComposingRef.current = false;
          setComposingValue(null);
          onTitleChange(sanitizeNotebookTitle(e.currentTarget.value));
        }
        onBlur?.();
      }}
    />
  );
}
