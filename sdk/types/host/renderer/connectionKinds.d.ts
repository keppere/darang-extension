import { ReactNode } from 'react';
import { A as AnyKind } from '../../chunks/types-BurBEWIN.js';
import { Identity } from './connectionDialog.js';
import 'lucide-react';
import '@shared/types/connection.types';
import '@host/shared/kinds/core';
import '@shared/types/connectionTest.types';

type FieldType = 'string' | 'number' | 'boolean' | 'enum' | 'strings';
type DraftFieldSpec = Record<string, FieldType | readonly string[]>;

/**
 * The light half of a connection kind an extension adds (a remote host): its name, icon and what a paste is. With
 * `ConnectionKindDef`, part of the kind's `KindRendererPack` (`./kindPacks`).
 */
interface ConnectionKindInput {
    /** Its short name: Home's type tab, the navigator's root. */
    label: string;
    /** Its icon at `px`: the type tab, the navigator's root and rows. */
    icon: (px: number) => ReactNode;
    /** What the picker's paste box makes of `text`, when it is this kind's (a command line, a URI). */
    detect: (text: string) => DetectedOfKind | undefined;
    /**
     * What the paste box offers it as: its label (e.g. "command") and an example. Left out, the kind still
     * recognises a paste but the box does not advertise it.
     */
    pasteHint?: {
        label: string;
        example: string;
    };
    /**
     * The draft fields the assistant may pre-fill (`open_form`). Plain ones only: never a credential, key, token or
     * connection string (`sanitizeDraft` strips secret-looking names anyway).
     */
    aiDraftFields: DraftFieldSpec;
}
/** A paste the kind recognised: the fields it fills, and the picker's hint ("Remote host me@box"). */
interface DetectedOfKind {
    draft: object;
    description: string;
}
/** A saved item of the kind, ready to edit. */
interface SavedOfKind {
    draft: unknown;
    identity: Identity;
}
/** A card on the type picker that is not a kind of its own ("Import" hosts from a config file). */
interface PickerExtra {
    id: string;
    icon: (size: number) => ReactNode;
    label: string;
    blurb: string;
    /** Runs once the dialog has closed. */
    run: () => void;
}
/** The kind in the connection dialog. */
interface ConnectionKindDef<K extends string = string> {
    /** Listed after the database kinds. */
    kind: AnyKind & {
        id: K;
    };
    /** The saved item with this id, when it is one of this kind's. */
    loadSaved: (id: string) => SavedOfKind | undefined;
    /** More cards in the kind's family on the picker. */
    pickerExtras?: readonly PickerExtra[];
}

export type { ConnectionKindDef, ConnectionKindInput, DetectedOfKind, PickerExtra, SavedOfKind };
