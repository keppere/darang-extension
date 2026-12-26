import { ReactNode, ComponentType } from 'react';
import { LucideIcon } from 'lucide-react';
import { DialectId, DbEnvironment, ConnectionConfig } from '@shared/types/connection.types';
import { RemoteKindId } from '@host/shared/kinds/core';
import { ConnectionTestResult } from '@shared/types/connectionTest.types';

/**
 * The kinds of thing the connection dialog can create. A database kind's id is
 * its `DialectId`; an extension's kind (a remote host) is stored apart from
 * database connections, so it is a kind here but never a dialect.
 */
type DbKindId = DialectId;
type KindId = DbKindId | RemoteKindId;
type KindFamily = 'database' | 'remote';
/** What every kind shares: the header of the dialog. */
interface Identity {
    name: string;
    environment: DbEnvironment;
    /** Accent preset id, or '' for none. */
    color: string;
}
/**
 * A database connection being edited: the saved config minus the identity
 * fields the header owns. Every database kind shares this one shape; the
 * kind's `save` keeps only the fields its connection shape uses.
 */
type DbDraft = Omit<ConnectionConfig, 'id' | 'name' | 'environment' | 'color' | 'projects' | 'includeInDefault'>;
/** Field errors, grouped by the section that owns the field. */
type SectionErrors = Record<string, Record<string, string>>;
/** What the shell hands every section, beyond the draft itself. */
interface DialogContext {
    /** The saved id while editing, absent while creating. */
    configId?: string;
    isNew: boolean;
    /** Opens a new item's form (a host the tunnel needs) on top of this dialog; resolves to the saved item's id. */
    createItem: (kind: RemoteKindId) => Promise<string | null>;
    /** Asks the user for this connection's password (for "ask every time"). */
    askPassword: (name: string) => Promise<string | null>;
    /** Shows a kind's own prompt on top of this dialog (a test's host-key question) until it is answered. */
    askInDialog: <A>(prompt: (answer: (value: A) => void) => ReactNode) => Promise<A>;
    /** The saved connection being edited, for fields the form carries over. */
    existing?: ConnectionConfig;
    /** Projects/workspace to associate with this connection when creating. */
    initialProjects?: Array<{
        id: string;
        name: string;
    }>;
    /**
     * State that outlives a section being switched away from (a database list
     * loaded from the server). Setting a value re-renders the dialog.
     */
    cache: {
        get: <T>(key: string) => T | undefined;
        set: (key: string, value: unknown) => void;
    };
}
interface SectionProps<D> {
    draft: D;
    patch: (patch: Partial<D>) => void;
    /** This section's field errors, keyed by field. */
    errors: Record<string, string>;
    identity: Identity;
    ctx: DialogContext;
}
interface SectionDef<D> {
    id: string;
    label: string;
    icon: LucideIcon;
    Component: ComponentType<SectionProps<D>>;
    /** A few words for the rail: `verify-full`, `bastion`, `2 shown`. */
    summary?: (draft: D, ctx: DialogContext, identity: Identity) => string | undefined;
    /**
     * Something risky but allowed (weak TLS on production): shown as an amber
     * dot on the rail, with this text as its tooltip. Never blocks saving.
     */
    attention?: (draft: D, identity: Identity) => string | undefined;
}
interface ConnectionKind<D> {
    id: KindId;
    family: KindFamily;
    label: string;
    /** What the user calls one, where the dialog would say "connection". */
    noun?: string;
    /** Under the label on the picker card. */
    blurb: string;
    icon: (size: number) => ReactNode;
    /** The primary footer button. */
    primaryLabel: string;
    /** What tagging this kind Production changes, shown under the header when it is. */
    productionHint: string;
    empty: () => D;
    /** The identity header a new connection of this kind starts with. */
    emptyIdentity: () => Identity;
    sections: SectionDef<D>[];
    /** Field errors that block saving, by section. Empty when valid. */
    validate: (draft: D, identity: Identity) => SectionErrors;
    /** Which section a failed test step belongs to, for the rail's dot. */
    sectionForStep: (stepId: string) => string | undefined;
    test: (draft: D, identity: Identity, ctx: DialogContext) => Promise<ConnectionTestResult>;
    /** Saves and resolves to the saved id. */
    save: (draft: D, identity: Identity, ctx: DialogContext) => Promise<string>;
    /** What a blank name falls back to (and the field's placeholder). Without it, a generic one. */
    suggestName?: (draft: D) => string | undefined;
    /**
     * What the primary button does after saving; `draft` is what was saved. Without it there is nothing to open, and the
     * dialog has one Save button.
     */
    afterSave?: (id: string, draft: D) => void;
}
type AnyKind = ConnectionKind<any>;

export type { AnyKind as A, ConnectionKind as C, DbDraft as D, Identity as I, KindId as K, SectionDef as S, DialogContext as a, SectionErrors as b, SectionProps as c };
