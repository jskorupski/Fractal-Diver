---
name: lan-webgpu-preview-and-deploy
description: >-
  Run local or LAN HTTPS WebGPU live previews for testing Fractal Diver on external laptops or mobile
  devices, execute full pre-release verification, and build or deploy to Cloudflare Workers. Use when
  asked to share a preview URL on the local network, troubleshoot WebGPU secure-context errors, or
  validate and deploy a build.
---

# LAN HTTPS WebGPU Preview & Cloudflare Workers Deployment

Follow this workflow to serve **Fractal Diver** over a local network with WebGPU enabled, verify builds without overloading older local hardware, and deploy to Cloudflare Workers.

---

## 1. Why LAN Previews Require HTTPS

Browsers only expose `navigator.gpu` (**WebGPU**) inside **Secure Contexts** (`https://...` or `http://localhost`). Opening `http://<LAN-IP>:3000/` from a laptop or phone on the same Wi-Fi/LAN disables WebGPU even on WebGPU-capable hardware.

Use the included dual HTTP + self-signed HTTPS script whenever the user asks to preview on another device on their LAN.

---

## 2. Launching & Stopping the LAN Preview Server

1. **Run the preview helper in the background** (use `IsDaemon: true`; port binding/reading local certs if restricted may require running outside the sandbox if sandboxed execution blocks socket binding):
   ```bash
   node .agents/skills/lan-webgpu-preview-and-deploy/scripts/lan-https-preview.mjs
   ```
   The script automatically:
   - Detects the machine's primary IPv4 LAN interface via `os.networkInterfaces()` (never guess an IP).
   - Generates an ephemeral 1-day self-signed TLS cert inside gitignored `test-results/.lan-certs/` (or `--cert-dir <dir>`) with `subjectAltName=IP:<LAN_IP>,DNS:localhost`, reads the PEM key/cert into memory, and unlinks the files immediately (zero `/tmp` usage).
   - Starts Vite HTTP on `0.0.0.0:3000` and Vite HTTPS on `0.0.0.0:3443`.
2. **Share only local LAN URLs** (never expose external tunnels):
   - Give the user `https://<detected-lan-ip>:3443/` (recommended for WebGPU) and `http://<detected-lan-ip>:3000/`.
   - Remind them to accept the browser's one-time self-signed certificate warning ("Advanced -> Proceed") and press `Cmd + R` after shader edits so Three.js recompiles `MeshBasicNodeMaterial`.
3. **Clean Shutdown**:
   - Terminate the background task cleanly (`manage_task` `kill`); certificates were already unlinked from disk at startup, and verify ports are free with `lsof -i :3000 -i :3443 || true`.

---

## 3. Hardware & Performance Testing Discipline

- **CPU-First Verification on Older Hosts**: On older/integrated GPUs (e.g., 2018 Intel Macs), prefer fast CPU shader verification (`npm test` + `node .agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs`) during tight edit loops instead of spinning up heavy headless WebGPU browser instances.
- **High-DPI Check**: Remember [`src/utils/dpr.ts`](../../../src/utils/dpr.ts) (`getDprBounds` / `calculateTargetDpr` / `isSplitDf64Kernel`, kept strictly separate from [`FractalCanvas.tsx`](../../../src/components/FractalCanvas.tsx)) drives quantized 4-tier Dynamic Resolution Scaling gated on **physical pixels** (`cssPixels * dpr² >= 750k`, stepping interactively down to `0.375×` mobile / `0.5×` desktop in `f32`, `0.25×` mobile / `0.375×` desktop in `df64`, and `0.1875×` mobile `SPLIT` while preserving `2.25×` settled ceilings), with live `DPR` shown in [`DebugPanel`](../../../src/components/DebugPanel.tsx), while `takeWallpaperScreenshot` supersamples offscreen up to `3840px`.
- **Production `dist/` DF64, Precision Audit & Drag-Start Check**: `npm run probe:perf` verifies bundle budgets, `0`-idle GPU/RAF lock, settled & mid-accumulation drag-start GPU latency, Fly-hold FPS/DPR stability, `df64-kernel-badge` + live `dist/` `DF64` (`>= 2800x`) smoke rendering, and a live 6-fractal WebGPU precision audit (`gpuPrecisionAudit` across both `SPLIT`/`FMA` and transcendentals against `evalFractalDE64`, catching `-ffast-math` or `console.warn` WGSL compiler issues).

---

## 4. Pre-Release Checks & Cloudflare Workers Deployment

Static SPA hosting is configured in [`wrangler.jsonc`](../../../wrangler.jsonc) (`"not_found_handling": "single-page-application"`) alongside caching/security rules in [`public/_headers`](../../../public/_headers) (including `no-cache, no-store, must-revalidate` and `Service-Worker-Allowed: /` for `/sw.js`, while `public/sw.js` and `src/utils/pwa.ts` automatically bypass `:3000` and `:3443` dev/LAN ports so HMR never stalls behind stale caches).

Run these steps in order before committing or deploying:

1. **Type check & Test suite**:
   ```bash
   npm run lint && npx vitest run --coverage
   ```
2. **Production build** (stamps SHA-256 `CACHE_VERSION` & bundle URLs into `dist/sw.js`):
   ```bash
   npm run build
   ```
3. **Visual WebGPU UI, Offline PWA, Perf & Catalog Check** (`npm run probe:ui` / `npm run probe:catalog` / `npm run probe:perf` against fresh `dist/`):
   ```bash
   npm run probe:ui -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe
   npm run probe:catalog -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/catalog-probe
   npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json
   ```
4. **Local Workers preview** (optional):
   ```bash
   npm run preview
   ```
5. **Deploy to Cloudflare Workers** (only when explicitly requested by the user):
   ```bash
   npm run deploy
   ```
