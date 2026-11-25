/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { SVGProps } from 'react';

export type IconName =
  | 'share'
  | 'camera'
  | 'help'
  | 'more'
  | 'chevronDown'
  | 'undo'
  | 'redo'
  | 'fly'
  | 'flyBack'
  | 'flyMode'
  | 'zoomIn'
  | 'zoomOut'
  | 'fit'
  | 'slice'
  | 'sculpt'
  | 'reset'
  | 'swap'
  | 'close'
  | 'check'
  | 'lock'
  | 'arrowRight'
  | 'orbit'
  | 'pan'
  | 'dive'
  | 'touch'
  | 'eyeOff'
  | 'activity'
  | 'ext'
  | 'spinner';

/**
 * Compact Spatial Cartography + Split-Plane vector glyph specs.
 * Tuple format: `[mainPath, fadedOrDashedPath?, fillPath?, dashed?]`
 */
type IconSpec = string | readonly [main: string, sub?: string, fill?: string, dashed?: boolean];

const D: Record<IconName, IconSpec> = {
  share: 'M12 3v12M7.5 7.5 12 3l4.5 4.5M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5',
  camera: 'M6 5h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3ZM12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4ZM16.5 8.5h.01',
  help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM9.4 9.5a2.7 2.7 0 0 1 5.1.9c0 1.8-2.5 2.2-2.5 3.6M12 17.2h.01',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  chevronDown: 'm6 9 6 6 6-6',
  undo: 'M9 14 4 9l5-5M4 9h10.5a4.5 4.5 0 0 1 0 9H11',
  redo: 'm15 14 5-5-5-5M20 9H9.5a4.5 4.5 0 0 0 0 9H13',
  fly: ['M5.5 11.5 12 5l6.5 6.5', 'M5.5 18 12 11.5 18.5 18'],
  flyBack: ['M5.5 12.5 12 19l6.5-6.5', 'M5.5 6 12 12.5 18.5 6'],
  flyMode: ['M12 3.5 19 20l-7-3.4L5 20 12 3.5Z', 'M12 3.5v13.1', 'M12 3.5 19 20l-7-3.4V3.5Z'],
  zoomIn: 'M12 6v12M6 12h12',
  zoomOut: 'M6 12h12',
  fit: [
    'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3',
    undefined,
    'M12 7.5 16.5 12 12 16.5 7.5 12Z',
  ],
  slice: [
    'M12 2.5v19',
    'M15 4.5h2.5a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H15',
    'M9 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H9V4.5Z',
    true,
  ],
  sculpt: 'M4 7h4m5 0h7M10.5 4.9a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2ZM4 12h10m5 0h1M16.5 9.9a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2ZM4 17h2m5 0h9M8.5 14.9a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2Z',
  reset: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  swap: 'M5 9h14m-4-4 4 4-4 4M19 15H5m4-4-4 4 4 4',
  close: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  lock: 'M7 11h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2ZM8 11V7a4 4 0 0 1 8 0v4',
  arrowRight: 'M5 12h14m-6-6 6 6-6 6',
  orbit: 'M3.8 15.6c-1.1-2.5 1.8-6.2 6.5-8.3 4.7-2.1 9.4-1.8 10.5.7 1.1 2.5-1.8 6.2-6.5 8.3-4.7 2.1-9.4 1.8-10.5-.7ZM12 9.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z',
  pan: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  dive: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM12 12h.01',
  touch: 'M12 11v8M8.5 12.5a4.5 4.5 0 1 1 7 0M6 10a7 7 0 1 1 12 0',
  eyeOff: 'M9.9 4.2A9.8 9.8 0 0 1 12 4c6 0 9.5 8 9.5 8a17 17 0 0 1-3.2 4.3M6.6 6.6A16.5 16.5 0 0 0 2.5 12s3.5 8 9.5 8a9.7 9.7 0 0 0 4.6-1.1M3 3l18 18',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  ext: 'M7 17 17 7M9 7h8v8',
  spinner: 'M21 12a9 9 0 1 1-6.219-8.56',
};

export function Icon({
  name,
  size = 15,
  strokeWidth,
  className,
  ...rest
}: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, 'children'>) {
  const sw = strokeWidth ?? (name === 'more' ? 3 : name === 'check' ? 2.4 : 1.75);
  const spec = D[name];
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `shrink-0 pointer-events-none ${className}` : 'shrink-0 pointer-events-none'}
      {...rest}
    >
      {typeof spec === 'string' ? (
        <path d={spec} />
      ) : (
        <>
          {spec[2] && <path d={spec[2]} fill="currentColor" fillOpacity={0.18} />}
          {spec[1] && (
            <path
              d={spec[1]}
              opacity={spec[3] ? 0.62 : 0.42}
              strokeDasharray={spec[3] ? '2.3 2.2' : undefined}
            />
          )}
          <path d={spec[0]} strokeWidth={name === 'slice' ? 2.1 : undefined} />
        </>
      )}
    </svg>
  );
}
