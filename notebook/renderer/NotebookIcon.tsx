import { StrokeIcon, type StrokeIconProps } from '@host/renderer/icons';

/** Bound ring notebook with a duotone cover and two page lines. */
export function NotebookIcon(props: StrokeIconProps) {
  return (
    <StrokeIcon {...props}>
      <rect x="6" y="3" width="14" height="18" rx="2.5" fill="currentColor" fillOpacity="0.12" />
      <path d="M3.5 7.5h2.5" />
      <path d="M3.5 12h2.5" />
      <path d="M3.5 16.5h2.5" />
      <path d="M10.5 9.5h5.5" />
      <path d="M10.5 14.5h3.5" />
    </StrokeIcon>
  );
}
