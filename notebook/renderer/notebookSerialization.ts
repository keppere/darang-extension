import type {
  LegacyNotebookDocumentV1,
  NotebookDocumentV2
} from '@ext/notebook/shared/notebookTypes';
import { validateProseMirrorDoc } from '@ext/notebook/renderer/notebookSchema';
import {
  canonicalNotebookHash,
  createEmptyNotebookV2,
  createEmptyProseMirrorDoc,
  serializeNotebookV2,
  stripDefaultNotebookAttrs
} from '@ext/notebook/shared/notebookDocument';
import { migrateNotebookV1ToV2 } from '@ext/notebook/renderer/notebookMigration';

export { canonicalNotebookHash, createEmptyNotebookV2, serializeNotebookV2 };

export type NotebookValidationResult =
  { ok: true; doc: NotebookDocumentV2; migratedFromV1: boolean } | { ok: false; error: string };

/**
 * Validate raw text of a notebook file or cloud document before loading.
 *
 * Accepts v2 (`version: 2`) documents directly after schema validation, and
 * migrates v1 (`version: undefined | 1`) documents in memory via `migrateNotebookV1ToV2`.
 * Fails closed on invalid JSON, unsupported versions, missing cells/doc, or lossy migration.
 */
export function validateNotebookJson(
  raw: string,
  source: 'file' | 'cloud' = 'file',
  options?: { documentName?: string; fallbackTitle?: string; now?: string }
): NotebookValidationResult {
  const where = source === 'file' ? 'The notebook file' : 'The cloud notebook';

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error:
        source === 'file' ? 'The file is not valid JSON' : 'The cloud document is not valid JSON'
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: `${where} is not a valid notebook object` };
  }

  const record = parsed as Record<string, unknown>;
  const version = record.version;

  if (version === 2) {
    if (record.title !== undefined && typeof record.title !== 'string') {
      return { ok: false, error: `${where} has an invalid title` };
    }
    const docCheck = validateProseMirrorDoc(record.doc);
    if (!docCheck.ok) {
      return { ok: false, error: `${where} is corrupt: ${docCheck.error}` };
    }
    if (record.createdAt !== undefined && typeof record.createdAt !== 'string') {
      return { ok: false, error: `${where} has an invalid createdAt timestamp` };
    }
    if (record.updatedAt !== undefined && typeof record.updatedAt !== 'string') {
      return { ok: false, error: `${where} has an invalid updatedAt timestamp` };
    }

    const now = options?.now ?? new Date().toISOString();
    const docName =
      options?.documentName && options.documentName.trim().length > 0
        ? options.documentName
        : undefined;
    const recordTitle =
      typeof record.title === 'string' && record.title.trim().length > 0 ? record.title : undefined;
    const fallback =
      options?.fallbackTitle && options.fallbackTitle.trim().length > 0
        ? options.fallbackTitle
        : undefined;
    const title = docName ?? recordTitle ?? fallback ?? 'Untitled Notebook';
    const docContent =
      docCheck.doc.content.length > 0 ? docCheck.doc.content : createEmptyProseMirrorDoc().content;
    const cleanedDoc = stripDefaultNotebookAttrs({ type: 'doc', content: docContent });

    return {
      ok: true,
      migratedFromV1: false,
      doc: {
        version: 2,
        title,
        doc: cleanedDoc,
        createdAt:
          typeof record.createdAt === 'string' && record.createdAt ? record.createdAt : now,
        updatedAt: typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : now
      }
    };
  }

  if (version !== undefined && version !== 1) {
    return {
      ok: false,
      error: `${where} uses unsupported notebook version ${String(version)}`
    };
  }

  // Required, not defaulted: a damaged v1 file with no `cells` must fail closed.
  if (!Array.isArray(record.cells)) {
    return { ok: false, error: `${where} has no cell list` };
  }
  if (record.cells.some(c => typeof c !== 'object' || c === null || Array.isArray(c))) {
    return { ok: false, error: `${where} contains an invalid cell entry` };
  }

  const migrated = migrateNotebookV1ToV2(parsed as LegacyNotebookDocumentV1, options);
  if (!migrated.ok) {
    return { ok: false, error: `${where} could not be migrated: ${migrated.error}` };
  }

  return {
    ok: true,
    migratedFromV1: true,
    doc: migrated.doc
  };
}
