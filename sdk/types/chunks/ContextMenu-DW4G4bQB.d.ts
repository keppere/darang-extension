import React__default from 'react';

interface MenuItem {
    label?: string;
    ariaLabel?: string;
    onClick?: () => void;
    icon?: React__default.ReactNode;
    divider?: boolean;
    header?: boolean;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
    /**
     * This action does not touch the database.
     *
     * Read by `withEnsuredConnection`, which otherwise opens the connection
     * behind a menu before running anything in it — right for "Edit Table",
     * absurd for "Copy Name".
     */
    offline?: boolean;
    children?: MenuItem[];
    submenuColumns?: 2;
}
interface Props {
    x: number;
    y: number;
    items: MenuItem[];
    onClose: (reason?: string) => void;
    /** Controls Base UI popup focus restoration on close (`false` prevents stealing focus from an editor). */
    finalFocus?: boolean | React__default.RefObject<HTMLElement | null>;
    /** Preferred side of the anchor point; `top` suits a trigger at the bottom of its surface. */
    side?: 'top' | 'bottom';
}
declare function ContextMenu({ x, y, items, onClose, finalFocus, side }: Props): React__default.JSX.Element;

export { ContextMenu as C };
export type { MenuItem as M };
