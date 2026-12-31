import * as React from 'react';
import React__default, { ReactNode } from 'react';
import { SwitchRootProps } from '@base-ui/react/switch';
import { AIUiTargetId } from '@shared/types/ai.types';
export { C as ContextMenu, M as MenuItem } from '../../chunks/ContextMenu-DW4G4bQB.js';

interface ButtonProps extends React__default.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'warning' | 'success' | 'icon';
    size?: 'sm' | 'md' | 'lg';
    icon?: React__default.ReactNode;
    iconRight?: React__default.ReactNode;
    loading?: boolean;
}
declare const Button: React__default.ForwardRefExoticComponent<ButtonProps & React__default.RefAttributes<HTMLButtonElement>>;

interface InputProps extends Omit<React__default.InputHTMLAttributes<HTMLInputElement | HTMLTextAreaElement>, 'size'> {
    label?: string;
    hint?: string;
    error?: string;
    size?: 'sm' | 'md' | 'lg';
    multiline?: boolean;
    rows?: number;
    leftIcon?: React__default.ReactNode;
    rightIcon?: React__default.ReactNode;
    /**
     * Dense, borderless variant for a cell inside a data grid (the table editor's column,
     * index and constraint grids).
     *
     * A grid of these has to read as a table, not as a stack of form fields: the border and
     * background only appear on focus, the type is monospace so values line up, and there is
     * no fixed height. Mirrors `Toggle`'s `bare` prop, which exists in those same grids for
     * the same reason.
     */
    bare?: boolean;
}
declare const Input: React__default.ForwardRefExoticComponent<InputProps & React__default.RefAttributes<HTMLInputElement | HTMLTextAreaElement>>;

/** Something else that can be done with an option, by a button at the end of its row or F2. It closes the list and chooses nothing. */
interface SelectOptionAction {
    label: string;
    icon: React__default.ReactNode;
    onClick: () => void;
}
interface SelectOption {
    value: string | number;
    label: string;
    disabled?: boolean;
    action?: SelectOptionAction;
    /** Has a line above it. */
    isSetApart?: boolean;
    /** Of the label, in the list and in the closed select. */
    labelClassName?: string;
    /** Shown before the label, in the list and in the closed select. Decorative: the label is the name. */
    icon?: React__default.ReactNode;
}
interface SelectProps extends Omit<React__default.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'value' | 'defaultValue'> {
    label?: string;
    hint?: string;
    error?: string;
    options?: SelectOption[];
    size?: 'sm' | 'md' | 'lg';
    value?: string | number;
    defaultValue?: string | number;
    onChange?: (event: React__default.ChangeEvent<HTMLSelectElement>) => void;
    placeholder?: string;
}
declare const Select: React__default.ForwardRefExoticComponent<SelectProps & React__default.RefAttributes<HTMLButtonElement>>;

interface ComboboxOption {
    value: string;
    label: string;
    icon?: React__default.ReactNode;
}
interface ComboboxProps {
    label?: string;
    hint?: string;
    error?: string;
    options: ComboboxOption[];
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    disabled?: boolean;
    clearable?: boolean;
    size?: 'sm' | 'md' | 'lg';
    /** Minimum dropdown menu width in px — lets the menu be wider than a narrow trigger (e.g. a grid cell) so long option labels stay readable. */
    minDropdownWidth?: number;
}
declare function Combobox({ label, hint, error, options, value, onChange, placeholder, disabled, clearable, size, minDropdownWidth }: ComboboxProps): React__default.JSX.Element;

interface ColorSwatch {
    /** Emitted value: a concrete color string (e.g. '#57ab5a'). */
    value: string;
    /** Human label shown in the tooltip. */
    label: string;
}
interface ColorPickerProps {
    /** Current value: a hex string, 'transparent', or the `noneValue` sentinel. */
    value?: string;
    onChange: (value: string) => void;
    /** Show a "None" (no fill) choice at the top. */
    allowNone?: boolean;
    /** The value emitted when "None" is chosen. Default 'none'. */
    noneValue?: string;
    /** Optional named theme swatches rendered in their own row (e.g. brand tokens). */
    themeSwatches?: ColorSwatch[];
    /** Label for the theme swatch group. Default 'THEME'. */
    themeLabel?: string;
    disabled?: boolean;
    /** Trigger sizing. */
    size?: 'sm' | 'md';
}
declare function ColorPicker({ value, onChange, allowNone, noneValue, themeSwatches, themeLabel, disabled, size }: ColorPickerProps): React__default.JSX.Element;

interface MultiSelectOption {
    value: string;
    label: string;
}
interface MultiSelectComboboxProps {
    label?: string;
    hint?: string;
    error?: string;
    options: MultiSelectOption[];
    selectedValues: string[];
    onChange: (values: string[]) => void;
    placeholder?: string;
    disabled?: boolean;
    isLoading?: boolean;
    onOpen?: () => void;
    /** What the options are, in the singular: used in the count and the loading text. */
    itemNoun?: string;
    /** The option that clears the selection ("None" by default). */
    allLabel?: string;
    /** The list has no option that clears the selection. The last one can still be unticked, so the form checks it. */
    isRequired?: boolean;
}
declare function MultiSelectCombobox({ label, hint, error, options, selectedValues, onChange, placeholder, disabled, isLoading, onOpen, itemNoun, allLabel, isRequired }: MultiSelectComboboxProps): React__default.JSX.Element;

interface CheckboxProps {
    label?: string;
    checked?: boolean;
    indeterminate?: boolean;
    error?: string;
    disabled?: boolean;
    id?: string;
    name?: string;
    className?: string;
    style?: React__default.CSSProperties;
    'aria-label'?: string;
    'aria-labelledby'?: string;
    'aria-describedby'?: string;
    onChange?: (event: React__default.ChangeEvent<HTMLInputElement>) => void;
}
declare const Checkbox: React__default.ForwardRefExoticComponent<CheckboxProps & React__default.RefAttributes<HTMLElement>>;

interface ToggleProps extends Omit<SwitchRootProps, 'onChange' | 'checked'> {
    label?: string;
    error?: string;
    checked?: boolean;
    onChange?: (event: React__default.ChangeEvent<HTMLInputElement>) => void;
    /** Render just the switch, without the label/error layout wrappers — for dense inline rows. */
    bare?: boolean;
}
declare const Toggle: React__default.ForwardRefExoticComponent<Omit<ToggleProps, "ref"> & React__default.RefAttributes<HTMLElement>>;

interface BadgeProps extends React__default.HTMLAttributes<HTMLSpanElement> {
    variant?: 'success' | 'warning' | 'error' | 'info' | 'ai';
}
declare const Badge: React__default.FC<BadgeProps>;

interface LabelProps extends React__default.HTMLAttributes<HTMLSpanElement> {
    variant?: 'primary' | 'secondary' | 'success' | 'warning' | 'danger' | 'info' | 'ai';
    size?: 'sm' | 'md' | 'lg';
}
declare const Label: React__default.FC<LabelProps>;

interface TooltipProps {
    content: React__default.ReactNode;
    children: React__default.ReactElement;
    delay?: number;
    side?: 'top' | 'bottom' | 'left' | 'right';
}
declare function Tooltip({ content, children, delay, side }: TooltipProps): React__default.JSX.Element;

interface TabsProps {
    value: string;
    onChange: (value: string) => void;
    children: React__default.ReactNode;
    className?: string;
    style?: React__default.CSSProperties;
}
declare function Tabs({ value, onChange, children, className, style }: TabsProps): React__default.JSX.Element;
interface TabProps {
    value: string;
    children: React__default.ReactNode;
    className?: string;
    style?: React__default.CSSProperties;
    disabled?: boolean;
}
declare function Tab({ children, value, className, style, disabled }: TabProps): React__default.JSX.Element;

interface ToolbarProps {
    children: React__default.ReactNode;
    className?: string;
    style?: React__default.CSSProperties;
}
declare function Toolbar({ children, className, style }: ToolbarProps): React__default.JSX.Element;
declare namespace Toolbar {
    var Separator: typeof ToolbarSeparator;
}
declare function ToolbarSeparator(): React__default.JSX.Element;

interface DialogProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    children: React__default.ReactNode;
    size?: 'sm' | 'md' | 'lg' | 'xl';
    style?: React__default.CSSProperties;
    className?: string;
    resizable?: boolean;
    closeOnOverlayClick?: boolean;
    headerRight?: React__default.ReactNode;
    /**
     * Adds a maximize/restore toggle to the header (before Close) instead of a
     * native drag-resize handle. The popup keeps a fixed, explicit height in
     * both states — set `height`/`width` via `style` for the non-maximized
     * size — so content that needs to fill the dialog (e.g. a full-size Monaco
     * editor) can safely use `flex: 1; min-height: 0`.
     */
    maximizable?: boolean;
    /** Makes the dialog a place the assistant can point at (`highlight_element`, tours) while it is open. */
    aiTarget?: AIUiTargetId;
}
declare function Dialog({ isOpen, onClose, title, children, size, style, className, resizable, closeOnOverlayClick, headerRight, maximizable, aiTarget }: DialogProps): React__default.JSX.Element;
declare namespace Dialog {
    var Body: typeof DialogBody;
    var Footer: typeof DialogFooter;
}
interface DialogBodyProps {
    children: React__default.ReactNode;
    style?: React__default.CSSProperties;
    className?: string;
}
declare function DialogBody({ children, style, className }: DialogBodyProps): React__default.JSX.Element;
interface DialogFooterProps {
    children: React__default.ReactNode;
    style?: React__default.CSSProperties;
    className?: string;
}
declare function DialogFooter({ children, style, className }: DialogFooterProps): React__default.JSX.Element;

declare function DevPlayground(): React.JSX.Element;

type LogoLoaderVariant = 'pulse' | 'chase' | 'bounce' | 'shimmer' | 'shift' | 'expand' | 'resize';
type LogoLoaderSize = 'sm' | 'md' | 'lg' | 'xl';
type LogoLoaderSpeed = 'slow' | 'normal' | 'fast';
type LogoLoaderColorMode = 'brand' | 'monochrome' | 'glow';
interface LogoLoaderProps {
    variant?: LogoLoaderVariant;
    size?: LogoLoaderSize | number;
    speed?: LogoLoaderSpeed;
    colorMode?: LogoLoaderColorMode;
    className?: string;
    style?: React__default.CSSProperties;
}
declare const LogoLoader: React__default.FC<LogoLoaderProps>;

interface SearchBoxProps {
    placeholder?: string;
    value: string;
    onChange: (value: string) => void;
    className?: string;
    showClearButton?: boolean;
    matchWholeWord?: boolean;
    onMatchWholeWordChange?: (match: boolean) => void;
}
declare function SearchBox({ placeholder, value, onChange, className, showClearButton, matchWholeWord, onMatchWholeWordChange }: SearchBoxProps): React__default.JSX.Element;

interface RunButtonOption {
    id?: string;
    label: string;
    icon?: React__default.ReactNode;
    shortcut?: string;
    onClick: () => void;
    title?: string;
}
interface RunButtonProps {
    id?: string;
    label?: string;
    connectionId?: string;
    onClick: (e: React__default.MouseEvent<HTMLButtonElement>) => void;
    options?: RunButtonOption[];
    disabled?: boolean;
    loading?: boolean;
    size?: 'sm' | 'md' | 'lg';
    title?: string;
    className?: string;
    style?: React__default.CSSProperties;
    /**
     * Turns the button into a Stop control instead of showing a dead spinner.
     * The run affordance is the natural place to cancel from — it's where the
     * user's attention already is, and where they just clicked.
     */
    onStop?: () => void;
    stopTitle?: string;
}
declare function RunButton({ id, label, connectionId, onClick, options, disabled, loading, size, title, className, style, onStop, stopTitle }: RunButtonProps): React__default.JSX.Element;

interface VirtualTreeProps<Row> {
    /** Flattened rows to render — already resolved from tree/expand state. */
    rows: Row[];
    /** Stable, unique id for a row (used as the virtualizer item key). */
    getRowId: (row: Row) => string;
    /** Renders a single row's content. */
    renderRow: (row: Row, index: number) => React__default.ReactNode;
    /**
     * Initial height estimate in px for a row, before it has been measured.
     * Actual rendered height (e.g. a wrapped label, a denser row) is measured
     * after paint and corrected automatically — this only affects the first frame.
     */
    estimateRowSize?: (row: Row, index: number) => number;
    /** Extra rows rendered outside the viewport on each side. */
    overscan?: number;
    /** Applied to the scrollable container — must set a bounded height and overflow-y. */
    className?: string;
    /** Rendered instead of the list when `rows` is empty. */
    emptyState?: React__default.ReactNode;
    /** Pins `rows[0]` to the top of the scroll viewport while the rest scrolls under it. */
    stickyFirstRow?: boolean;
    /** Class for the pinned row's wrapper — set an opaque background here so the rows
     *  scrolling underneath it don't show through (the row content itself is usually
     *  transparent for hover states). */
    stickyFirstRowClassName?: string;
    /** Whether the list is currently on-screen. While it's hidden with `display:none`
     *  the ResizeObserver reports every row as 0px and poisons the size cache; pass this
     *  so the virtualizer re-measures from scratch when it becomes visible again. */
    isVisible?: boolean;
    /**
     * Keep this row in view. For a list driven by the arrow keys: the selected
     * row can be scrolled far outside the rendered window, and a virtualized list
     * cannot be scrolled to by looking the element up in the DOM, because it is
     * not in it.
     */
    scrollToIndex?: number;
    /**
     * Pinned above the rows, inside the scroll container.
     *
     * Inside rather than above it on purpose: a column header rendered outside
     * spans the container's full width while the rows below it lose the
     * scrollbar's width, and percentage columns then no longer line up.
     */
    header?: React__default.ReactNode;
    /** Landmark role for the scroll container, e.g. `listbox`. */
    role?: string;
    /** DOM id for the scroll container — what an `aria-controls` points at. */
    id?: string;
    /** Accessible name that goes with `role`. */
    ariaLabel?: string;
}
/**
 * Generic virtualized list for flat, tree-shaped row data (database explorer,
 * file explorer, etc). Renders a single shared scroll container with one
 * scroll listener and dynamically measures each row's real height, so rows
 * of varying height (wrapped text, denser content) don't break the
 * scrollbar/position math the way a fixed-row-height assumption would.
 *
 * Callers are responsible for flattening their tree + expand state into
 * `rows` — this component only virtualizes the resulting flat list.
 */
declare function VirtualTree<Row>({ rows, getRowId, renderRow, estimateRowSize, overscan, className, emptyState, stickyFirstRow, stickyFirstRowClassName, isVisible, scrollToIndex, header, role, id, ariaLabel }: VirtualTreeProps<Row>): React__default.JSX.Element;

interface SegmentOption<T extends string> {
    value: T;
    label: React__default.ReactNode;
    /** Tooltip, and the accessible name when `label` isn't plain text. */
    title?: string;
    disabled?: boolean;
    /** Inline colours for the selected state (the environment picker's badge preview). */
    selectedStyle?: React__default.CSSProperties;
}
interface SegmentedControlProps<T extends string> {
    value: T;
    onChange: (value: T) => void;
    options: SegmentOption<T>[];
    label?: string;
    /** The group's name for assistive tech when no visible `label` is shown. */
    ariaLabel?: string;
    hint?: string;
    size?: 'sm' | 'md';
    disabled?: boolean;
    className?: string;
}
/**
 * One choice from a few, all visible at once: a radio group drawn as joined
 * buttons. Arrow keys move and select, and the group is one tab stop, as the
 * radio-group role promises a screen reader.
 */
declare function SegmentedControl<T extends string>({ value, onChange, options, label, ariaLabel, hint, size, disabled, className }: SegmentedControlProps<T>): React__default.JSX.Element;

interface SuggestInputProps extends Omit<React__default.ComponentProps<typeof Input>, 'value' | 'onChange' | 'multiline' | 'rows'> {
    value: string;
    /** Takes what is typed and what is chosen. */
    onValueChange: (value: string) => void;
    /** Offered beneath the box, and nothing more: any other text can be typed. */
    suggestions: readonly string[];
}
/** All of them before anything is typed, then those that hold the text: the ones that begin with it first. */
declare function suggestionsFor(suggestions: readonly string[], text: string, isTyped: boolean): readonly string[];
/**
 * A text box with a list of usual texts, which opens with the focus. Enter and Tab take the row the arrows highlighted, never one the
 * pointer crossed: the user may be typing something else. A caller whose
 * `onFocus` prevents the default gives the box the focus without the list.
 */
declare function SuggestInput({ value, onValueChange, suggestions, ref, onFocus, onBlur, onClick, onKeyDown, ...props }: SuggestInputProps): React__default.JSX.Element;

/** One row of a list that `SuggestInput` or `PickButton` opens. */
interface ListOption {
    value: string;
    label: string;
    /** Muted, after the label. */
    detail?: string;
}
interface ListSection {
    heading?: string;
    options: readonly ListOption[];
}

/** What a `PickButton` offers, read when its list opens. */
interface PickList {
    sections: readonly ListSection[];
    /** Said above the rows. */
    note?: string;
    /** Last in the list, whatever is searched for. */
    action?: {
        label: string;
        onClick: () => void;
    };
}
interface PickButtonProps {
    /** The name of the button and of its list. */
    label: string;
    /** What the button shows. */
    children: React__default.ReactNode;
    list: () => PickList;
    onPick: (value: string) => void;
    /** Gets the focus once something was chosen. The button gets it back otherwise. */
    focusAfterPick?: React__default.RefObject<HTMLElement | null>;
    className?: string;
}
/** A button that opens a list of names under headings, searched once it is long. */
declare function PickButton({ label, children, list, onPick, focusAfterPick, className }: PickButtonProps): React__default.JSX.Element;

interface ResultDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    width?: number;
    onWidthChange?: (width: number) => void;
    /** Pixels to stop above the wrapper's bottom edge — e.g. GridFooter's height,
     * plus the unsaved-changes banner's when it's showing — so the drawer never
     * covers them. Defaults to GridFooter's own height (28px). */
    bottomOffset?: number;
    children: React__default.ReactNode;
}
declare function ResultDrawer({ isOpen, onClose, width, onWidthChange, bottomOffset, children }: ResultDrawerProps): React__default.JSX.Element | null;
declare namespace ResultDrawer {
    var Header: ({ children, onClose }: ResultDrawerHeaderProps) => React__default.JSX.Element;
    var Body: ({ children, className }: ResultDrawerBodyProps) => React__default.JSX.Element;
    var Footer: ({ children, className }: ResultDrawerFooterProps) => React__default.JSX.Element;
}
interface ResultDrawerHeaderProps {
    children?: React__default.ReactNode;
    onClose?: () => void;
}
interface ResultDrawerBodyProps {
    children: React__default.ReactNode;
    className?: string;
}
interface ResultDrawerFooterProps {
    children: React__default.ReactNode;
    className?: string;
}

/**
 * The top of a navigation tab's tree (a cluster's resources, a database's schema): what the tree is of, and the way to fold it.
 * It sits outside the scrolling list, so it stays in view.
 */
declare function TreeHeader({ icon, name, address, canCollapse, onCollapseAll }: {
    icon: ReactNode;
    name: string;
    /** The server address, shortened with an ellipsis (the whole text is its tooltip). */
    address?: string;
    /** Whether anything is open; the button waits while nothing is. */
    canCollapse: boolean;
    onCollapseAll: () => void;
}): React.JSX.Element;

/** How the connection behind the badge is doing. `ok` shows nothing extra; the others add a dot. */
type StatusTone = 'ok' | 'busy' | 'warning' | 'error' | 'idle';
interface StatusVersionBadgeProps {
    icon: ReactNode;
    /** What the server is: its version, or (before it is known) the connection's state. */
    label: string;
    tone?: StatusTone;
    /** Tooltip on the badge, e.g. why the connection is down. */
    title?: string;
    /** The details shown above the badge while the pointer is on it. */
    children: ReactNode;
    popupWidth: number;
    /** Told when the pointer enters or leaves, for details that refresh only while they are on show. */
    onHoverChange?: (hovered: boolean) => void;
}
/**
 * The one thing the status bar says about the server on the active tab (a database, a cluster or an
 * remote host): what version it runs. Everything else about the connection is in the popup that opens
 * above the badge on hover.
 *
 * A badge for a connection that is not healthy carries a dot in the state's colour, and names the state
 * in place of a version it has not learned, so a connection that is down is never a blank bar.
 *
 * The popup's z-index only has to clear its siblings inside the bar: the bar's own z-index is what
 * clears the results pane, since `.woven` traps this in the bar's stacking context.
 */
declare function StatusVersionBadge({ icon, label, tone, title, children, popupWidth, onHoverChange }: StatusVersionBadgeProps): React.JSX.Element;
/** Label and value rows for a badge's popup. A row with no value is left out. */
declare function StatusFacts({ rows, labelWidth }: {
    rows: Array<[string, ReactNode]>;
    labelWidth: number;
}): React.JSX.Element;

interface Props {
    children: React__default.ReactNode;
    fallback?: (error: Error, reset: () => void) => React__default.ReactNode;
}
interface State {
    error: Error | null;
    copied: boolean;
}
declare class ErrorBoundary extends React__default.Component<Props, State> {
    constructor(props: Props);
    static getDerivedStateFromError(error: Error): State;
    componentDidCatch(error: Error, info: React__default.ErrorInfo): void;
    reset: () => void;
    render(): string | number | bigint | boolean | React__default.JSX.Element | Iterable<React__default.ReactNode> | Promise<string | number | bigint | boolean | React__default.ReactPortal | React__default.ReactElement<unknown, string | React__default.JSXElementConstructor<any>> | Iterable<React__default.ReactNode> | null | undefined> | null | undefined;
}

interface ChartSeries {
    key: string;
    label: string;
    color: string;
    fillColor?: string;
}
interface InsightsChartProps {
    data: Array<Record<string, number>>;
    series: ChartSeries[];
    yLabel?: string;
    isPercent?: boolean;
    /** Axis and tooltip text for a value (overrides `isPercent` / `yLabel`). */
    formatValue?: (value: number) => string;
}
declare function InsightsChart({ data, series, yLabel, isPercent, formatValue }: InsightsChartProps): React__default.JSX.Element;

interface TabDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    initialWidth?: number;
    minWidth?: number;
    maxWidth?: number;
    onWidthChange?: (width: number) => void;
    className?: string;
    children: React__default.ReactNode;
}
declare function TabDrawer({ isOpen, onClose, initialWidth, minWidth, maxWidth, onWidthChange, className, children }: TabDrawerProps): React__default.JSX.Element | null;
declare namespace TabDrawer {
    var Header: ({ title, icon, actions, children, onClose, className }: TabDrawerHeaderProps) => React__default.JSX.Element;
    var Body: ({ children, className }: TabDrawerBodyProps) => React__default.JSX.Element;
    var Footer: ({ children, className }: TabDrawerFooterProps) => React__default.JSX.Element;
}
interface TabDrawerHeaderProps {
    title?: React__default.ReactNode;
    icon?: React__default.ReactNode;
    actions?: React__default.ReactNode;
    children?: React__default.ReactNode;
    onClose?: () => void;
    className?: string;
}
interface TabDrawerBodyProps {
    children: React__default.ReactNode;
    className?: string;
}
interface TabDrawerFooterProps {
    children: React__default.ReactNode;
    className?: string;
}

export { Badge, Button, Checkbox, ColorPicker, Combobox, DevPlayground, Dialog, ErrorBoundary, Input, InsightsChart, Label, LogoLoader, MultiSelectCombobox, PickButton, ResultDrawer, RunButton, SearchBox, SegmentedControl, Select, StatusFacts, StatusVersionBadge, SuggestInput, Tab, TabDrawer, Tabs, Toggle, Toolbar, Tooltip, TreeHeader, VirtualTree, suggestionsFor };
export type { ColorSwatch, ComboboxOption, ListSection, PickList, SegmentOption, StatusTone };
