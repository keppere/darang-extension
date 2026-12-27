import { CompareDialog } from './CompareDialog';
import { FieldDialog } from './FieldDialog';
import { ReviewDialog } from './ReviewDialog';
import type { DocumentEditing } from './useDocumentEditing';

export function EditDialogs({ editing }: { readonly editing: DocumentEditing }) {
  const { dialog } = editing;
  if (!dialog) return null;
  switch (dialog.kind) {
    case 'editField':
    case 'renameField':
    case 'addField':
      return <FieldDialog editing={editing} dialog={dialog} />;
    case 'review':
      return <ReviewDialog editing={editing} />;
    case 'compare':
      return <CompareDialog editing={editing} id={dialog.id} />;
    default:
      return dialog satisfies never;
  }
}
