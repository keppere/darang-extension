import { useId } from 'react';
import type { DbEnvironment } from '@shared/types/connection.types';

export interface IconProps {
  size?: number;
}

const BLUE = 'var(--logo-request)';
const TEAL = 'var(--logo-reply)';
/** Below this, the details of a logo run together. */
const DETAIL_FROM_PX = 20;

const WHITE = 'var(--color-text-on-danger)';

/** The extension's own mark, which `icon.svg` has too. */
export function ApiClientIcon({ size = 16 }: IconProps) {
  const isSmall = size < DETAIL_FROM_PX;
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className="shrink-0" aria-hidden="true">
      <g fill="none" strokeWidth={isSmall ? 4 : 5} strokeLinecap="round" strokeLinejoin="round">
        <path
          stroke={BLUE}
          d="M15 6h-1a5 5 0 0 0-5 5v8a5 5 0 0 1-5 5 5 5 0 0 1 5 5v8a5 5 0 0 0 5 5h1"
        />
        <path
          stroke={TEAL}
          d="M33 6h1a5 5 0 0 1 5 5v8a5 5 0 0 0 5 5 5 5 0 0 0-5 5v8a5 5 0 0 1-5 5h-1"
        />
      </g>
      <g strokeWidth="3" strokeLinejoin="round">
        <polygon
          points={isSmall ? '18,11 30,16 18,21' : '18,13 30,18 18,23'}
          fill={BLUE}
          stroke={BLUE}
        />
        <polygon
          points={isSmall ? '30,27 18,32 30,37' : '30,25 18,30 30,35'}
          fill={TEAL}
          stroke={TEAL}
        />
      </g>
    </svg>
  );
}

export function CollectionIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className="shrink-0" aria-hidden="true">
      <rect x="11" y="5" width="26" height="20" rx="4" fill={TEAL} opacity=".5" />
      <rect x="7.5" y="10" width="33" height="20" rx="4" fill={TEAL} />
      <path
        fill={BLUE}
        d="M4 21a5 5 0 0 1 5-5h9.2a5 5 0 0 1 3.6 1.5l1.6 1.7a5 5 0 0 0 3.6 1.5H39a5 5 0 0 1 5 5V38a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"
      />
      {size >= DETAIL_FROM_PX && (
        <g fill={WHITE} stroke={WHITE} strokeWidth="2" strokeLinejoin="round">
          <polygon points="18.5,24.5 29.5,28 18.5,31.5" />
          <polygon points="29.5,32.5 18.5,36 29.5,39.5" opacity=".75" />
        </g>
      )}
    </svg>
  );
}

/** From the bottom up, as they are drawn: each is cut out where the next one lies over it. */
const PLATES: readonly { stage: DbEnvironment; points: string }[] = [
  { stage: 'development', points: '24,25 42,34 24,43 6,34' },
  { stage: 'staging', points: '24,15 42,24 24,33 6,24' },
  { stage: 'production', points: '24,5 42,14 24,23 6,14' }
];

/** With a `stage`, only the plate of that one is lit. */
export function EnvironmentIcon({ size = 16, stage }: IconProps & { stage?: DbEnvironment }) {
  // A mask is found by its id in the whole page.
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className="shrink-0" aria-hidden="true">
      {PLATES.map(plate => {
        const above = PLATES[PLATES.indexOf(plate) + 1];
        const maskId = `${id}-${plate.stage}`;
        const color = `var(--color-env-${plate.stage})`;
        return (
          <g key={plate.stage} opacity={stage && stage !== plate.stage ? 0.28 : undefined}>
            {above && (
              <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
                <rect width="48" height="48" fill="white" />
                <polygon
                  points={above.points}
                  fill="black"
                  stroke="black"
                  strokeWidth="7.5"
                  strokeLinejoin="round"
                />
              </mask>
            )}
            <g mask={above && `url(#${maskId})`}>
              <polygon
                points={plate.points}
                fill={color}
                stroke={color}
                strokeWidth="4"
                strokeLinejoin="round"
              />
            </g>
          </g>
        );
      })}
    </svg>
  );
}
