---
name: visual-probe-and-icons
description: Drive Fractal Diver's headless Chrome WebGPU visual verification probe (`npm run probe:ui`), regenerate optimized SVG/ICO/PNG favicons and the cropped/composed fractal Open Graph preview card (`npm run generate:icons`), and verify layout geometry and SEO metadata.
---

# Visual Probe, Icons & Social Preview Workflow

Use this skill when inspecting live UI geometry across mobile/desktop viewports, capturing settled WebGPU screenshots without UI overlap errors, updating `window.__FRACTAL_DIVER_DEBUG__`, or regenerating favicons, PWA icons, and `public/og-image.jpg`.

---

## 1. Prerequisites & Sandbox Constraints

- **Dependencies**: `@playwright/test` and `tsx` (installed as devDependencies in `package.json`).
- **System Chrome (`channel: 'chrome'`)**: Headless Chrome on macOS enables `--use-angle=metal` (gated on `process.platform === 'darwin'`), alongside `--enable-gpu-rasterization`, `--ignore-gpu-blocklist`, and `--enable-unsafe-webgpu` (falling back to bundled Chromium if system Chrome is unavailable).
- **Sandbox Execution**: Chromium child-process sandboxing and local `vite preview` TCP loopback binding (`127.0.0.1`) require running Chromium/Playwright scripts with **`BypassSandbox: true`** as standalone commands (never chained with `npm run build` in the same shell call — run `npm run build` first with `BypassSandbox: false`).
- **Output Directory Scope**: Always direct `--out-dir` / `--out` paths that will be inspected with `read_file` to `<appDataDir>/brain/<conversation-id>/scratch/...` (or `<appDataDir>/brain/<conversation-id>/...` when embedding in an artifact, or omit `--out-dir` / `--out` to use gitignored `test-results/...`). Never write or read temporary probe outputs in `/tmp`, `/var/tmp`, or `/var/folders`.
- **Antigravity Remote Proxy Image Limit (`<= 1.4 MB`)**: Antigravity Remote's upstream proxy enforces a `2 MiB` (`2,097,152`-byte) reassembly cap on proxied image reads. Both `scripts/ui-probe.ts` and `scripts/generate-icons.ts` automatically check every generated preview image & contact sheet via `ensureRemoteSafePreviewImage()` (`scripts/lib/preview-image-limit.ts`), keeping files `<= 1.4 MB` untouched as lossless PNG and compressing only oversized outputs to crisp JPEG (pass `--no-compress-previews` or `--max-preview-bytes <n>` to `probe:ui` if needed). Before linking any ad-hoc scratch screenshot or contact sheet to the user, run `npm run preview:compress -- <path...>` (optionally `--replace`) and link the returned remote-safe path.

---

## 2. Programmatic Debug Bridge (`window.__FRACTAL_DIVER_DEBUG__`)

Registered cleanly by [`src/hooks/useDebugBridge.ts`](../../../src/hooks/useDebugBridge.ts) + [`src/utils/debugBridge.ts`](../../../src/utils/debugBridge.ts) on mount and removed on unmount. Avoid clicking fragile coordinate positions when setting exact fractal views — drive state cleanly through:

- `getState()`: Returns `{ fractalType, isSettledQualityLocked, settleTime, renderCount, fps, dpr, viewportSize, panels, renderConfig, view }`, where `view` includes both canonical `{ position, focusDist }` and synchronized legacy `{ zoom, offset, rotation }`.
- `setFractalType(type: number)`: Switches active fractal (`0`–`N-1`) and resets `settleTime` + quality lock.
- `setView(updates)`: Atomically updates `fractalType`, canonical `position` (`[x, y, z]`) / `focusDist`, legacy `zoom` / `offset` (`[x, y, z]`) / `rotation` / `rotationEuler` (`[x, y, z]`), `parameters`, `slicer`, and optional `renderConfig` via `applyCameraUpdate`.
  - **Coordinate Reminder**: `focusDist = 5.0 / zoom` (`MIN_FOCUS_DIST = 5e-13` at `1e13x` .. `MAX_FOCUS_DIST = 50000` at `1e-4x`); `offset = position + forward * focusDist`. Larger `zoom` zooms **in**; `offset` shifts in fractal space.
- `getRenderConfig()` / `setRenderConfig(patch)`: Reads or merges clamped partial `RenderConfig` (`lighting`, `material`, `atmosphere`, `flags`) into the active view.
- `setPanels({ paramsEnabled, slicerExpanded, debugExpanded })`: Opens or closes HUD panels programmatically.
- `resetView(type?: number)`: Restores default `FRACTAL_DEFINITIONS` view + `DEFAULT_RENDER_CONFIG` for the given or current fractal.

---

## 3. UI & WebGPU Visual Probe (`scripts/ui-probe.ts`)

Always build `dist/` first (`npm run build`), because `startPreviewServer()` checks `dist/index.html` mtime against `src/`, `public/`, `index.html`, `package.json`, and `vite.config.ts`.

```bash
# Default scenes (default, mandelbox, parameters, slicer) on mobile + desktop
npm run probe:ui -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe

# Probe every registered fractal default view dynamically (0..N)
npm run probe:catalog -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/catalog-probe

# Ad-hoc camera/parameter/panel check for a new fractal or UI control
npm run probe:ui -- --view-json '{"fractalType":4,"zoom":0.27,"offset":[-3.0,0.08,2.3]}' --panels params --viewports desktop --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe

# Full preset matrix across all scenes (incl. overflow-open, help-dialog, deep, view-peel, fly, share-restore) and viewports (use --viewports responsive for mobile + 844x390 mobile-landscape + desktop; add --verify-regressions for DebugPanel/Escape/Fly m:1/Sculpt Reset checks)
npm run probe:ui -- --scene catalog,parameters,slicer,debug,overflow-open,help-dialog,deep,view-peel,fly,share-restore,select-open --viewports all --verify-regressions --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe

# Bundle byte audit, 0-RAF idle sleep, drag-start/Fly FPS, DF64/TF72 kernel badge smoke check (0/1/2/4/5), and 6-fractal live WebGPU precision audit
npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json
```

The harness ([`scripts/lib/agent-harness.ts`](../../../scripts/lib/agent-harness.ts)), pure scene builder ([`scripts/lib/scene-spec.ts`](../../../scripts/lib/scene-spec.ts)), and `scripts/ui-probe.ts` automatically:
1. Inject the `globalThis.__name` string shim via `context.addInitScript(...)` so `page.evaluate()` never throws `ReferenceError: __name is not defined`.
2. Wait until `isSettledQualityLocked === true && settleTime >= 0.99` plus 3 animation frames so WebGPU exponential camera damping and settled refinement finish before capturing.
3. Audit horizontal overflow (`scrollWidth <= innerWidth`), `<main>`/`<header>`/`<h1>` landmarks, `<canvas>` coverage, control/listbox viewport containment, panel collisions, and zero app console/page/request errors — **including Chrome WebGPU/WGSL `console.warn` validation failures** (`isWebGpuValidationWarning`, since Chromium logs WGSL parse errors & invalid shader/pipeline warnings at `warning` level rather than `error`, ignoring offline GA4 tag requests).
4. Measure center-region `nonBlackRatio` and `lumaStdDev` per screenshot (`blackout` fails strict mode when `< 2%` lit pixels) and write `<prefix>probe-contact-sheet.png` whenever `>= 2` screenshots are captured so you can visually inspect every view with a single `read_file` call.
5. Verify end-to-end PWA Service Worker precaching, `context.setOffline(true)` cold-reload WebGPU settle, and offline V2 (`v: 2`) `#v=` shared URL restoration including `slicerInvert: true` and `m: 1` Fly mode (`verifyPwaOfflineReadiness` — skip with `--skip-pwa-check`).

---

## 4. Icon Suite & Social OG Card (`scripts/generate-icons.ts`)

Generates the complete asset suite in `public/` using pure geometric brushed-gold octagram SVG icons plus warm sandstone/bronze-gold color-mapped `scripts/assets/og-hero-source.jpg` (or live WebGPU capture via `--capture-live-og`):

```bash
npm run generate:icons -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/icons
npm run generate:icons -- --og-source <appDataDir>/brain/<conversation-id>/scratch/hero.jpg --out-dir <appDataDir>/brain/<conversation-id>/scratch/icons
npm run generate:icons -- --capture-live-og --out-dir <appDataDir>/brain/<conversation-id>/scratch/icons
```

Outputs in `public/`:
- `favicon.svg` & `icon-maskable.svg` (`< 2 KB`, pure geometric warm-brass-rimmed 8-point brushed-gold octagram emblem on `#0E0D10`; maskable stays cleanly within W3C `80%` safe zone).
- `favicon.ico` (3-entry multi-resolution `16x16`, `32x32`, `48x48` PNG-in-ICO).
- `favicon-32x32.png`, `favicon-48x48.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-192.png`, `icon-maskable-512.png`, and opaque `#0E0D10` `apple-touch-icon.png` (`180x180`).
- `og-image.jpg` (`1200x630` JPEG, encoded `<= 240 KB` cleanly under WhatsApp's `300 KB` limit, showing the warm sandstone/bronze-gold Julia spiral macro framed with Copperplate Folio double-hairline borders, corner registration marks, Title Lockup A `Fractal` *`Diver`* wordmark, sharp capability tags, and bottom-right mini toolbar preview).
- `<out-dir>/launcher-and-og-preview.png` verification contact sheet for visual inspection.

After regenerating assets, rebuild `dist/` (`npm run build`) and verify with `npm test` (`src/seo.test.ts` checks HTML/OG/Twitter/JSON-LD, `manifest.webmanifest` `"id": "/"`, binary ICO/PNG/JPEG dimensions & size limits, and `REPO-PORTABILITY-01`).

---

## 5. Session Pitfalls & Camera/Color Math

- **Raymarcher 3-Limb & Scale Framing**: `deltaFrac = rayDirection * (totalDist * uniformWorldScale)` with `uniformWorldScale = focusDist / 5.0 = 1.0 / zoom` and `uniformLog2Zoom = log2(zoom)`; Mode 0 evaluates `pt = uniformOriginHi + dfBarrier3(uniformOriginLo + deltaFrac, zeroMask)` while Mode 1 evaluates 3-limb `ptDf = makePointDf(uniformOriginHi, uniformOriginLo, uniformOriginSub, deltaFrac, zeroMask)` (`src/shaders/`). Larger `zoom` (smaller `focusDist`) zooms **in**; `offset = position + forward * focusDist`.
- **Orbit-Trap Color Polarity**: `hitOrbitTrap` near `0.0` (deep cavities and folds) maps to `baseColor`, while `1.0` (outer architectural surfaces) maps to `accentColor`.
- **Playwright Context & Local Binary Hygiene**: Always allocate browser contexts with `createConfiguredContext(...)` (`scripts/lib/agent-harness.ts`) so `globalThis.__name` is defined before `page.evaluate()`, run local scripts via `./node_modules/.bin/*` or `npm run ...` (never `npx` online lookups), and run `npm run build` (`BypassSandbox: false`) before standalone Chromium scripts (`BypassSandbox: true`).
