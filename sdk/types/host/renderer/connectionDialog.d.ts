import { c as SectionProps, D as DbDraft, S as SectionDef } from '../../chunks/types-BurBEWIN.js';
export { C as ConnectionKind, a as DialogContext, I as Identity, b as SectionErrors } from '../../chunks/types-BurBEWIN.js';
import * as React from 'react';
import { ReactNode, ComponentType } from 'react';
import { ParsedConnectionInfo } from '@host/shared/dialects/core';
import 'lucide-react';
import '@shared/types/connection.types';
import '@host/shared/kinds/core';
import '@shared/types/connectionTest.types';

declare function validPort(port: number | undefined): boolean;

/** A section's title, with its actions (Paste URI, Reload…) on the right. */
declare function SectionHeading({ title, actions }: {
    title: string;
    actions?: ReactNode;
}): React.JSX.Element;
declare function Note({ tone, children }: {
    tone?: 'info' | 'warning';
    children: ReactNode;
}): React.JSX.Element;
/** Side by side on a wide dialog; `flex` weights each child. */
declare function Row({ children }: {
    children: ReactNode;
}): React.JSX.Element;
declare function browseForFile(filters?: Array<{
    name: string;
    extensions: string[];
}>): Promise<string | null>;
/**
 * A field with a button beside it (Browse…, Continue, New host…). The
 * button lines up with the field's box, whatever its label's height; the hint
 * or error goes under the row, so it never pushes the field out of line.
 * Pass the field without its own hint/error.
 */
declare function FieldWithButton({ field, button, hint, error }: {
    field: ReactNode;
    button: ReactNode;
    hint?: string;
    error?: string;
}): React.JSX.Element;
/** A path field with a Browse… button. */
declare function FileField({ label, value, onChange, placeholder, hint, error, filters }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    hint?: string;
    error?: string;
    filters?: Array<{
        name: string;
        extensions: string[];
    }>;
}): React.JSX.Element;
/** A number field whose empty state means "not set" (`undefined`), not 0. */
declare function OptionalNumberInput({ label, value, onChange, placeholder, hint, error, min }: {
    label: string;
    value: number | undefined;
    onChange: (value: number | undefined) => void;
    placeholder?: string;
    hint?: string;
    error?: string;
    min?: number;
}): React.JSX.Element;

type Props = SectionProps<DbDraft>;
/** Overrides for the User, Password, and "Ask every time" fields in `NetworkConnectionSection`. */
interface CredentialFields {
    userPlaceholder?: string;
    userHint?: string;
    passwordLabel?: string;
    passwordHint?: string;
    askPasswordLabel?: string;
    askPasswordHint?: string;
}
/** What a dialect adds to the shared network sections (a server with its own sign-in methods). Every member optional. */
interface NetworkSectionExtras {
    /** Drawn after Host and Port: the dialect's sign-in method and its fields. */
    AuthFields?: ComponentType<SectionProps<DbDraft>>;
    /** The User / Password / "Ask every time" fields' labels, placeholders, and hints for this draft. */
    credentials?: (draft: DbDraft) => CredentialFields;
    /** A Host value may carry more than the host (`host\instance`): returns the patch to apply on blur. */
    hostPatch?: (host: string, draft: DbDraft) => Partial<DbDraft>;
    /** Extra fields of the Security section, drawn after the TLS control. */
    SecurityFields?: ComponentType<SectionProps<DbDraft>>;
    /** Extra timeout field drawn beside Connect timeout in the Advanced section. */
    TimeoutField?: ComponentType<SectionProps<DbDraft>>;
    /** Extra fields of the Advanced section. */
    AdvancedFields?: ComponentType<SectionProps<DbDraft>>;
}
declare function DatabasesSection(props: Props): React.JSX.Element;
declare const databasesSummary: (draft: DbDraft) => string;

declare function parseConnectionString(val: string): ParsedConnectionInfo | null;

type DbSection = SectionDef<DbDraft>;
/** Builds the five shared network database sections with optional dialect-specific field extensions. */
declare function createNetworkSections(extras: NetworkSectionExtras): readonly DbSection[];
/** The form of a database reached over the network: host and login, TLS, an optional tunnel, databases and timeouts. */
declare const NETWORK_DATABASE_SECTIONS: readonly DbSection[];

export { DatabasesSection, DbDraft, FieldWithButton, FileField, NETWORK_DATABASE_SECTIONS, Note, OptionalNumberInput, Row, SectionHeading, SectionProps, browseForFile, createNetworkSections, databasesSummary, parseConnectionString, validPort };
export type { CredentialFields, NetworkSectionExtras };
