/**
 * @license
 * SPDX-License-Identifier: MIT
 */

function positiveFinite(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
}

/**
 * Computes the offscreen render and output dimensions for a native-resolution wallpaper capture:
 * matches the display's physical screen pixels (`screen * devicePixelRatio`), supersamples `2×` on
 * `1×`-DPR screens, and caps the longest edge at `3840px`.
 *
 * Lives in a zero-dependency leaf module so `useWallpaperExport.ts` never pulls `three` or
 * `screenshot.ts` into the initial entry chunk.
 */
export function getWallpaperDimensions(): {
  finalWidth: number;
  finalHeight: number;
  renderWidth: number;
  renderHeight: number;
} {
  const safeDpr = positiveFinite(window.devicePixelRatio, 1);
  const rawScreenW = positiveFinite(window.screen?.width, positiveFinite(window.innerWidth, 1920));
  const rawScreenH = positiveFinite(window.screen?.height, positiveFinite(window.innerHeight, 1080));
  const nativeWidth = rawScreenW * safeDpr;
  const nativeHeight = rawScreenH * safeDpr;
  const maxDimension = Math.max(nativeWidth, nativeHeight);

  let scale = safeDpr >= 2 ? 1 : 2;
  if (maxDimension * scale > 3840) {
    scale = 3840 / maxDimension;
  }

  const finalWidth = Math.max(1, Math.round(Math.min(nativeWidth, nativeWidth * scale)));
  const finalHeight = Math.max(1, Math.round(Math.min(nativeHeight, nativeHeight * scale)));
  const renderWidth = Math.max(1, Math.round(nativeWidth * scale));
  const renderHeight = Math.max(1, Math.round(nativeHeight * scale));
  return { finalWidth, finalHeight, renderWidth, renderHeight };
}
