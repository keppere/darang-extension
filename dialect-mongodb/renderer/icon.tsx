import type { DialectIconProps } from '@host/renderer/dialects';

export const mongoIcon = ({ className, width, height }: DialectIconProps) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    width={width}
    height={height}
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M12 1.5C8.2 5.6 6 9 6 12.6c0 3.4 2.2 6 5.4 7.4L12 1.5z" fill="#00A35C" />
    <path d="M12 1.5c3.8 4.1 6 7.5 6 11.1 0 3.4-2.2 6-5.4 7.4L12 1.5z" fill="#00684A" />
    <path d="M11.6 7h.8l.4 15.5h-1.6L11.6 7z" fill="#B8C4C2" />
  </svg>
);
