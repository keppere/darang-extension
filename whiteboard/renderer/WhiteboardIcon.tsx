import { StrokeIcon, type StrokeIconProps } from '@host/renderer/icons';

/** Landscape easel board with a duotone canvas and a freehand stroke. */
export function WhiteboardIcon(props: StrokeIconProps) {
  return (
    <StrokeIcon {...props}>
      <rect
        x="2.5"
        y="3.5"
        width="19"
        height="13.5"
        rx="2.5"
        fill="currentColor"
        fillOpacity="0.12"
      />
      <path d="M8.5 17 6.5 21" />
      <path d="M15.5 17 17.5 21" />
      <path d="M6.5 12.25c1.5-4 4-4 5.5-.75s4 2.75 5.5-2.25" />
    </StrokeIcon>
  );
}
