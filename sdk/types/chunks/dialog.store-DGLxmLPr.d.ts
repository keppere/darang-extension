import * as zustand from 'zustand';

interface DialogChoiceButton<T = string> {
    label: string;
    value: T;
    variant?: 'primary' | 'danger' | 'secondary';
    isDefault?: boolean;
}
interface ChoiceDialogOptions<T = string> {
    title: string;
    message: string;
    buttons: DialogChoiceButton<T>[];
    cancelValue?: T;
    isDangerous?: boolean;
}
interface SelectDialogOption {
    value: string;
    label: string;
}
interface SelectDialogOptions {
    title: string;
    message: string;
    options: SelectDialogOption[];
    /** Pre-selected value. The first option when omitted. */
    defaultValue?: string;
    confirmText?: string;
    cancelText?: string;
}
interface DialogOptions {
    id: string;
    title: string;
    message: string;
    type: 'info' | 'confirm' | 'prompt' | 'choice' | 'select';
    inputType?: string;
    confirmText?: string;
    cancelText?: string;
    /** Greyed hint text. Purely a hint — it is never submitted. */
    promptPlaceholder?: string;
    /**
     * Pre-fills the input with a suggested value, selected so typing replaces it.
     *
     * Distinct from promptPlaceholder on purpose: a placeholder that reads
     * `Type "users" to confirm` must never be prefilled, or the confirmation it
     * guards becomes a single click.
     */
    promptDefaultValue?: string;
    isDangerous?: boolean;
    showStrength?: boolean;
    validator?: (value: string) => {
        isValid: boolean;
        message?: string;
    };
    /**
     * A "Don't ask again" style checkbox on a confirm. `onConfirm` receives its
     * state only when the user confirms — cancelling never changes a setting.
     */
    checkbox?: {
        label: string;
        onConfirm: (checked: boolean) => void;
    };
    buttons?: DialogChoiceButton<unknown>[];
    cancelValue?: unknown;
    /** The options of a `select` dialog. */
    selectOptions?: SelectDialogOption[];
    selectDefaultValue?: string;
    /** What it takes depends on `type` (void, boolean, string, null or a choice's value); a method so each
     *  dialog's own promise resolver is accepted. */
    resolve(value: unknown): void;
}
interface DialogStore {
    dialogs: DialogOptions[];
    alert: (options: Omit<DialogOptions, 'type' | 'id' | 'resolve'> | string) => Promise<void>;
    confirm: (options: Omit<DialogOptions, 'type' | 'id' | 'resolve'> | string) => Promise<boolean>;
    prompt: (options: Omit<DialogOptions, 'type' | 'id' | 'resolve'> & {
        inputType?: string;
    }) => Promise<string | null>;
    choice: <T = string>(options: ChoiceDialogOptions<T>) => Promise<T>;
    /**
     * Pick one value from a list. Resolves with the chosen option's `value`, or
     * `null` when cancelled or dismissed. Unlike `choice`, whose answers are
     * buttons, this is for lists of any length — folders to move into, say.
     */
    select: (options: SelectDialogOptions) => Promise<string | null>;
    closeDialog: (id: string, result: unknown) => void;
}
declare const useDialogStore: zustand.UseBoundStore<zustand.StoreApi<DialogStore>>;

export { useDialogStore as u };
