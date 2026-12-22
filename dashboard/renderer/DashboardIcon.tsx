import { StrokeIcon, type StrokeIconProps } from '@host/renderer/icons';

/** Bento dashboard grid with two top KPI tiles and a three-bar chart below. */
export function DashboardIcon(props: StrokeIconProps) {
  return (
    <StrokeIcon {...props}>
      <path
        d="M5.5 3H12v6H3V5.5A2.5 2.5 0 0 1 5.5 3Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="none"
      />
      <rect x="3" y="3" width="18" height="18" rx="2.5" />
      <path d="M3 9h18" />
      <path d="M12 3v6" />
      <path d="M8 17.5v-2.5" />
      <path d="M12 17.5v-5" />
      <path d="M16 17.5v-3.5" />
    </StrokeIcon>
  );
}
