/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import {
  REPO_ROOT,
  VIEWPORT_PRESETS,
  isThirdPartyAnalyticsUrl,
  isWebGpuValidationWarning,
  type RuntimeErrorCollector,
  type ViewportPreset,
  waitForFractalSettled,
  withHarnessSession,
} from './lib/agent-harness.js';
import { FRACTAL_NAMES } from '../src/constants/fractals.js';

export interface ByteTotals {
  rawBytes: number;
  gzipBytes: number;
  brotliBytes: number;
}

export interface BundleAssetRecord extends ByteTotals {
  relativePath: string;
}

export interface BundleReport {
  js: ByteTotals;
  css: ByteTotals;
  totalDist: ByteTotals;
  assets: BundleAssetRecord[];
}

export interface DragStartLatency {
  firstPresentMs: number;
  firstGpuDoneMs: number;
}

export interface ScenarioPerfResult {
  key: string;
  viewport: string;
  fractalType: number;
  fractalName: string;
  coldSettleMs: number;
  settledDpr: number;
  idleCanvasPresentsDelta: number;
  idleGpuSubmitsDelta: number;
  idleRafTicksDelta: number;
  dragStartSettled?: DragStartLatency;
  dragStartMidAccum?: DragStartLatency;
  interactive: {
    frames: number;
    canvasPresents: number;
    gpuSubmits: number;
    meanMs: number;
    p50Ms: number;
    p95Ms: number;
    fps: number;
    activeDpr: number;
  };
  reSettledLock: boolean;
  runtimeErrors: number;
}

export interface TransitionPerfResult {
  key: string;
  viewport: string;
  fromFractal: number;
  toFractal: number;
  movingFrames: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  fps: number;
  activeDpr: number;
  settledLock: boolean;
}

export interface FlyHoldPerfResult {
  key: string;
  viewport: string;
  fractalType: number;
  frames: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  fps: number;
  activeDpr: number;
  minDpr: number;
  maxDpr: number;
  dprTransitions: number;
  runtimeErrors: number;
}

export interface Df64SmokeResult {
  fractalType: number;
  zoom: number;
  regime: string;
  settledLock: boolean;
  nonBlackPct: number;
  meanLuma: number;
  runtimeErrors: number;
  passed: boolean;
}

export interface PerfProbeReport {
  generatedAt: string;
  bundle: BundleReport;
  scenarios: ScenarioPerfResult[];
  transitions?: TransitionPerfResult[];
  flyHolds?: FlyHoldPerfResult[];
  df64Smoke?: Df64SmokeResult;
  baselineComparison?: {
    baselinePath: string;
    jsBrotliReductionPct: number;
    passed: boolean;
    failures: string[];
  };
}

interface CliOptions {
  outFile: string;
  baselineFile: string | null;
  port: number;
  skipDistCheck: boolean;
}

const PERF_INIT_SCRIPT = `
(() => {
  if (window.__FD_PERF__) return;
  const stats = {
    rafTicks: 0,
    canvasPresents: 0,
    gpuSubmits: 0,
    lastQueue: null,
    presentWaiters: [],
  };
  window.__FD_PERF__ = stats;

  const origRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = function(cb) {
    return origRaf(function(ts) {
      stats.rafTicks += 1;
      return cb(ts);
    });
  };

  if (typeof GPUCanvasContext !== 'undefined' && GPUCanvasContext.prototype.getCurrentTexture) {
    const origGetCurrentTexture = GPUCanvasContext.prototype.getCurrentTexture;
    GPUCanvasContext.prototype.getCurrentTexture = function() {
      stats.canvasPresents += 1;
      const now = performance.now();
      if (stats.presentWaiters.length > 0) {
        const waiters = stats.presentWaiters.splice(0, stats.presentWaiters.length);
        for (const fn of waiters) fn(now);
      }
      return origGetCurrentTexture.apply(this, arguments);
    };
  }

  if (typeof GPUQueue !== 'undefined' && GPUQueue.prototype.submit) {
    const origSubmit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function() {
      stats.gpuSubmits += 1;
      stats.lastQueue = this;
      return origSubmit.apply(this, arguments);
    };
  }
})();
`;

function printHelp(): void {
  console.log(`
Fractal Diver Bundle & WebGPU Performance Probe

Usage:
  npm run probe:perf -- [options]

Options:
  --out <path>        Output JSON report path (Default: test-results/perf-probe/perf-report.json)
  --baseline <path>   Compare against an earlier perf JSON baseline and assert no regression
  --port <number>     Base local preview port (Default: 4185)
  --skip-dist-check   Skip dist/ freshness check
  --help              Show this help text
`);
}

function parseArgs(argv: string[]): CliOptions {
  let outFile = path.join(REPO_ROOT, 'test-results', 'perf-probe', 'perf-report.json');
  let baselineFile: string | null = null;
  let port = 4185;
  let skipDistCheck = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--out') {
      outFile = path.resolve(argv[++i] ?? outFile);
    } else if (arg === '--baseline') {
      const val = argv[++i];
      if (!val) throw new Error('--baseline requires a file path.');
      baselineFile = path.resolve(val);
    } else if (arg === '--port') {
      port = Number(argv[++i] ?? '4185');
    } else if (arg === '--skip-dist-check') {
      skipDistCheck = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return { outFile, baselineFile, port, skipDistCheck };
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export function measureDistBundle(repoRoot = REPO_ROOT): BundleReport {
  const distDir = path.join(repoRoot, 'dist');
  const files = walkFiles(distDir).sort();

  const js: ByteTotals = { rawBytes: 0, gzipBytes: 0, brotliBytes: 0 };
  const css: ByteTotals = { rawBytes: 0, gzipBytes: 0, brotliBytes: 0 };
  const totalDist: ByteTotals = { rawBytes: 0, gzipBytes: 0, brotliBytes: 0 };
  const assets: BundleAssetRecord[] = [];

  for (const filePath of files) {
    const buf = fs.readFileSync(filePath);
    const rawBytes = buf.length;
    const gzipBytes = gzipSync(buf, { level: 9 }).length;
    const brotliBytes = brotliCompressSync(buf).length;
    const rel = path.relative(distDir, filePath).split(path.sep).join('/');

    totalDist.rawBytes += rawBytes;
    totalDist.gzipBytes += gzipBytes;
    totalDist.brotliBytes += brotliBytes;

    if (rel.startsWith('assets/') && rel.endsWith('.js')) {
      js.rawBytes += rawBytes;
      js.gzipBytes += gzipBytes;
      js.brotliBytes += brotliBytes;
      assets.push({ relativePath: rel, rawBytes, gzipBytes, brotliBytes });
    } else if (rel.startsWith('assets/') && rel.endsWith('.css')) {
      css.rawBytes += rawBytes;
      css.gzipBytes += gzipBytes;
      css.brotliBytes += brotliBytes;
      assets.push({ relativePath: rel, rawBytes, gzipBytes, brotliBytes });
    }
  }

  return { js, css, totalDist, assets };
}

async function openPerfPage(
  browser: Parameters<Parameters<typeof withHarnessSession>[1]>[0]['browser'],
  preset: ViewportPreset,
  url: string,
): Promise<{
  close: () => Promise<void>;
  page: Page;
  errors: RuntimeErrorCollector;
}> {
  const context = await browser.newContext({
    viewport: { width: preset.width, height: preset.height },
    deviceScaleFactor: preset.deviceScaleFactor,
    isMobile: preset.isMobile,
    hasTouch: preset.hasTouch,
  });
  await context.addInitScript(
    'globalThis.__name = globalThis.__name || function(target) { return target; };',
  );
  await context.addInitScript(PERF_INIT_SCRIPT);

  const page = await context.newPage();
  const errors: RuntimeErrorCollector = {
    pageErrors: [],
    consoleErrors: [],
    failedRequests: [],
  };
  page.on('pageerror', (err) => errors.pageErrors.push(err.message));
  page.on('console', (msg) => {
    const type = msg.type();
    if (type !== 'error' && type !== 'warning') return;
    const text = msg.text();
    const locUrl = msg.location()?.url ?? '';
    if (
      isThirdPartyAnalyticsUrl(locUrl) ||
      isThirdPartyAnalyticsUrl(text) ||
      text.includes('ERR_NAME_NOT_RESOLVED')
    ) {
      return;
    }
    if (type === 'error') {
      errors.consoleErrors.push(text);
    } else if (isWebGpuValidationWarning(text)) {
      errors.consoleErrors.push(`[webgpu-warn] ${text}`);
    }
  });
  page.on('requestfailed', (req) => {
    const reqUrl = req.url();
    if (!isThirdPartyAnalyticsUrl(reqUrl)) {
      errors.failedRequests.push(`${req.method()} ${reqUrl}`);
    }
  });

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __FRACTAL_DIVER_DEBUG__?: { getState?: () => unknown } };
      return Boolean(w.__FRACTAL_DIVER_DEBUG__ && document.querySelector('canvas'));
    },
    undefined,
    { timeout: 15000 },
  );

  return {
    close: async () => {
      await context.close();
    },
    page,
    errors,
  };
}

async function measureDragStartLatency(
  page: Page,
  mode: 'settled' | 'mid-accum',
): Promise<DragStartLatency> {
  if (mode === 'mid-accum') {
    // Nudge the view slightly and wait until offscreen settled accumulation starts
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return;
      const r = canvas.getBoundingClientRect();
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 0, buttons: 1, bubbles: true }));
      canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: cx + 10, clientY: cy + 6, buttons: 1, bubbles: true }));
      canvas.dispatchEvent(new MouseEvent('mouseup', { clientX: cx + 10, clientY: cy + 6, button: 0, bubbles: true }));
    });
    // Allow camera smoothing to enter settled accumulation (first slices in-flight)
    await page
      .waitForFunction(
        () => {
          const dbg = (window as unknown as {
            __FRACTAL_DIVER_DEBUG__?: {
              getState: () => { isSettledQualityLocked: boolean; settleTime: number };
            };
          }).__FRACTAL_DIVER_DEBUG__;
          const st = dbg?.getState();
          return Boolean(st && !st.isSettledQualityLocked && st.settleTime >= 0.2);
        },
        undefined,
        { timeout: 1500 },
      )
      .catch(() => {});
    await page.waitForTimeout(45);
  }

  const timing = await page.evaluate(
    () =>
      new Promise<DragStartLatency>((resolve, reject) => {
        const canvas = document.querySelector('canvas');
        const w = window as unknown as {
          __FD_PERF__: {
            lastQueue: { onSubmittedWorkDone?: () => Promise<void> } | null;
            presentWaiters: Array<(ts: number) => void>;
          };
        };
        if (!canvas || !w.__FD_PERF__) {
          reject(new Error('Missing canvas or __FD_PERF__ for drag-start probe'));
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const t0 = performance.now();
        let resolved = false;
        const finish = (firstPresentMs: number, firstGpuDoneMs: number) => {
          if (resolved) return;
          resolved = true;
          canvas.dispatchEvent(
            new MouseEvent('mouseup', { clientX: cx + 20, clientY: cy + 12, button: 0, bubbles: true }),
          );
          resolve({
            firstPresentMs: Number(firstPresentMs.toFixed(1)),
            firstGpuDoneMs: Number(firstGpuDoneMs.toFixed(1)),
          });
        };

        const timer = window.setTimeout(() => {
          const elapsed = performance.now() - t0;
          finish(elapsed, elapsed);
        }, 1500);

        w.__FD_PERF__.presentWaiters.push((presentTs: number) => {
          const firstPresentMs = Math.max(0, presentTs - t0);
          const q = w.__FD_PERF__.lastQueue;
          if (q && typeof q.onSubmittedWorkDone === 'function') {
            q.onSubmittedWorkDone()
              .then(() => {
                window.clearTimeout(timer);
                finish(firstPresentMs, Math.max(firstPresentMs, performance.now() - t0));
              })
              .catch(() => {
                window.clearTimeout(timer);
                finish(firstPresentMs, Math.max(firstPresentMs, performance.now() - t0));
              });
          } else {
            window.clearTimeout(timer);
            finish(firstPresentMs, firstPresentMs);
          }
        });

        canvas.dispatchEvent(
          new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 0, buttons: 1, bubbles: true }),
        );
        canvas.dispatchEvent(
          new MouseEvent('mousemove', { clientX: cx + 20, clientY: cy + 12, buttons: 1, bubbles: true }),
        );
      }),
  );

  return timing;
}

async function runFlyHoldBenchmark(
  page: Page,
  errors: RuntimeErrorCollector,
  preset: ViewportPreset,
  fractalType: number,
): Promise<FlyHoldPerfResult> {
  await page.evaluate((targetType) => {
    const dbg = (window as unknown as {
      __FRACTAL_DIVER_DEBUG__: { resetView: (t?: number) => void };
    }).__FRACTAL_DIVER_DEBUG__;
    dbg.resetView(targetType);
  }, fractalType);
  await waitForFractalSettled(page);

  const flyModeBtn = page.getByTestId('fly-mode-btn');
  const pressed = await flyModeBtn.getAttribute('aria-pressed');
  if (pressed !== 'true') {
    await flyModeBtn.click();
    await page.getByTestId('fly-forward-btn').waitFor({ state: 'visible', timeout: 5000 });
  }
  await waitForFractalSettled(page);

  const stats = await page.evaluate(
    () =>
      new Promise<{
        frames: number;
        meanMs: number;
        p50Ms: number;
        p95Ms: number;
        fps: number;
        activeDpr: number;
        minDpr: number;
        maxDpr: number;
        dprTransitions: number;
      }>((resolve, reject) => {
        const btn = document.querySelector<HTMLElement>('[data-testid="fly-forward-btn"]');
        const dbg = (window as unknown as {
          __FRACTAL_DIVER_DEBUG__: { getState: () => { dpr: number } };
        }).__FRACTAL_DIVER_DEBUG__;
        if (!btn || !dbg) {
          reject(new Error('Missing fly-forward-btn or debug bridge for Fly hold benchmark'));
          return;
        }

        const r = btn.getBoundingClientRect();
        btn.dispatchEvent(
          new PointerEvent('pointerdown', {
            clientX: r.left + r.width * 0.5,
            clientY: r.top + r.height * 0.5,
            pointerId: 1,
            pointerType: 'touch',
            button: 0,
            buttons: 1,
            bubbles: true,
          }),
        );

        let frameIdx = 0;
        let prevTs = 0;
        let dprSum = 0;
        let minDpr = Infinity;
        let maxDpr = 0;
        let lastDpr = -1;
        let dprTransitions = 0;
        const deltas: number[] = [];
        const warmupFrames = 20;
        const measuredFrames = 45;

        const tick = (ts: number) => {
          frameIdx += 1;
          if (frameIdx === warmupFrames) {
            prevTs = ts;
            lastDpr = Number(dbg.getState().dpr ?? 1);
          } else if (frameIdx > warmupFrames) {
            deltas.push(ts - prevTs);
            prevTs = ts;
            const dpr = Number(dbg.getState().dpr ?? 1);
            dprSum += dpr;
            if (dpr < minDpr) minDpr = dpr;
            if (dpr > maxDpr) maxDpr = dpr;
            if (lastDpr > 0 && Math.abs(dpr - lastDpr) > 0.01) {
              dprTransitions += 1;
            }
            lastDpr = dpr;
          }

          if (frameIdx < warmupFrames + measuredFrames) {
            window.requestAnimationFrame(tick);
            return;
          }

          window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true }));
          const sorted = [...deltas].sort((a, b) => a - b);
          const meanMs = deltas.reduce((acc, v) => acc + v, 0) / Math.max(1, deltas.length);
          const p50Ms = sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0;
          const p95Ms = sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0;
          resolve({
            frames: deltas.length,
            meanMs: Number(meanMs.toFixed(2)),
            p50Ms: Number(p50Ms.toFixed(2)),
            p95Ms: Number(p95Ms.toFixed(2)),
            fps: meanMs > 0 ? Number((1000 / meanMs).toFixed(1)) : 0,
            activeDpr: deltas.length > 0 ? Number((dprSum / deltas.length).toFixed(2)) : 1,
            minDpr: Number.isFinite(minDpr) ? Number(minDpr.toFixed(2)) : 1,
            maxDpr: maxDpr > 0 ? Number(maxDpr.toFixed(2)) : 1,
            dprTransitions,
          });
        };
        window.requestAnimationFrame(tick);
      }),
  );

  // Restore Inspect mode cleanly
  const stillPressed = await flyModeBtn.getAttribute('aria-pressed');
  if (stillPressed === 'true') {
    await flyModeBtn.click();
  }
  await waitForFractalSettled(page);

  const runtimeErrors =
    errors.pageErrors.length + errors.consoleErrors.length + errors.failedRequests.length;
  errors.pageErrors.length = 0;
  errors.consoleErrors.length = 0;
  errors.failedRequests.length = 0;

  return {
    key: `${preset.name}:fly-hold-fractal-${fractalType}`,
    viewport: preset.name,
    fractalType,
    ...stats,
    runtimeErrors,
  };
}

async function runDf64SmokeCheck(
  page: Page,
  errors: RuntimeErrorCollector,
): Promise<Df64SmokeResult> {
  await page.evaluate(() => {
    const dbg = (window as unknown as {
      __FRACTAL_DIVER_DEBUG__: {
        resetView: (t?: number) => void;
        setPanels: (p: { debugExpanded?: boolean }) => void;
      };
    }).__FRACTAL_DIVER_DEBUG__;
    dbg.resetView(0);
    dbg.setPanels({ debugExpanded: true });
  });
  await waitForFractalSettled(page);

  // Zoom straight onto Mandelbulb front surface past the 2400x DF64 precision threshold
  for (let i = 0; i < 65; i++) {
    const z = await page.evaluate(
      () =>
        (
          window as unknown as {
            __FRACTAL_DIVER_DEBUG__: { getState: () => { view?: { zoom?: number } } };
          }
        ).__FRACTAL_DIVER_DEBUG__.getState().view?.zoom ?? 1,
    );
    if (z >= 2800) break;
    await page.evaluate(() => {
      const main = document.querySelector('[data-testid="app-container"]');
      if (!main) return;
      const r = main.getBoundingClientRect();
      main.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: -240,
          clientX: r.left + r.width * 0.5,
          clientY: r.top + r.height * 0.5,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await page.waitForTimeout(35);
  }
  await waitForFractalSettled(page, { timeoutMs: 20000 });

  const state = await page.evaluate(() => {
    const dbg = (window as unknown as {
      __FRACTAL_DIVER_DEBUG__: {
        getState: () => { isSettledQualityLocked: boolean; view?: { zoom?: number } };
      };
    }).__FRACTAL_DIVER_DEBUG__;
    const st = dbg.getState();
    const regime =
      document.querySelector('[data-testid="debug-panel"] .fd-accent-pill')?.textContent?.trim() ??
      'UNKNOWN';
    return {
      zoom: Number((st.view?.zoom ?? 0).toFixed(1)),
      settledLock: Boolean(st.isSettledQualityLocked),
      regime,
    };
  });

  const pngBuf = await page.screenshot({ type: 'png' });
  const pixelStats = await page.evaluate(async (dataUrl) => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement('canvas');
    const w = 240;
    const h = 150;
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return { meanLuma: 0, nonBlackPct: 0 };
    ctx.drawImage(img, img.width * 0.2, img.height * 0.2, img.width * 0.6, img.height * 0.6, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    let sumLuma = 0;
    let nonBlack = 0;
    const total = w * h;
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      sumLuma += luma;
      if (luma > 8) nonBlack += 1;
    }
    return {
      meanLuma: Number((sumLuma / total).toFixed(1)),
      nonBlackPct: Number(((nonBlack / total) * 100).toFixed(1)),
    };
  }, `data:image/png;base64,${pngBuf.toString('base64')}`);

  await page.evaluate(() => {
    const dbg = (window as unknown as {
      __FRACTAL_DIVER_DEBUG__: { setPanels: (p: { debugExpanded?: boolean }) => void };
    }).__FRACTAL_DIVER_DEBUG__;
    dbg.setPanels({ debugExpanded: false });
  });

  const runtimeErrors =
    errors.pageErrors.length + errors.consoleErrors.length + errors.failedRequests.length;
  errors.pageErrors.length = 0;
  errors.consoleErrors.length = 0;
  errors.failedRequests.length = 0;

  const passed =
    runtimeErrors === 0 &&
    state.settledLock &&
    state.regime === 'DF64' &&
    pixelStats.nonBlackPct >= 5;

  return {
    fractalType: 0,
    zoom: state.zoom,
    regime: state.regime,
    settledLock: state.settledLock,
    nonBlackPct: pixelStats.nonBlackPct,
    meanLuma: pixelStats.meanLuma,
    runtimeErrors,
    passed,
  };
}

async function runScenarioBenchmark(
  page: Page,
  errors: RuntimeErrorCollector,
  preset: ViewportPreset,
  fractalType: number,
  isFirstOnPage: boolean,
): Promise<ScenarioPerfResult> {
  const startMs = Date.now();
  if (!isFirstOnPage) {
    await page.evaluate((targetType) => {
      const dbg = (window as unknown as {
        __FRACTAL_DIVER_DEBUG__: { resetView: (t?: number) => void };
      }).__FRACTAL_DIVER_DEBUG__;
      dbg.resetView(targetType);
    }, fractalType);
  }

  const settledState = await waitForFractalSettled(page);
  const coldSettleMs = Date.now() - startMs;

  // Allow any 150ms DPR step-up repaint frame to finish cleanly, then verify 500ms of zero idle GPU/RAF work.
  await page.waitForTimeout(100);
  const idleBefore = await page.evaluate(() => {
    const w = window as unknown as {
      __FD_PERF__: { rafTicks: number; canvasPresents: number; gpuSubmits: number };
    };
    return { ...w.__FD_PERF__ };
  });
  await page.waitForTimeout(500);
  const idleAfter = await page.evaluate(() => {
    const w = window as unknown as {
      __FD_PERF__: { rafTicks: number; canvasPresents: number; gpuSubmits: number };
    };
    return { ...w.__FD_PERF__ };
  });

  const idleCanvasPresentsDelta = idleAfter.canvasPresents - idleBefore.canvasPresents;
  const idleGpuSubmitsDelta = idleAfter.gpuSubmits - idleBefore.gpuSubmits;
  const idleRafTicksDelta = idleAfter.rafTicks - idleBefore.rafTicks;

  // Measure settled -> interactive and mid-accumulation -> interactive drag-start latency
  const dragStartSettled = await measureDragStartLatency(page, 'settled');
  await waitForFractalSettled(page);
  const dragStartMidAccum = await measureDragStartLatency(page, 'mid-accum');
  await waitForFractalSettled(page);

  // Drive a deterministic 60-step orbit + wheel-zoom trajectory inside page.evaluate (zero CDP jitter).
  const interactive = await page.evaluate(
    () =>
      new Promise<{
        frames: number;
        canvasPresents: number;
        gpuSubmits: number;
        meanMs: number;
        p50Ms: number;
        p95Ms: number;
        fps: number;
        activeDpr: number;
      }>((resolve, reject) => {
        const canvas = document.querySelector('canvas');
        const main = document.querySelector('[data-testid="app-container"]');
        const w = window as unknown as {
          __FD_PERF__: { canvasPresents: number; gpuSubmits: number };
          __FRACTAL_DIVER_DEBUG__: { getState: () => { dpr: number } };
        };
        if (!canvas || !main) {
          reject(new Error('Missing canvas or app-container for interactive benchmark'));
          return;
        }

        const rect = canvas.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;

        canvas.dispatchEvent(
          new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 0, bubbles: true }),
        );

        let frameIdx = 0;
        let lastInputTs = 0;
        let prevRafTs = 0;
        let startPresents = 0;
        let startSubmits = 0;
        let dprSum = 0;
        const deltas: number[] = [];
        const warmupFrames = 35;
        const measuredFrames = 60;

        const tick = (ts: number) => {
          frameIdx += 1;
          if (ts - lastInputTs >= 17) {
            lastInputTs = ts;
            const angle = frameIdx * 0.12;
            const x = cx + Math.sin(angle) * 90;
            const y = cy + Math.cos(frameIdx * 0.09) * 55;
            canvas.dispatchEvent(
              new MouseEvent('mousemove', { clientX: x, clientY: y, buttons: 1, bubbles: true }),
            );
            if (frameIdx > warmupFrames && (frameIdx - warmupFrames) % 10 === 0) {
              main.dispatchEvent(
                new WheelEvent('wheel', {
                  deltaY: frameIdx - warmupFrames < measuredFrames / 2 ? -120 : 120,
                  bubbles: true,
                  cancelable: true,
                }),
              );
            }
          }

          if (frameIdx === warmupFrames) {
            prevRafTs = ts;
            startPresents = w.__FD_PERF__.canvasPresents;
            startSubmits = w.__FD_PERF__.gpuSubmits;
          } else if (frameIdx > warmupFrames) {
            deltas.push(ts - prevRafTs);
            prevRafTs = ts;
            dprSum += Number(w.__FRACTAL_DIVER_DEBUG__.getState().dpr ?? 1);
          }

          if (frameIdx < warmupFrames + measuredFrames) {
            window.requestAnimationFrame(tick);
            return;
          }

          canvas.dispatchEvent(
            new MouseEvent('mouseup', { clientX: cx, clientY: cy, button: 0, bubbles: true }),
          );

          const sorted = [...deltas].sort((a, b) => a - b);
          const meanMs =
            deltas.length > 0 ? deltas.reduce((acc, v) => acc + v, 0) / deltas.length : 0;
          const p50Ms = sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0;
          const p95Ms = sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0;
          resolve({
            frames: deltas.length,
            canvasPresents: w.__FD_PERF__.canvasPresents - startPresents,
            gpuSubmits: w.__FD_PERF__.gpuSubmits - startSubmits,
            meanMs: Number(meanMs.toFixed(2)),
            p50Ms: Number(p50Ms.toFixed(2)),
            p95Ms: Number(p95Ms.toFixed(2)),
            fps: meanMs > 0 ? Number((1000 / meanMs).toFixed(1)) : 0,
            activeDpr: deltas.length > 0 ? Number((dprSum / deltas.length).toFixed(2)) : 1,
          });
        };

        window.requestAnimationFrame(tick);
      }),
  );

  const reSettled = await waitForFractalSettled(page);
  const runtimeErrors =
    errors.pageErrors.length + errors.consoleErrors.length + errors.failedRequests.length;
  errors.pageErrors.length = 0;
  errors.consoleErrors.length = 0;
  errors.failedRequests.length = 0;

  return {
    key: `${preset.name}:fractal-${fractalType}`,
    viewport: preset.name,
    fractalType,
    fractalName: FRACTAL_NAMES[fractalType.toString()] ?? `Fractal ${fractalType}`,
    coldSettleMs,
    settledDpr: Number(settledState.dpr ?? 1),
    idleCanvasPresentsDelta,
    idleGpuSubmitsDelta,
    idleRafTicksDelta,
    dragStartSettled,
    dragStartMidAccum,
    interactive,
    reSettledLock: Boolean(reSettled.isSettledQualityLocked),
    runtimeErrors,
  };
}

function formatKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

async function runTransitionBenchmark(
  page: Page,
  preset: ViewportPreset,
): Promise<TransitionPerfResult> {
  await page.evaluate(() => {
    const dbg = (window as unknown as {
      __FRACTAL_DIVER_DEBUG__: { resetView: (t?: number) => void };
    }).__FRACTAL_DIVER_DEBUG__;
    dbg.resetView(0);
  });
  await waitForFractalSettled(page);

  await page.getByRole('combobox').click();
  await page.getByRole('option', { name: /Mandelbox/i }).waitFor({ state: 'visible', timeout: 5000 });

  return await page.evaluate((vpName) => {
    return new Promise<TransitionPerfResult>((resolve, reject) => {
      const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((el) =>
        /Mandelbox/i.test(el.textContent || ''),
      );
      const dbg = (window as unknown as {
        __FRACTAL_DIVER_DEBUG__: {
          getState: () => { isSettledQualityLocked: boolean; settleTime: number; dpr: number };
        };
      }).__FRACTAL_DIVER_DEBUG__;

      if (!option || !dbg) {
        reject(new Error('Missing Mandelbox option or debug bridge for transition benchmark'));
        return;
      }

      const movingDeltas: number[] = [];
      let dprSum = 0;
      let prevTs: number | null = null;
      const startedAt = performance.now();

      option.click();

      const step = (ts: number) => {
        const state = dbg.getState();
        if (prevTs !== null && state.settleTime === 0 && !state.isSettledQualityLocked) {
          movingDeltas.push(ts - prevTs);
          dprSum += Number(state.dpr ?? 1);
        }
        prevTs = ts;

        if ((state.isSettledQualityLocked && state.settleTime >= 0.99) || ts - startedAt > 12000) {
          const sorted = [...movingDeltas].sort((a, b) => a - b);
          const meanMs =
            movingDeltas.length > 0
              ? movingDeltas.reduce((acc, v) => acc + v, 0) / movingDeltas.length
              : 0;
          const p50Ms = sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0;
          const p95Ms = sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0;
          resolve({
            key: `${vpName}:transition-0-to-4`,
            viewport: vpName,
            fromFractal: 0,
            toFractal: 4,
            movingFrames: movingDeltas.length,
            meanMs: Number(meanMs.toFixed(2)),
            p50Ms: Number(p50Ms.toFixed(2)),
            p95Ms: Number(p95Ms.toFixed(2)),
            fps: meanMs > 0 ? Number((1000 / meanMs).toFixed(1)) : 0,
            activeDpr:
              movingDeltas.length > 0 ? Number((dprSum / movingDeltas.length).toFixed(2)) : 1,
            settledLock: Boolean(state.isSettledQualityLocked),
          });
          return;
        }

        window.requestAnimationFrame(step);
      };

      window.requestAnimationFrame(step);
    });
  }, preset.name);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const bundle = measureDistBundle(REPO_ROOT);
  const scenarios: ScenarioPerfResult[] = [];
  const transitions: TransitionPerfResult[] = [];
  const flyHolds: FlyHoldPerfResult[] = [];
  let df64Smoke: Df64SmokeResult | undefined;

  await withHarnessSession(
    { port: opts.port, skipDistCheck: opts.skipDistCheck },
    async ({ server, browser }) => {
      const presets = [VIEWPORT_PRESETS.desktop, VIEWPORT_PRESETS.mobile];
      const fractals = [0, 4];

      for (const preset of presets) {
        const session = await openPerfPage(browser, preset, server.url);
        try {
          for (let i = 0; i < fractals.length; i++) {
            const result = await runScenarioBenchmark(
              session.page,
              session.errors,
              preset,
              fractals[i],
              i === 0,
            );
            scenarios.push(result);
            console.log(
              `[perf-probe] ${result.key}: coldSettle=${result.coldSettleMs}ms, idle(presents=${result.idleCanvasPresentsDelta}, gpu=${result.idleGpuSubmitsDelta}, raf=${result.idleRafTicksDelta}), dragStart(set=${result.dragStartSettled?.firstGpuDoneMs ?? 0}ms, mid=${result.dragStartMidAccum?.firstGpuDoneMs ?? 0}ms), interactive(p50=${result.interactive.p50Ms}ms, p95=${result.interactive.p95Ms}ms, ${result.interactive.fps}fps, dpr=${result.interactive.activeDpr})`,
            );
          }

          const trans = await runTransitionBenchmark(session.page, preset);
          transitions.push(trans);
          console.log(
            `[perf-probe] ${trans.key}: movingFrames=${trans.movingFrames}, mean=${trans.meanMs}ms (p50=${trans.p50Ms}ms, p95=${trans.p95Ms}ms, ${trans.fps}fps, dpr=${trans.activeDpr}, settled=${trans.settledLock})`,
          );

          const flyHold = await runFlyHoldBenchmark(session.page, session.errors, preset, 4);
          flyHolds.push(flyHold);
          console.log(
            `[perf-probe] ${flyHold.key}: mean=${flyHold.meanMs}ms (p50=${flyHold.p50Ms}ms, p95=${flyHold.p95Ms}ms, ${flyHold.fps}fps, dpr=${flyHold.minDpr}..${flyHold.maxDpr}, trans=${flyHold.dprTransitions}, errs=${flyHold.runtimeErrors})`,
          );

          if (preset.name === 'desktop') {
            df64Smoke = await runDf64SmokeCheck(session.page, session.errors);
            console.log(
              `[perf-probe] desktop:df64-smoke: zoom=${df64Smoke.zoom}x, regime=${df64Smoke.regime}, locked=${df64Smoke.settledLock}, nonBlack=${df64Smoke.nonBlackPct}%, meanLuma=${df64Smoke.meanLuma}, errs=${df64Smoke.runtimeErrors}, passed=${df64Smoke.passed}`,
            );
          }
        } finally {
          await session.close();
        }
      }
    },
  );

  let baselineComparison: PerfProbeReport['baselineComparison'];
  let failed = false;

  for (const s of scenarios) {
    if (s.idleCanvasPresentsDelta !== 0 || s.idleGpuSubmitsDelta !== 0) {
      console.error(
        `[perf-probe] FAIL idle GPU activity detected on ${s.key}: presents=${s.idleCanvasPresentsDelta}, submits=${s.idleGpuSubmitsDelta}`,
      );
      failed = true;
    }
    if (!s.reSettledLock || s.runtimeErrors > 0) {
      console.error(
        `[perf-probe] FAIL scenario health on ${s.key}: reSettledLock=${s.reSettledLock}, runtimeErrors=${s.runtimeErrors}`,
      );
      failed = true;
    }
    if ((s.dragStartMidAccum?.firstGpuDoneMs ?? 0) > 180) {
      console.error(
        `[perf-probe] FAIL mid-accumulation drag-start stall on ${s.key}: firstGpuDoneMs=${s.dragStartMidAccum?.firstGpuDoneMs}ms (> 180ms)`,
      );
      failed = true;
    }
  }

  for (const t of transitions) {
    if (!t.settledLock || t.movingFrames === 0 || t.meanMs > 48.0) {
      console.error(
        `[perf-probe] FAIL smooth transition on ${t.key}: movingFrames=${t.movingFrames}, meanMs=${t.meanMs}, settledLock=${t.settledLock}`,
      );
      failed = true;
    }
  }

  for (const f of flyHolds) {
    if (f.frames === 0 || f.runtimeErrors > 0) {
      console.error(
        `[perf-probe] FAIL Fly hold health on ${f.key}: frames=${f.frames}, runtimeErrors=${f.runtimeErrors}`,
      );
      failed = true;
    }
  }

  if (df64Smoke && !df64Smoke.passed) {
    console.error(
      `[perf-probe] FAIL production DF64 smoke: regime=${df64Smoke.regime}, locked=${df64Smoke.settledLock}, nonBlack=${df64Smoke.nonBlackPct}%, runtimeErrors=${df64Smoke.runtimeErrors}`,
    );
    failed = true;
  }

  if (opts.baselineFile) {
    const baseline = JSON.parse(fs.readFileSync(opts.baselineFile, 'utf8')) as PerfProbeReport;
    const failures: string[] = [];

    if (bundle.js.rawBytes >= 1500 * 1024) {
      failures.push(`dist/assets/*.js raw size ${formatKiB(bundle.js.rawBytes)} exceeds 1500 KiB sanity cap.`);
    } else if (bundle.js.rawBytes >= 1200 * 1024) {
      console.warn(
        `[perf-probe] NOTE: dist/assets/*.js raw size ${formatKiB(bundle.js.rawBytes)} is above the 1200 KiB soft sizing guideline.`,
      );
    }
    if (bundle.css.rawBytes >= 48 * 1024) {
      failures.push(`dist/assets/*.css raw size ${formatKiB(bundle.css.rawBytes)} exceeds 48 KiB sanity cap.`);
    }
    if (bundle.js.brotliBytes > baseline.bundle.js.brotliBytes * 1.1) {
      failures.push(
        `JS Brotli ${formatKiB(bundle.js.brotliBytes)} regressed >10% vs ${formatKiB(baseline.bundle.js.brotliBytes)}.`,
      );
    }

    for (const s of scenarios) {
      if (s.idleRafTicksDelta !== 0) {
        failures.push(`Post-lock idle RAF ticks on ${s.key}: ${s.idleRafTicksDelta} (expected 0).`);
      }
      const prev = baseline.scenarios.find((b) => b.key === s.key);
      if (prev) {
        const meanCeiling = Math.max(36.0, prev.interactive.meanMs * 1.25 + 4.0);
        const p95Ceiling = Math.max(52.0, prev.interactive.p95Ms * 1.35 + 8.0);
        if (s.interactive.meanMs > meanCeiling) {
          failures.push(
            `${s.key} interactive mean ${s.interactive.meanMs}ms exceeded ceiling ${meanCeiling.toFixed(1)}ms (baseline ${prev.interactive.meanMs}ms).`,
          );
        }
        if (s.interactive.p95Ms > p95Ceiling) {
          failures.push(
            `${s.key} interactive p95 ${s.interactive.p95Ms}ms exceeded ceiling ${p95Ceiling.toFixed(1)}ms (baseline ${prev.interactive.p95Ms}ms).`,
          );
        }
        if (prev.dragStartSettled && s.dragStartSettled) {
          const dragCeiling = Math.max(85.0, prev.dragStartSettled.firstGpuDoneMs * 1.35 + 15.0);
          if (s.dragStartSettled.firstGpuDoneMs > dragCeiling) {
            failures.push(
              `${s.key} settled drag-start ${s.dragStartSettled.firstGpuDoneMs}ms exceeded ceiling ${dragCeiling.toFixed(1)}ms (baseline ${prev.dragStartSettled.firstGpuDoneMs}ms).`,
            );
          }
        }
        if (prev.dragStartMidAccum && s.dragStartMidAccum) {
          const midCeiling = Math.max(110.0, prev.dragStartMidAccum.firstGpuDoneMs * 1.35 + 20.0);
          if (s.dragStartMidAccum.firstGpuDoneMs > midCeiling) {
            failures.push(
              `${s.key} mid-accum drag-start ${s.dragStartMidAccum.firstGpuDoneMs}ms exceeded ceiling ${midCeiling.toFixed(1)}ms (baseline ${prev.dragStartMidAccum.firstGpuDoneMs}ms).`,
            );
          }
        }
      }
    }

    for (const f of flyHolds) {
      const prev = baseline.flyHolds?.find((b) => b.key === f.key);
      if (prev) {
        const meanCeiling = Math.max(36.0, prev.meanMs * 1.25 + 6.0);
        if (f.meanMs > meanCeiling) {
          failures.push(
            `${f.key} Fly hold mean ${f.meanMs}ms exceeded ceiling ${meanCeiling.toFixed(1)}ms (baseline ${prev.meanMs}ms).`,
          );
        }
      }
    }

    const jsBrotliReductionPct =
      baseline.bundle.js.brotliBytes > 0
        ? Number(
            (
              ((baseline.bundle.js.brotliBytes - bundle.js.brotliBytes) /
                baseline.bundle.js.brotliBytes) *
              100
            ).toFixed(1),
          )
        : 0;

    baselineComparison = {
      baselinePath: path.relative(REPO_ROOT, opts.baselineFile),
      jsBrotliReductionPct,
      passed: failures.length === 0,
      failures,
    };

    if (failures.length > 0) {
      failed = true;
      for (const f of failures) console.error(`[perf-probe] REGRESSION: ${f}`);
    } else {
      console.log(
        `[perf-probe] PASS baseline check: JS Brotli reduced by ${jsBrotliReductionPct}% (${formatKiB(baseline.bundle.js.brotliBytes)} -> ${formatKiB(bundle.js.brotliBytes)}), 0 idle GPU/RAF frames, drag-start/Fly/DF64 & interactive latency within budget.`,
      );
    }
  }

  fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
  const report: PerfProbeReport = {
    generatedAt: new Date().toISOString(),
    bundle,
    scenarios,
    transitions,
    flyHolds,
    ...(df64Smoke ? { df64Smoke } : {}),
    ...(baselineComparison ? { baselineComparison } : {}),
  };
  fs.writeFileSync(opts.outFile, JSON.stringify(report, null, 2));
  console.log(
    `[perf-probe] Bundle: JS=${formatKiB(bundle.js.rawBytes)} (${formatKiB(bundle.js.brotliBytes)} br), CSS=${formatKiB(bundle.css.rawBytes)} (${formatKiB(bundle.css.brotliBytes)} br), Total=${formatKiB(bundle.totalDist.rawBytes)}`,
  );
  console.log(`[perf-probe] Wrote report -> ${opts.outFile}`);

  if (failed) process.exitCode = 1;
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error('[perf-probe] fatal:', err);
    process.exit(1);
  });
}
