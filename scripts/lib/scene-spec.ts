import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRACTAL_NAMES } from '../../src/constants/fractals.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '../..');

export const BUILTIN_SCENES = new Set([
  'default',
  'mandelbox',
  'mandelbulb',
  'parameters',
  'slicer',
  'debug',
  'select-open',
  'overflow-open',
  'help-dialog',
  'hud-hidden',
  'deep',
  'view-peel',
  'fly',
  'share-restore',
  'custom',
]);

export const DEFAULT_SCENES = ['default', 'mandelbox', 'parameters', 'slicer'] as const;

export const VALID_PANELS = new Set(['params', 'slicer', 'debug']);

export interface ViewportPreset {
  name: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
}

export const VIEWPORT_PRESETS: Record<string, ViewportPreset> = {
  mobile: {
    name: 'mobile',
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  'mobile-landscape': {
    name: 'mobile-landscape',
    width: 844,
    height: 390,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  tablet: {
    name: 'tablet',
    width: 820,
    height: 1180,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  desktop: {
    name: 'desktop',
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
  },
  wide: {
    name: 'wide',
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
  },
};

/**
 * Expand a comma-separated `--scene` spec (`catalog`, `fractal-<id>`, or built-in names)
 * into concrete ordered scene identifiers.
 */
export function expandSceneSpec(sceneArg: string, hasCustomView = false): string[] {
  const trimmed = sceneArg.trim();
  if (!trimmed) {
    if (hasCustomView) return ['custom'];
    throw new Error('At least one --scene must be specified.');
  }

  const expanded: string[] = [];
  for (const token of trimmed.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (token === 'catalog') {
      const sortedIds = Object.keys(FRACTAL_NAMES).sort((a, b) => Number(a) - Number(b));
      for (const id of sortedIds) {
        expanded.push(`fractal-${id}`);
      }
      continue;
    }

    if (token.startsWith('fractal-')) {
      const id = token.slice('fractal-'.length);
      if (Object.prototype.hasOwnProperty.call(FRACTAL_NAMES, id)) {
        expanded.push(token);
        continue;
      }
      throw new Error(
        `Unknown fractal id "${id}" in scene "${token}". Known IDs: ${Object.keys(FRACTAL_NAMES).join(', ')}`,
      );
    }

    if (BUILTIN_SCENES.has(token)) {
      expanded.push(token);
      continue;
    }

    throw new Error(
      `Unknown scene "${token}". Valid scenes: catalog, fractal-<id>, ${Array.from(BUILTIN_SCENES).join(', ')}`,
    );
  }

  if (expanded.length === 0) {
    throw new Error('At least one --scene must be specified.');
  }
  return expanded;
}

/**
 * Parse a comma-separated `--viewports` CLI spec (`quick`, `all`, preset names, or `WxH`).
 */
export function parseViewportSpec(spec = 'quick'): ViewportPreset[] {
  const normalized = spec.trim().toLowerCase();
  if (!normalized || normalized === 'quick') {
    return [VIEWPORT_PRESETS.mobile, VIEWPORT_PRESETS.desktop];
  }
  if (normalized === 'responsive') {
    return [VIEWPORT_PRESETS.mobile, VIEWPORT_PRESETS['mobile-landscape'], VIEWPORT_PRESETS.desktop];
  }
  if (normalized === 'all') {
    return [
      VIEWPORT_PRESETS.mobile,
      VIEWPORT_PRESETS['mobile-landscape'],
      VIEWPORT_PRESETS.tablet,
      VIEWPORT_PRESETS.desktop,
      VIEWPORT_PRESETS.wide,
    ];
  }

  const resolved: ViewportPreset[] = [];
  for (const token of normalized.split(',').map((s) => s.trim()).filter(Boolean)) {
    const preset = VIEWPORT_PRESETS[token];
    if (preset) {
      resolved.push(preset);
      continue;
    }
    const dimMatch = /^(\d{3,4})x(\d{3,4})$/.exec(token);
    if (dimMatch) {
      const width = Number(dimMatch[1]);
      const height = Number(dimMatch[2]);
      const isMobile = width < 768;
      resolved.push({
        name: `${width}x${height}`,
        width,
        height,
        deviceScaleFactor: isMobile ? 2 : 1,
        isMobile,
        hasTouch: isMobile,
      });
      continue;
    }
    throw new Error(
      `Unknown viewport preset "${token}". Expected quick, all, ${Object.keys(VIEWPORT_PRESETS).join(', ')}, or WxH.`,
    );
  }
  return resolved;
}

function getLatestMtimeMs(targetPath: string): number {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return stat.mtimeMs;
  let latest = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const full = path.join(targetPath, entry.name);
    const childMtime = getLatestMtimeMs(full);
    if (childMtime > latest) latest = childMtime;
  }
  return latest;
}

/**
 * Ensure `dist/index.html` exists and is newer than source inputs before serving production preview.
 */
export function checkDistFreshness(repoRoot = REPO_ROOT): { fresh: boolean; reason?: string } {
  const distIndex = path.join(repoRoot, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    return { fresh: false, reason: 'dist/index.html is missing. Run `npm run build` first.' };
  }
  const distMtime = fs.statSync(distIndex).mtimeMs;
  const watchTargets = [
    path.join(repoRoot, 'src'),
    path.join(repoRoot, 'public'),
    path.join(repoRoot, 'index.html'),
    path.join(repoRoot, 'package.json'),
    path.join(repoRoot, 'vite.config.ts'),
  ];
  for (const target of watchTargets) {
    if (getLatestMtimeMs(target) > distMtime + 500) {
      return {
        fresh: false,
        reason: `dist/ is older than ${path.relative(repoRoot, target)}. Run \`npm run build\` before probing.`,
      };
    }
  }
  return { fresh: true };
}

export function isThirdPartyAnalyticsUrl(targetUrl: string): boolean {
  return (
    targetUrl.includes('googletagmanager.com') ||
    targetUrl.includes('google-analytics.com') ||
    targetUrl.includes('analytics.google.com') ||
    targetUrl.includes('cloudflareinsights.com') ||
    targetUrl.includes('doubleclick.net') ||
    targetUrl.includes('www.google.com/g/collect')
  );
}

/**
 * Detect Chrome WebGPU / WGSL validation warnings (which Chromium logs as `console.warn`,
 * not `console.error`, including shader parse failures and invalid pipeline/bindgroup usage).
 */
export function isWebGpuValidationWarning(message: string): boolean {
  return /\b(?:WGSL|GPUValidationError|Invalid ShaderModule|Invalid RenderPipeline|Invalid BindGroup|WebGPU)\b|Error while parsing WGSL/i.test(
    message,
  );
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface NamedRect {
  id: string;
  label: string;
  rect: RectLike;
}

/** Return true when two non-empty DOM rects overlap beyond `tolerancePx`. */
export function rectsOverlap(a: RectLike, b: RectLike, tolerancePx = 1): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return !(
    a.right <= b.left + tolerancePx ||
    a.left >= b.right - tolerancePx ||
    a.bottom <= b.top + tolerancePx ||
    a.top >= b.bottom - tolerancePx
  );
}

/** Return true when element text overflows its rendered box horizontally beyond `tolerancePx`. */
export function isHorizontallyTruncated(
  scrollWidth: number,
  clientWidth: number,
  tolerancePx = 1,
): boolean {
  return clientWidth > 0 && scrollWidth > clientWidth + tolerancePx;
}

/** Find all unique overlapping pairs among visible named DOM rects. */
export function findPairwiseOverlaps(
  items: readonly NamedRect[],
  tolerancePx = 1,
): Array<[NamedRect, NamedRect]> {
  const hits: Array<[NamedRect, NamedRect]> = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (rectsOverlap(items[i].rect, items[j].rect, tolerancePx)) {
        hits.push([items[i], items[j]]);
      }
    }
  }
  return hits;
}
