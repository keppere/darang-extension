import React from 'react';
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Button, Tooltip } from '@host/renderer/ui';
import type { ObjectActionDescriptor, ObjectActionId } from '../objectActions';

export interface ActionButtonProps {
  label: string;
  icon: ReactNode | LucideIcon;
  /** Why the action is unavailable, shown in the tooltip next to the name. */
  reason?: string;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
}

/**
 * An action of the object: an icon whose name is the tooltip (and the accessible name),
 * with the reason when it waits.
 *
 * Shows tooltip on mouse hover and keyboard focus. A disabled button gets no pointer
 * events, so the wrapping span acts as the trigger and is given tabIndex={0} only when
 * disabled, keeping the accessible name on the button itself.
 */
export function ActionButton({
  label,
  icon,
  reason,
  disabled,
  loading,
  onClick
}: ActionButtonProps) {
  const iconElement = React.isValidElement(icon)
    ? icon
    : React.createElement(icon as LucideIcon, { size: 14 });

  return (
    <Tooltip content={reason ? `${label}: ${reason}` : label}>
      <span className="inline-flex" tabIndex={disabled ? 0 : undefined}>
        <Button
          variant="icon"
          size="sm"
          aria-label={label}
          icon={iconElement}
          disabled={disabled}
          loading={loading}
          onClick={onClick}
        />
      </span>
    </Tooltip>
  );
}

export interface ObjectActionBarProps {
  actions: ObjectActionDescriptor[];
  /** The one place a click arrives: the page decides what each action does. */
  onAction: (id: ObjectActionId) => void;
}

/**
 * Top-right action bar on every Kubernetes object page.
 * Renders the slots returned by `availableActions` in canonical order.
 */
export function ObjectActionBar({ actions, onAction }: ObjectActionBarProps) {
  return (
    <div className="flex items-center gap-2">
      {actions.map(action => (
        <ActionButton
          key={action.id}
          label={action.label}
          icon={action.icon}
          reason={action.reason}
          disabled={action.disabled}
          loading={action.loading}
          onClick={() => onAction(action.id)}
        />
      ))}
    </div>
  );
}
