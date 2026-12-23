import type { DialectIconProps } from '@host/renderer/dialects';

export const redisIcon = ({ className, width, height }: DialectIconProps) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    width={width}
    height={height}
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M12 19.6L2 14.9v2.7L12 22.3l10-4.7v-2.7L12 19.6z" fill="#A41E11" />
    <path d="M12 15.2L2 10.5v2.7L12 17.9l10-4.7v-2.7L12 15.2z" fill="#C6302B" />
    <path d="M12 13.5L2 8.8 12 4.1l10 4.7-10 4.7z" fill="#DC382D" />
    <polygon points="12,5.8 13.7,7.7 12,9.6 10.3,7.7" fill="#FFFFFF" />
    <circle cx="7.4" cy="8.8" r="1.25" fill="#FFFFFF" />
    <rect x="14.9" y="7.7" width="2.4" height="2.2" rx="0.3" fill="#FFFFFF" />
  </svg>
);
