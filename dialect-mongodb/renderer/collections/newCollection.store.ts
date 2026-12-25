import { create } from 'zustand';

export interface NewCollectionRequest {
  readonly connectionId: string;
  readonly database: string;
  /** Opens the form for a view with this pipeline, in shell syntax. */
  readonly view?: { readonly source: string; readonly pipeline: string };
  /** Shows the new collection wherever collections are listed. */
  readonly onCreated: () => Promise<void>;
}

/** What the New Collection dialog is open for. A menu opens it, and menus render nothing themselves. */
export const useNewCollectionStore = create<{ request?: NewCollectionRequest }>(() => ({}));

export function openNewCollection(request: NewCollectionRequest): void {
  useNewCollectionStore.setState({ request });
}

export function closeNewCollection(): void {
  useNewCollectionStore.setState({ request: undefined });
}
