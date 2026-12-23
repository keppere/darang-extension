import { u as useDialogStore } from '../../chunks/dialog.store-DGLxmLPr.js';
import 'zustand';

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

export { hostDialogs };
