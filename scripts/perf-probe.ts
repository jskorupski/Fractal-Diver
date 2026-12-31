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
  attachRuntimeErrorCollector,
  drainRuntimeErrorCount,
  getDebugState,
  measurePngPixelStats,
  resetDebugView,
  setDebugPanels,
  type RuntimeErrorCollector,
  type ViewportPreset,
  waitForFractalAppReady,
  waitForFractalSettled,
  withHarnessSession,
} from './lib/agent-harness.js';
import { FRACTAL_NAMES } from '../src/constants/fractals.js';
import { splitVec3To3Limbs } from '../src/math/precision.js';
import { evalFractalDE64 } from '../src/utils/cpuFractalDE.js';
import { WGSL_SHARED_CONSTANTS } from '../src/shaders/math/shared.js';
import { buildDf64Helpers } from '../src/shaders/math/df64.js';
import { WGSL_TF72_HELPERS } from '../src/shaders/math/tf72.js';
import { MANDELBULB_SHADER } from '../src/shaders/fractals/mandelbulb.js';
import { MENGER_SHADER } from '../src/shaders/fractals/menger.js';
import { JULIA_SHADER } from '../src/shaders/fractals/julia.js';
import { SIERPINSKI_SHADER } from '../src/shaders/fractals/sierpinski.js';
import { MANDELBOX_SHADER } from '../src/shaders/fractals/mandelbox.js';
import { APOLLONIAN_SHADER } from '../src/shaders/fractals/apollonian.js';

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
  kernelBadge: string;
  settledLock: boolean;
  nonBlackPct: number;
  meanLuma: number;
  runtimeErrors: number;
  passed: boolean;
}

export interface GpuPrecisionFractalResult {
  fractalType: number;
  slug: string;
  kernel: 'split' | 'fma';
  zoom: number;
  samples: number;
  maxAbsErr: number;
  zeroDiffSteps: number;
  nonFiniteCount: number;
  passed: boolean;
}

export interface GpuPrecisionAuditResult {
  kernelTested: Array<'split' | 'fma'>;
  transcendentalMaxRelErr: number;
  transcendentalPassed: boolean;
  fractals: GpuPrecisionFractalResult[];
  passed: boolean;
}

export interface DprSweetSpotResult {
  viewport: string;
  deepZoomMinDpr: number;
  macroStartDpr: number;
  macroEndDpr: number;
  macroPeakDpr: number;
  seenRungs: number[];
  dprTransitions: number;
  reversals: number;
  fps: number;
  meanMs: number;
  p95Ms: number;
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
  df64SmokeAll?: Df64SmokeResult[];
  gpuPrecisionAudit?: GpuPrecisionAuditResult;
  dprSweetSpot?: DprSweetSpotResult;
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
  const errors = attachRuntimeErrorCollector(page);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForFractalAppReady(page, 15000);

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
  await resetDebugView(page, fractalType);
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

  const runtimeErrors = drainRuntimeErrorCount(errors);

  return {
    key: `${preset.name}:fly-hold-fractal-${fractalType}`,
    viewport: preset.name,
    fractalType,
    ...stats,
    runtimeErrors,
  };
}

interface Df64SmokeSpec {
  fractalType: number;
  expectedRegime: 'DF64' | 'TF72';
  position?: [number, number, number];
  zoom?: number;
  rotation?: [number, number, number, number];
  parameters?: { param1: number; param2: number; param3: number };
  slicer?: { enabled: boolean; offset: number; axis: number };
}

async function runDf64SmokeCheck(
  page: Page,
  errors: RuntimeErrorCollector,
  spec: Df64SmokeSpec = { fractalType: 0, expectedRegime: 'DF64' },
): Promise<Df64SmokeResult> {
  await resetDebugView(page, spec.fractalType);
  await setDebugPanels(page, { debugExpanded: true });
  await waitForFractalSettled(page);

  if (spec.position && spec.zoom) {
    await page.evaluate(
      ({ fractalType, position, zoom, rotation, parameters, slicer }) => {
        const dbg = (window as unknown as {
          __FRACTAL_DIVER_DEBUG__?: { setView: (u: Record<string, unknown>) => void };
        }).__FRACTAL_DIVER_DEBUG__;
        const update: Record<string, unknown> = {
          fractalType,
          position,
          focusDist: 5.0 / zoom,
        };
        if (rotation) update.rotation = rotation;
        if (parameters) update.parameters = parameters;
        if (slicer) update.slicer = slicer;
        dbg?.setView(update);
      },
      {
        fractalType: spec.fractalType,
        position: spec.position,
        zoom: spec.zoom,
        rotation: spec.rotation,
        parameters: spec.parameters,
        slicer: spec.slicer,
      },
    );
  } else {
    // Zoom straight onto surface past the 2400x DF64 precision threshold
    for (let i = 0; i < 65; i++) {
      const z = (await getDebugState(page)).view?.zoom ?? 1;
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
  }
  await waitForFractalSettled(page, { timeoutMs: 35000 });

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
    const kernelBadge =
      document.querySelector('[data-testid="df64-kernel-badge"]')?.textContent?.trim() ??
      'UNKNOWN';
    return {
      zoom: Number((st.view?.zoom ?? 0).toFixed(1)),
      settledLock: Boolean(st.isSettledQualityLocked),
      regime,
      kernelBadge,
    };
  });

  const pngBuf = await page.screenshot({ type: 'png' });
  const pixelStats = await measurePngPixelStats(page, pngBuf, { sampleWidth: 240, sampleHeight: 150 });

  await setDebugPanels(page, { debugExpanded: false });

  const runtimeErrors = drainRuntimeErrorCount(errors);
  const kernelOk = ['fma', 'split'].includes(state.kernelBadge.toLowerCase());

  const passed =
    runtimeErrors === 0 &&
    state.settledLock &&
    state.regime === spec.expectedRegime &&
    kernelOk &&
    pixelStats.nonBlackPct >= 5;

  return {
    fractalType: spec.fractalType,
    zoom: state.zoom,
    regime: state.regime,
    kernelBadge: state.kernelBadge,
    settledLock: state.settledLock,
    nonBlackPct: pixelStats.nonBlackPct,
    meanLuma: pixelStats.meanLuma,
    runtimeErrors,
    passed,
  };
}

async function runDprSweetSpotCheck(
  page: Page,
  errors: RuntimeErrorCollector,
  preset: ViewportPreset,
): Promise<DprSweetSpotResult> {
  await resetDebugView(page, 0);
  await waitForFractalSettled(page);

  // Phase A: Push mobile Mandelbulb past the 2400x DF64 precision threshold and orbit for ~1s
  // to observe low deep-zoom interactive DPR under real GPU load.
  for (let i = 0; i < 65; i++) {
    const z = (await getDebugState(page)).view?.zoom ?? 1;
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

  const deepZoomMinDpr = await page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const canvas = document.querySelector('canvas');
        const dbg = (window as unknown as {
          __FRACTAL_DIVER_DEBUG__: { getState: () => { dpr: number } };
        }).__FRACTAL_DIVER_DEBUG__;
        if (!canvas || !dbg) {
          reject(new Error('Missing canvas or debug bridge for DPR deep-zoom check'));
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        canvas.dispatchEvent(
          new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 0, bubbles: true }),
        );
        let frames = 0;
        let lastInputTs = 0;
        let minDpr = Infinity;
        const tick = (ts: number) => {
          frames += 1;
          if (ts - lastInputTs >= 17) {
            lastInputTs = ts;
            canvas.dispatchEvent(
              new MouseEvent('mousemove', {
                clientX: cx + Math.sin(frames * 0.14) * 85,
                clientY: cy + Math.cos(frames * 0.11) * 50,
                buttons: 1,
                bubbles: true,
              }),
            );
          }
          const dpr = Number(dbg.getState().dpr ?? 1);
          if (dpr > 0 && dpr < minDpr) minDpr = dpr;
          if (frames < 65) {
            window.requestAnimationFrame(tick);
            return;
          }
          canvas.dispatchEvent(
            new MouseEvent('mouseup', { clientX: cx, clientY: cy, button: 0, bubbles: true }),
          );
          resolve(Number.isFinite(minDpr) ? Number(minDpr.toFixed(3)) : 1);
        };
        window.requestAnimationFrame(tick);
      }),
  );

  // Phase B: Exit deep zoom via real UI "Fit" (cameraJumpId + DF64->F32), then run a 2.5s (~150f)
  // orbit sweep and confirm sweet-spot recovery without oscillation or stuck low DPR.
  await page.getByTestId('surface-overview-btn').click();
  await page.waitForFunction(
    () => {
      const dbg = (window as unknown as {
        __FRACTAL_DIVER_DEBUG__?: { getState: () => { view?: { zoom?: number } } };
      }).__FRACTAL_DIVER_DEBUG__;
      return (dbg?.getState().view?.zoom ?? 999) < 10;
    },
    undefined,
    { timeout: 5000 },
  );
  await page.waitForTimeout(200);

  const macroStats = await page.evaluate(
    () =>
      new Promise<{
        macroStartDpr: number;
        macroEndDpr: number;
        macroPeakDpr: number;
        seenRungs: number[];
        dprTransitions: number;
        reversals: number;
        fps: number;
        meanMs: number;
        p95Ms: number;
      }>((resolve, reject) => {
        const canvas = document.querySelector('canvas');
        const dbg = (window as unknown as {
          __FRACTAL_DIVER_DEBUG__: { getState: () => { dpr: number } };
        }).__FRACTAL_DIVER_DEBUG__;
        if (!canvas || !dbg) {
          reject(new Error('Missing canvas or debug bridge for DPR sweet-spot recovery'));
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        canvas.dispatchEvent(
          new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 0, bubbles: true }),
        );
        let frames = 0;
        let lastInputTs = 0;
        let prevTs = 0;
        let startDpr = -1;
        let endDpr = -1;
        let peakDpr = 0;
        let prevDpr = -1;
        let dprTransitions = 0;
        const seenRungs: number[] = [];
        const deltas: number[] = [];

        const tick = (ts: number) => {
          frames += 1;
          if (ts - lastInputTs >= 17) {
            lastInputTs = ts;
            canvas.dispatchEvent(
              new MouseEvent('mousemove', {
                clientX: cx + Math.sin(frames * 0.11) * 95,
                clientY: cy + Math.cos(frames * 0.08) * 55,
                buttons: 1,
                bubbles: true,
              }),
            );
          }
          if (prevTs > 0) {
            deltas.push(ts - prevTs);
          }
          prevTs = ts;
          const dpr = Number((dbg.getState().dpr ?? 1).toFixed(3));
          if (startDpr < 0) startDpr = dpr;
          endDpr = dpr;
          if (dpr > peakDpr) peakDpr = dpr;
          if (prevDpr > 0 && Math.abs(dpr - prevDpr) > 0.005) {
            dprTransitions += 1;
          }
          prevDpr = dpr;
          if (seenRungs.length === 0 || Math.abs(seenRungs[seenRungs.length - 1] - dpr) > 0.005) {
            seenRungs.push(dpr);
          }
          if (frames < 150) {
            window.requestAnimationFrame(tick);
            return;
          }
          canvas.dispatchEvent(
            new MouseEvent('mouseup', { clientX: cx, clientY: cy, button: 0, bubbles: true }),
          );

          let reversals = 0;
          for (let i = 2; i < seenRungs.length; i++) {
            const d1 = seenRungs[i - 1] - seenRungs[i - 2];
            const d2 = seenRungs[i] - seenRungs[i - 1];
            if (d1 * d2 < -1e-6) reversals += 1;
          }
          const sorted = [...deltas].sort((a, b) => a - b);
          const meanMs = deltas.reduce((acc, v) => acc + v, 0) / Math.max(1, deltas.length);
          const p95Ms = sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0;
          resolve({
            macroStartDpr: startDpr,
            macroEndDpr: endDpr,
            macroPeakDpr: peakDpr,
            seenRungs,
            dprTransitions,
            reversals,
            fps: meanMs > 0 ? Number((1000 / meanMs).toFixed(1)) : 0,
            meanMs: Number(meanMs.toFixed(2)),
            p95Ms: Number(p95Ms.toFixed(2)),
          });
        };
        window.requestAnimationFrame(tick);
      }),
  );

  await waitForFractalSettled(page);
  const runtimeErrors = drainRuntimeErrorCount(errors);
  const recoveredFromDeepFloor =
    deepZoomMinDpr >= 0.5 - 1e-6 || macroStats.macroEndDpr > deepZoomMinDpr + 1e-6;
  const noStuckRegression =
    macroStats.macroStartDpr >= 0.75 - 1e-6 ||
    macroStats.macroEndDpr >= macroStats.macroStartDpr - 1e-6;
  const passed =
    runtimeErrors === 0 &&
    macroStats.reversals <= 1 &&
    (macroStats.fps < 45 || macroStats.macroEndDpr >= 0.5) &&
    recoveredFromDeepFloor &&
    noStuckRegression;

  return {
    viewport: preset.name,
    deepZoomMinDpr,
    ...macroStats,
    runtimeErrors,
    passed,
  };
}

interface PrecisionProbeCase {
  fractalType: number;
  slug: string;
  camPos: [number, number, number];
  zoom: number;
  iterFloat: number;
  params: [number, number, number, number];
}

const PRECISION_AUDIT_CASES: readonly PrecisionProbeCase[] = [
  {
    fractalType: 0,
    slug: 'mandelbulb',
    camPos: [-1.8231067379119868e-8, 1.3230474770219393e-8, -1.1040895382044338],
    zoom: 1.02203e8,
    iterFloat: 24.0,
    params: [1.5, 8.0, 0.0, 0.0],
  },
  {
    fractalType: 1,
    slug: 'menger',
    camPos: [1.0 - 1.0 / 14348907.0, 1.0 - 1e-12, 1.0 - 2.0 / (3.0 * 14348907.0) + 2.262e-8],
    zoom: 1e10,
    iterFloat: 22.0,
    params: [1.5, 3.0, 1.0, 0.0],
  },
  {
    fractalType: 2,
    slug: 'julia',
    camPos: [0.009787693614803023, -0.24813352379214074, -0.000005351860068816269],
    zoom: 6.22e5,
    iterFloat: 180.0,
    params: [1.5, 0.1, -0.8, 0.156],
  },
  {
    fractalType: 3,
    slug: 'sierpinski',
    camPos: [0.1, 0.1, -0.7745002138943389],
    zoom: 1e7,
    iterFloat: 32.0,
    params: [1.5, 1.75, 0.0, 1.0],
  },
  {
    fractalType: 4,
    slug: 'mandelbox',
    camPos: [-2.145892127139073, 0.26019568536178994, -5.9999814847852795],
    zoom: 5.1534e5,
    iterFloat: 36.0,
    params: [1.5, 2.0, 0.135, 1.0],
  },
  {
    fractalType: 5,
    slug: 'apollonian',
    camPos: [0.15, -0.1, -2.132288486113159],
    zoom: 1e7,
    iterFloat: 24.0,
    params: [1.5, 1.0, 0.0, 0.0],
  },
];

function buildPrecisionAuditWgsl(useFma: boolean): string {
  const kernels = [
    MANDELBULB_SHADER.df64KernelWgsl,
    MENGER_SHADER.df64KernelWgsl,
    JULIA_SHADER.df64KernelWgsl,
    SIERPINSKI_SHADER.df64KernelWgsl,
    MANDELBOX_SHADER.df64KernelWgsl,
    APOLLONIAN_SHADER.df64KernelWgsl,
  ].join('\n');

  return `
struct AuditParams {
  originHi: vec4f,
  originLo: vec4f,
  originSub: vec4f,
  params: vec4f,
  cfg0: vec4f,
  cfg1: vec4f,
}
@group(0) @binding(0) var<uniform> u: AuditParams;
@group(0) @binding(1) var<storage, read_write> outBuf: array<f32, 32>;

${WGSL_SHARED_CONSTANTS}
${buildDf64Helpers(useFma)}
${WGSL_TF72_HELPERS}
${kernels}

@compute @workgroup_size(1)
fn main() {
  let g = bitcast<u32>(abs(u.cfg1.x));
  let fractalType = i32(u.cfg0.x);
  let iterFloat = u.cfg0.y;
  let log2Zoom = u.cfg0.z;
  let stepWorld = u.cfg0.w;
  let worldScale = u.cfg1.y;
  let oHi = u.originHi.xyz;
  let oLo = u.originLo.xyz;
  let oSub = u.originSub.xyz;
  for (var i: i32 = 0; i < 16; i = i + 1) {
    let totalDist = 2.5 + f32(i) * stepWorld;
    let delta = vec3<f32>(0.0, 0.0, totalDist * worldScale);
    let pt = makePointDf(oHi, oLo, oSub, delta, g);
    var res = vec2<f32>(0.0, 0.0);
    if (fractalType == 0) {
      res = getMandelbulbDf64(pt, u.params.y, u.params.z, u.params.w, iterFloat, log2Zoom, 0.0, 64.0, g);
    } else if (fractalType == 1) {
      res = getMengerSpongeTf(oHi, oLo, oSub, delta, u.params.y, u.params.z, u.params.w, iterFloat, log2Zoom, 0.0, 8.0, g);
    } else if (fractalType == 2) {
      res = getJuliaDf64(pt, vec3<f32>(u.params.z, u.params.w, u.params.y), iterFloat, log2Zoom, 0.0, 64.0, g);
    } else if (fractalType == 3) {
      res = getSierpinskiDf64(pt, u.params.y, u.params.z, u.params.w, iterFloat, log2Zoom, 0.0, 12.0, g);
    } else if (fractalType == 4) {
      res = getMandelboxDf64(pt, u.params.y, u.params.z, u.params.w, iterFloat, log2Zoom, 0.0, 24.0, g);
    } else {
      res = getApollonianDf64(pt, u.params.y, u.params.z, u.params.w, iterFloat, log2Zoom, 0.0, 8.0, g);
    }
    outBuf[i] = res.x;
  }
  let ang = vec2<f32>(0.7853982, -2.1855694e-8);
  let sc = dfSinCos(ang, g);
  let at = dfAtan2(vec2<f32>(sc.x, sc.y), vec2<f32>(sc.z, sc.w), g);
  let ex = dfExp(vec2<f32>(1.2345679, -2.0116568e-8), g);
  let lg = dfLog(ex, g);
  let hd = hubbardDouadyDist(1.0005, 0.0, 1.0, 0.0, 1.5, 0.0, 1.0, 1.0, 2.2, 2.05, g);
  outBuf[16] = at.x;
  outBuf[17] = at.y;
  outBuf[18] = lg.x;
  outBuf[19] = lg.y;
  outBuf[20] = sc.x;
  outBuf[21] = sc.y;
  outBuf[22] = hd;
}
`;
}

async function runGpuPrecisionAudit(
  page: Page,
  knownFmaAccurate: boolean,
): Promise<GpuPrecisionAuditResult> {
  // Check hardware fma() accuracy directly rather than relying on the runtime badge,
  // because verified GPUs (e.g. Apple Metal) may select faster SPLIT while still supporting accurate FMA.
  const hasAccurateFma =
    knownFmaAccurate ||
    (await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return false;
      const device = await adapter.requestDevice();
      let inBuf: GPUBuffer | null = null;
      let outBuf: GPUBuffer | null = null;
      let readBuf: GPUBuffer | null = null;
      try {
        const code = `struct I{a:vec4f,b:vec4f,g:vec4f}
struct O{p:vec4f,r:vec4f}
@group(0) @binding(0) var<uniform> u:I;
@group(0) @binding(1) var<storage,read_write> o:O;
fn br(x:f32,g:u32)->f32{return bitcast<f32>(bitcast<u32>(x)^g);}
@compute @workgroup_size(1) fn main(){let g=bitcast<u32>(abs(u.g.x));let a=u.a;let b=u.b;let p=vec4f(br(a.x*b.x,g),br(a.y*b.y,g),br(a.z*b.z,g),br(a.w*b.w,g));o.p=p;o.r=vec4f(fma(a.x,b.x,-p.x),fma(a.y,b.y,-p.y),fma(a.z,b.z,-p.z),fma(a.w,b.w,-p.w));}`;
        const mod = device.createShaderModule({ code });
        const pipe = device.createComputePipeline({
          layout: 'auto',
          compute: { module: mod, entryPoint: 'main' },
        });
        const inp = new Float32Array([
          1 + 2 ** -12,
          1 + 2 ** -11 + 2 ** -13,
          -(1 + 2 ** -12),
          1.104089513673785,
          1 + 2 ** -12,
          1 + 2 ** -12 + 2 ** -14,
          1 + 2 ** -12,
          0.7071067811865476,
          0,
          0,
          0,
          0,
        ]);
        inBuf = device.createBuffer({
          size: 48,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        outBuf = device.createBuffer({
          size: 32,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        });
        readBuf = device.createBuffer({
          size: 32,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(inBuf, 0, inp);
        const bg = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: inBuf } },
            { binding: 1, resource: { buffer: outBuf } },
          ],
        });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(1);
        pass.end();
        enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 32);
        device.queue.submit([enc.finish()]);
        await readBuf.mapAsync(GPUMapMode.READ);
        const out = new Float32Array(readBuf.getMappedRange().slice(0));
        readBuf.unmap();
        for (let i = 0; i < 4; i++) {
          const exact = inp[i] * inp[4 + i];
          if (
            !Number.isFinite(out[i]) ||
            !Number.isFinite(out[4 + i]) ||
            Math.abs(out[4 + i]) <= 1e-12 ||
            Math.abs(out[i] + out[4 + i] - exact) > 1e-12
          ) {
            return false;
          }
        }
        return true;
      } catch {
        return false;
      } finally {
        inBuf?.destroy();
        outBuf?.destroy();
        readBuf?.destroy();
        device.destroy();
      }
    }));
  const kernels: Array<'split' | 'fma'> = hasAccurateFma ? ['split', 'fma'] : ['split'];
  const fractalResults: GpuPrecisionFractalResult[] = [];
  let transcendentalMaxRelErr = 0;

  for (const kernel of kernels) {
    const wgslCode = buildPrecisionAuditWgsl(kernel === 'fma');
    const casePayloads = PRECISION_AUDIT_CASES.map((c) => {
      const limbs = splitVec3To3Limbs(c.camPos);
      const log2Zoom = Math.log2(c.zoom);
      const worldScale = 1.0 / c.zoom;
      const stepWorld = 0.2;
      const cpuRefs: number[] = [];
      for (let i = 0; i < 16; i++) {
        const totalDist = 2.5 + i * stepWorld;
        const deltaZ = Math.fround(totalDist * Math.fround(worldScale));
        const cpuWorldDist =
          evalFractalDE64(
            c.fractalType,
            [c.camPos[0], c.camPos[1], c.camPos[2] + deltaZ],
            {
              param1: c.params[1],
              param2: c.params[2],
              param3: c.params[3],
            },
            c.iterFloat,
          ) * c.zoom;
        cpuRefs.push(cpuWorldDist);
      }
      return {
        ...c,
        log2Zoom,
        worldScale,
        stepWorld,
        originHi: limbs.hi,
        originLo: limbs.lo,
        originSub: limbs.sub,
        cpuRefs,
      };
    });

    const gpuOutputs = await page.evaluate(
      async ({ wgsl, cases }) => {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) throw new Error('WebGPU adapter unavailable for gpuPrecisionAudit');
        const device = await adapter.requestDevice();
        try {
          device.pushErrorScope('validation');
          const module = device.createShaderModule({ code: wgsl });
          const info = await module.getCompilationInfo();
          const wgslErrs = info.messages.filter((m) => m.type === 'error');
          if (wgslErrs.length > 0) {
            throw new Error(
              `WGSL compile error: ${wgslErrs.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join(' | ')}`,
            );
          }
          const pipeline = device.createComputePipeline({
            layout: 'auto',
            compute: { module, entryPoint: 'main' },
          });
          const uniformBuf = device.createBuffer({
            size: 96,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          });
          const storageBuf = device.createBuffer({
            size: 128,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
          });
          const readBuf = device.createBuffer({
            size: 128,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          });
          const bindGroup = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: uniformBuf } },
              { binding: 1, resource: { buffer: storageBuf } },
            ],
          });

          const results: number[][] = [];
          const uData = new Float32Array(24);
          for (const c of cases) {
            uData.set([c.originHi[0], c.originHi[1], c.originHi[2], 0], 0);
            uData.set([c.originLo[0], c.originLo[1], c.originLo[2], 0], 4);
            uData.set([c.originSub[0], c.originSub[1], c.originSub[2], 0], 8);
            uData.set([c.params[0], c.params[1], c.params[2], c.params[3]], 12);
            uData.set([c.fractalType, c.iterFloat, c.log2Zoom, c.stepWorld], 16);
            uData.set([0, c.worldScale, 0, 0], 20);
            device.queue.writeBuffer(uniformBuf, 0, uData);
            const enc = device.createCommandEncoder();
            const pass = enc.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            pass.dispatchWorkgroups(1);
            pass.end();
            enc.copyBufferToBuffer(storageBuf, 0, readBuf, 0, 128);
            device.queue.submit([enc.finish()]);
            await readBuf.mapAsync(GPUMapMode.READ);
            results.push(Array.from(new Float32Array(readBuf.getMappedRange().slice(0))));
            readBuf.unmap();
          }
          uniformBuf.destroy();
          storageBuf.destroy();
          readBuf.destroy();
          const valErr = await device.popErrorScope();
          if (valErr) {
            throw new Error(`WebGPU validation error: ${valErr.message}`);
          }
          return results;
        } finally {
          device.destroy();
        }
      },
      { wgsl: wgslCode, cases: casePayloads },
    );

    const ang64 = Math.fround(0.7853982) + Math.fround(-2.1855694e-8);
    const expIn64 = Math.fround(1.2345679) + Math.fround(-2.0116568e-8);
    const hdExact = Math.fround(1.0005) * Math.log(Math.fround(1.0005));
    let hdMaxErr = 0;

    for (let idx = 0; idx < casePayloads.length; idx++) {
      const c = casePayloads[idx];
      const out = gpuOutputs[idx] ?? [];
      let maxAbsErr = 0;
      let zeroDiffSteps = 0;
      let nonFiniteCount = 0;
      for (let i = 0; i < 16; i++) {
        const g = out[i];
        const ref = c.cpuRefs[i];
        if (!Number.isFinite(g)) {
          nonFiniteCount += 1;
          continue;
        }
        const err = Math.abs(g - ref);
        if (err > maxAbsErr) maxAbsErr = err;
        if (i > 0 && Math.abs(ref - c.cpuRefs[i - 1]) > 1e-4 && Math.abs(g - out[i - 1]) === 0) {
          zeroDiffSteps += 1;
        }
      }
      const dfTransErrors = [
        Math.abs((out[16] ?? Number.NaN) + (out[17] ?? Number.NaN) - ang64),
        Math.abs((out[18] ?? Number.NaN) + (out[19] ?? Number.NaN) - expIn64),
        Math.abs((out[20] ?? Number.NaN) + (out[21] ?? Number.NaN) - Math.sin(ang64)),
      ];
      for (const tv of dfTransErrors) {
        if (!Number.isFinite(tv)) {
          transcendentalMaxRelErr = Number.POSITIVE_INFINITY;
        } else if (tv > transcendentalMaxRelErr) {
          transcendentalMaxRelErr = tv;
        }
      }
      const hdErr = Math.abs((out[22] ?? Number.NaN) - hdExact);
      if (!Number.isFinite(hdErr) || hdErr > hdMaxErr) {
        hdMaxErr = Number.isFinite(hdErr) ? hdErr : Number.POSITIVE_INFINITY;
      }
      const passed = nonFiniteCount === 0 && zeroDiffSteps === 0 && maxAbsErr < 5e-4;
      fractalResults.push({
        fractalType: c.fractalType,
        slug: c.slug,
        kernel,
        zoom: c.zoom,
        samples: 16,
        maxAbsErr: Number(maxAbsErr.toExponential(3)),
        zeroDiffSteps,
        nonFiniteCount,
        passed,
      });
    }

    const hdOk = Number.isFinite(hdMaxErr) && hdMaxErr < 2e-6;
    if (!hdOk) {
      transcendentalMaxRelErr = Math.max(transcendentalMaxRelErr, hdMaxErr);
    }
  }

  const transcendentalPassed =
    Number.isFinite(transcendentalMaxRelErr) && transcendentalMaxRelErr < 1e-11;
  const passed = transcendentalPassed && fractalResults.every((f) => f.passed);

  return {
    kernelTested: kernels,
    transcendentalMaxRelErr: Number(transcendentalMaxRelErr.toExponential(3)),
    transcendentalPassed,
    fractals: fractalResults,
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
    await resetDebugView(page, fractalType);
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
  const runtimeErrors = drainRuntimeErrorCount(errors);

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
  await resetDebugView(page, 0);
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
  let df64SmokeAll: Df64SmokeResult[] | undefined;
  let gpuPrecisionAudit: GpuPrecisionAuditResult | undefined;
  let dprSweetSpot: DprSweetSpotResult | undefined;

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
            df64Smoke = await runDf64SmokeCheck(session.page, session.errors, {
              fractalType: 0,
              expectedRegime: 'DF64',
            });
            console.log(
              `[perf-probe] desktop:df64-smoke: zoom=${df64Smoke.zoom}x, regime=${df64Smoke.regime}, kernel=${df64Smoke.kernelBadge}, locked=${df64Smoke.settledLock}, nonBlack=${df64Smoke.nonBlackPct}%, meanLuma=${df64Smoke.meanLuma}, errs=${df64Smoke.runtimeErrors}, passed=${df64Smoke.passed}`,
            );
            df64SmokeAll = [df64Smoke];
            for (const spec of [
              {
                // Exterior deep-zoom Menger strut face (CPU-verified 4/9 cone hits, deAtEye ~4.9e-5)
                fractalType: 1,
                expectedRegime: 'TF72' as const,
                position: [0.7965578529420736, -0.3990452812787998, 0.7304474877881346] as [number, number, number],
                rotation: [0.23971276930210156, 0.23971276930210156, 0.06120871905481366, 0.9387912809451865] as [number, number, number, number],
                parameters: { param1: 3.48, param2: 1, param3: 0 },
                slicer: { enabled: false, offset: 0, axis: 2 },
                zoom: 1e6,
              },
              {
                // Exterior sliced Julia cross-section (CPU-verified 9/9 cone hits, deAtEye ~8.8e-4)
                fractalType: 2,
                expectedRegime: 'DF64' as const,
                position: [0, 0, 0.62375] as [number, number, number],
                rotation: [0, 0, 0, 1] as [number, number, number, number],
                parameters: { param1: 0.1, param2: -0.8, param3: 0.156 },
                slicer: { enabled: true, offset: 0, axis: 2 },
                zoom: 4000,
              },
              {
                // Exterior deep-zoom Mandelbox wall (CPU-verified 9/9 cone hits, deAtEye ~1.68e-4)
                fractalType: 4,
                expectedRegime: 'DF64' as const,
                position: [-2.145892127139073, 0.26019568536178994, -6.000481484785279] as [number, number, number],
                rotation: [0, 0, 0, 1] as [number, number, number, number],
                parameters: { param1: 2, param2: 0.135, param3: 1 },
                slicer: { enabled: false, offset: 0, axis: 2 },
                zoom: 10000,
              },
              {
                // Exterior sliced Apollonian gasket (CPU-verified 9/9 cone hits, deAtEye ~2.7e-3)
                fractalType: 5,
                expectedRegime: 'DF64' as const,
                position: [-0.0016566556393596242, 0.0014538521001594596, -0.0026612584185277217] as [number, number, number],
                rotation: [0.2915665680286703, 0.1729547916102583, 0.2915665680286703, 0.8944632540663803] as [number, number, number, number],
                parameters: { param1: 1, param2: 0, param3: 0 },
                slicer: { enabled: true, offset: 0, axis: 2 },
                zoom: 4000,
              },
            ]) {
              const res = await runDf64SmokeCheck(session.page, session.errors, spec);
              df64SmokeAll.push(res);
              console.log(
                `[perf-probe] desktop:deep-smoke-fractal-${spec.fractalType}: zoom=${res.zoom}x, regime=${res.regime}, kernel=${res.kernelBadge}, locked=${res.settledLock}, nonBlack=${res.nonBlackPct}%, passed=${res.passed}`,
              );
            }
            gpuPrecisionAudit = await runGpuPrecisionAudit(
              session.page,
              df64Smoke.kernelBadge.toLowerCase() === 'fma',
            );
            const summary = gpuPrecisionAudit.fractals
              .map((f) => `${f.slug}(${f.kernel}):err=${f.maxAbsErr}/flat=${f.zeroDiffSteps}`)
              .join(', ');
            console.log(
              `[perf-probe] desktop:gpu-precision-audit: transMaxErr=${gpuPrecisionAudit.transcendentalMaxRelErr}, passed=${gpuPrecisionAudit.passed} [${summary}]`,
            );
          } else if (preset.name === 'mobile') {
            dprSweetSpot = await runDprSweetSpotCheck(session.page, session.errors, preset);
            console.log(
              `[perf-probe] mobile:dpr-sweet-spot: deepMinDpr=${dprSweetSpot.deepZoomMinDpr}, macroDpr=${dprSweetSpot.macroStartDpr}->${dprSweetSpot.macroEndDpr} (rungs=[${dprSweetSpot.seenRungs.join('->')}], trans=${dprSweetSpot.dprTransitions}, reversals=${dprSweetSpot.reversals}, ${dprSweetSpot.fps}fps, p95=${dprSweetSpot.p95Ms}ms, errs=${dprSweetSpot.runtimeErrors}, passed=${dprSweetSpot.passed})`,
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

  if (df64SmokeAll) {
    for (const s of df64SmokeAll) {
      if (!s.passed) {
        console.error(
          `[perf-probe] FAIL deep-zoom smoke fractal-${s.fractalType}: regime=${s.regime}, kernel=${s.kernelBadge}, locked=${s.settledLock}, nonBlack=${s.nonBlackPct}%, runtimeErrors=${s.runtimeErrors}`,
        );
        failed = true;
      }
    }
  } else if (df64Smoke && !df64Smoke.passed) {
    console.error(
      `[perf-probe] FAIL production DF64 smoke: regime=${df64Smoke.regime}, kernel=${df64Smoke.kernelBadge}, locked=${df64Smoke.settledLock}, nonBlack=${df64Smoke.nonBlackPct}%, runtimeErrors=${df64Smoke.runtimeErrors}`,
    );
    failed = true;
  }

  if (gpuPrecisionAudit && !gpuPrecisionAudit.passed) {
    console.error(
      `[perf-probe] FAIL live WebGPU precision audit: transMaxErr=${gpuPrecisionAudit.transcendentalMaxRelErr}, failed=[${gpuPrecisionAudit.fractals.filter((f) => !f.passed).map((f) => `${f.slug}:${f.kernel}:err=${f.maxAbsErr}/flat=${f.zeroDiffSteps}/nan=${f.nonFiniteCount}`).join(', ')}]`,
    );
    failed = true;
  }

  if (dprSweetSpot && !dprSweetSpot.passed) {
    console.error(
      `[perf-probe] FAIL mobile DPR sweet-spot check: deepMin=${dprSweetSpot.deepZoomMinDpr}, macro=${dprSweetSpot.macroStartDpr}->${dprSweetSpot.macroEndDpr}, reversals=${dprSweetSpot.reversals}, fps=${dprSweetSpot.fps}, errs=${dprSweetSpot.runtimeErrors}`,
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
    ...(df64SmokeAll ? { df64SmokeAll } : {}),
    ...(gpuPrecisionAudit ? { gpuPrecisionAudit } : {}),
    ...(dprSweetSpot ? { dprSweetSpot } : {}),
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
