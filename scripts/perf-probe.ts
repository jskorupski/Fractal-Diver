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

export interface PerfProbeReport {
  generatedAt: string;
  bundle: BundleReport;
  scenarios: ScenarioPerfResult[];
  transitions?: TransitionPerfResult[];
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
  const stats = { rafTicks: 0, canvasPresents: 0, gpuSubmits: 0 };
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
      return origGetCurrentTexture.apply(this, arguments);
    };
  }

  if (typeof GPUQueue !== 'undefined' && GPUQueue.prototype.submit) {
    const origSubmit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function() {
      stats.gpuSubmits += 1;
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
    if (msg.type() === 'error') {
      const text = msg.text();
      const locUrl = msg.location()?.url ?? '';
      if (
        !isThirdPartyAnalyticsUrl(locUrl) &&
        !isThirdPartyAnalyticsUrl(text) &&
        !text.includes('ERR_NAME_NOT_RESOLVED')
      ) {
        errors.consoleErrors.push(text);
      }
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
              `[perf-probe] ${result.key}: coldSettle=${result.coldSettleMs}ms, idle(presents=${result.idleCanvasPresentsDelta}, gpu=${result.idleGpuSubmitsDelta}, raf=${result.idleRafTicksDelta}), interactive(p50=${result.interactive.p50Ms}ms, p95=${result.interactive.p95Ms}ms, ${result.interactive.fps}fps, dpr=${result.interactive.activeDpr})`,
            );
          }

          const trans = await runTransitionBenchmark(session.page, preset);
          transitions.push(trans);
          console.log(
            `[perf-probe] ${trans.key}: movingFrames=${trans.movingFrames}, mean=${trans.meanMs}ms (p50=${trans.p50Ms}ms, p95=${trans.p95Ms}ms, ${trans.fps}fps, dpr=${trans.activeDpr}, settled=${trans.settledLock})`,
          );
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
  }

  for (const t of transitions) {
    if (!t.settledLock || t.movingFrames === 0 || t.meanMs > 48.0) {
      console.error(
        `[perf-probe] FAIL smooth transition on ${t.key}: movingFrames=${t.movingFrames}, meanMs=${t.meanMs}, settledLock=${t.settledLock}`,
      );
      failed = true;
    }
  }

  if (opts.baselineFile) {
    const baseline = JSON.parse(fs.readFileSync(opts.baselineFile, 'utf8')) as PerfProbeReport;
    const failures: string[] = [];

    if (bundle.js.rawBytes >= 1150 * 1024) {
      failures.push(`dist/assets/*.js raw size ${formatKiB(bundle.js.rawBytes)} exceeds 1150 KiB cap.`);
    }
    if (bundle.css.rawBytes >= 35 * 1024) {
      failures.push(`dist/assets/*.css raw size ${formatKiB(bundle.css.rawBytes)} exceeds 35 KiB cap.`);
    }
    if (bundle.js.brotliBytes > baseline.bundle.js.brotliBytes * 0.75) {
      failures.push(
        `JS Brotli ${formatKiB(bundle.js.brotliBytes)} did not drop >=25% vs ${formatKiB(baseline.bundle.js.brotliBytes)}.`,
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
        `[perf-probe] PASS baseline check: JS Brotli reduced by ${jsBrotliReductionPct}% (${formatKiB(baseline.bundle.js.brotliBytes)} -> ${formatKiB(bundle.js.brotliBytes)}), 0 idle GPU/RAF frames, interactive latency within budget.`,
      );
    }
  }

  fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
  const report: PerfProbeReport = {
    generatedAt: new Date().toISOString(),
    bundle,
    scenarios,
    transitions,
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
