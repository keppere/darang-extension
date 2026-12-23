import type { DialectIconProps } from '@host/renderer/dialects';

// The DuckDB mark: a yellow disc with the eye and bill cut out.
export const duckdbIcon = ({ className, width, height }: DialectIconProps) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    width={width}
    height={height}
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      fill="#fff000"
      d="M12 0C5.363 0 0 5.363 0 12s5.363 12 12 12 12-5.363 12-12S18.637 0 12 0zM9.502 7.03a4.974 4.974 0 0 1 4.97 4.97 4.974 4.974 0 0 1-4.97 4.97A4.974 4.974 0 0 1 4.532 12a4.974 4.974 0 0 1 4.97-4.97zm6.563 3.183h2.351c.98 0 1.787.782 1.787 1.762s-.807 1.789-1.787 1.789h-2.351v-3.551z"
    />
  </svg>
);
