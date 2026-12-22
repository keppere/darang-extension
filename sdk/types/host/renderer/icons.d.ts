import * as React from 'react';
import React__default, { CSSProperties, ReactNode } from 'react';
import { DocumentKind } from '@shared/types/document.types';

interface IconProps {
    className?: string;
    width?: string | number;
    height?: string | number;
    open?: boolean;
    style?: React__default.CSSProperties;
}
/** A remote host or terminal. Tinted like the terminal tabs and the sidebar's host section. */
declare const TerminalIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** A remote host's files (SFTP). */
declare const SftpIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** A remote host's resource monitor. */
declare const MonitorIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const QueryIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare function DocumentKindIcon({ kind, className, width, height }: {
    kind: DocumentKind;
    className?: string;
    width?: string | number;
    height?: string | number;
}): React__default.JSX.Element;
declare const FolderIcon: ({ className, width, height, open, style }: IconProps) => React__default.JSX.Element;
declare const DatabaseIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const SchemaIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const TableIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Eye icon — clearly represents a database view */
declare const ViewIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Camera — a materialized view is a snapshot of a query's result */
declare const MaterializedViewIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Workflow — a stored procedure runs a multi-step, transaction-controlling routine via CALL */
declare const ProcedureIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Tags — an enum type is a fixed, ordered set of labeled values */
declare const EnumTypeIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Braces — a composite type is a record of named fields */
declare const CompositeTypeIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Fence — a domain is a base type fenced in by its constraints */
declare const DomainIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Lightning bolt — represents a trigger */
declare const TriggerIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Calendar with a clock — represents a scheduled event (the plain clock is the query history) */
declare const EventIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Clock with a rewind arrow — represents the queries already run */
declare const HistoryIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const CloseIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ExplorerIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const HomeIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const CloudDocsIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const InsightsIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const LogsQueriesIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ErdIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const FileIcon: ({ type, className, width, height }: {
    type: string;
    className?: string;
    width?: string | number;
    height?: string | number;
}) => React__default.JSX.Element;
/**
 * A database dialect's logo. Anything else (a remote host, a cluster, a dialect that is not installed) gets
 * the generic database glyph.
 */
declare const DialectIcon: ({ dialect, className, width, height }: {
    dialect: string;
    className?: string;
    width?: string | number;
    height?: string | number;
}) => React__default.JSX.Element;
declare const ChevronDownIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ChevronUpIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const SearchChevronDownIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ChevronRightIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const SearchCloseIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const GitHubIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const LeftSidebarIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/**
 * The assistant: a rounded robot head with an antenna and two eyes. It draws with `currentColor`
 * (the head is an outline, the eyes are filled), so it takes the button's text colour like the
 * other title-bar icons do.
 */
declare const ChatBotIcon: ({ className, width, height, style, working }: IconProps & {
    /** A chat is working: the eyes look from side to side, as if searching (`components.css`). */
    working?: boolean;
}) => React__default.JSX.Element;
declare const RefreshIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const CollapseAllIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const RotateCwIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const SigmaIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const FormatIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const PlusIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const EditIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** "Open" — connect and jump straight into the last used database. */
declare const OpenIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** "Test Connection" — dial the server without opening a workspace. */
declare const TestConnectionIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Manage Roles & Grants — context-menu entry and its tab. */
declare const RolesIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Manage Extensions — context-menu entry and its tab. */
declare const ExtensionsIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const TrashIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const CheckIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const CopyIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const SearchIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ZapIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const TypeIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const CalendarIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ToggleLeftIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const BinaryIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const HamburgerMenuIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const DisconnectIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const WholeWordIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ExportIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const BackupIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const FileTextIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ClipboardIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** ƒ in a square — a function returns a value (a procedure, the workflow icon, runs steps) */
declare const FunctionIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const SetReturningFunctionIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Numbered list — a sequence is a counter that hands out the next number */
declare const SequenceIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Per-column settings (collation, generated expression, SRID) in the table editor. */
declare const ColumnSettingsIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Drag handle for reordering table-editor columns. */
declare const GripIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Restore something staged for removal — mirrors the results grid's undelete affordance. */
declare const UndoIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Inline validation warning on a form field. */
declare const WarningIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ColumnsIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Indexed lookup — the Indexes tab, and the marker for an indexed column */
declare const IndexIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Link — the Foreign keys tab, and the marker for a foreign-key column */
declare const ForeignKeyIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const CheckConstraintIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const ExclusionIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const PartitionIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Padlock — row-level security, and the badge for a read-only object */
declare const LockIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const SqlCodeIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const PrimaryKeyIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const UniqueIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const IdentityIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
declare const NotNullIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;
/** Pencil — the glyph on an object icon that is open for editing */
declare const EditBadgeIcon: ({ className, width, height, style }: IconProps) => React__default.JSX.Element;

interface StrokeIconProps {
    className?: string;
    width?: string | number;
    height?: string | number;
    strokeWidth?: number;
    style?: CSSProperties;
}
/**
 * The 24×24 frame of the app's own line icons, drawn like lucide's (2 px round strokes in `currentColor`) so they sit
 * beside them. Each document kind draws its icon inside it.
 */
declare function StrokeIcon({ className, width, height, strokeWidth, style, children }: StrokeIconProps & {
    children: ReactNode;
}): React.JSX.Element;

export { BackupIcon, BinaryIcon, CalendarIcon, ChatBotIcon, CheckConstraintIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, ClipboardIcon, CloseIcon, CloudDocsIcon, CollapseAllIcon, ColumnSettingsIcon, ColumnsIcon, CompositeTypeIcon, CopyIcon, DatabaseIcon, DialectIcon, DisconnectIcon, DocumentKindIcon, DomainIcon, EditBadgeIcon, EditIcon, EnumTypeIcon, ErdIcon, EventIcon, ExclusionIcon, ExplorerIcon, ExportIcon, ExtensionsIcon, FileIcon, FileTextIcon, FolderIcon, ForeignKeyIcon, FormatIcon, FunctionIcon, GitHubIcon, GripIcon, HamburgerMenuIcon, HistoryIcon, HomeIcon, IdentityIcon, IndexIcon, InsightsIcon, LeftSidebarIcon, LockIcon, LogsQueriesIcon, MaterializedViewIcon, MonitorIcon, NotNullIcon, OpenIcon, PartitionIcon, PlusIcon, PrimaryKeyIcon, ProcedureIcon, QueryIcon, RefreshIcon, RolesIcon, RotateCwIcon, SchemaIcon, SearchChevronDownIcon, SearchCloseIcon, SearchIcon, SequenceIcon, SetReturningFunctionIcon, SftpIcon, SigmaIcon, SqlCodeIcon, StrokeIcon, TableIcon, TerminalIcon, TestConnectionIcon, ToggleLeftIcon, TrashIcon, TriggerIcon, TypeIcon, UndoIcon, UniqueIcon, ViewIcon, WarningIcon, WholeWordIcon, ZapIcon };
export type { StrokeIconProps };
