import { u as useDialogStore } from '../../chunks/dialog.store-DGLxmLPr.js';
import 'zustand';

/**
 * A confirmation the user has to type the object's name into.
 *
 * Reserved for operations that destroy data irrecoverably. An ordinary
 * `dialog.confirm` is one click, which is the right weight for something a
 * rebuild can undo (dropping a view, a trigger, an index) but far too light for
 * something that takes rows with it — the click lands in the same place as the
 * "Drop" menu item that opened it, so a mis-aimed double-click confirms it.
 *
 * Typing the name forces the user to read which object they are about to lose,
 * which is the actual failure mode: dropping the right kind of thing with the
 * wrong name selected.
 *
 * @returns true when the typed name matched and the caller should proceed.
 */
declare function confirmByName(options: {
    /** Dialog title, e.g. "Drop Table". */
    title: string;
    /** The name the user has to reproduce, e.g. "orders". */
    name: string;
    /**
     * Fully-qualified label for the message, e.g. "shop.orders". Defaults to
     * `name` — pass it when the qualified form makes the target clearer than the
     * bare name the user types.
     */
    qualifiedName?: string;
    /** What is being dropped, lowercase, e.g. "table". Used in both messages. */
    kind: string;
    /** Extra sentence about consequences, appended before the prompt instruction. */
    consequence?: string;
}): Promise<boolean>;

type DialogStore = ReturnType<typeof useDialogStore.getState>;
/**
 * The host's dialogs as one object (`hostDialogs.confirm({...})`), with the dialog store's whole contract: a typed-name prompt's
 * validator, a dangerous confirm, a choice from a list.
 */
declare const hostDialogs: {
    confirm: (options: Parameters<DialogStore["confirm"]>[0]) => Promise<boolean>;
    alert: (options: Parameters<DialogStore["alert"]>[0]) => Promise<void>;
    prompt: (options: Parameters<DialogStore["prompt"]>[0]) => Promise<string | null>;
    select: (options: Parameters<DialogStore["select"]>[0]) => Promise<string | null>;
};

export { confirmByName, hostDialogs };
