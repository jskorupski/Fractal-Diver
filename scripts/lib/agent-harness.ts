import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  REPO_ROOT,
  VIEWPORT_PRESETS,
  checkDistFreshness,
  findPairwiseOverlaps,
  isHorizontallyTruncated,
  isThirdPartyAnalyticsUrl,
  isWebGpuValidationWarning,
  parseViewportSpec,
  rectsOverlap,
  type NamedRect,
  type RectLike,
  type ViewportPreset,
} from './scene-spec.js';

export {
  REPO_ROOT,
  VIEWPORT_PRESETS,
  checkDistFreshness,
  findPairwiseOverlaps,
  isHorizontallyTruncated,
  isThirdPartyAnalyticsUrl,
  isWebGpuValidationWarning,
  parseViewportSpec,
  rectsOverlap,
  type NamedRect,
  type RectLike,
  type ViewportPreset,
};

export const WEBGPU_CHROME_ARGS = [
  ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
  '--enable-gpu-rasterization',
  '--ignore-gpu-blocklist',
  '--enable-unsafe-webgpu',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
];

export const HUD_HIDE_STYLE_ID = 'probe-hide-hud-style';
export const HUD_HIDE_CSS =
  'main[data-testid="app-container"] > :not(:has(canvas)) { opacity: 0 !important; pointer-events: none !important; }';

export interface DebugBridgeState {
  fractalType: number;
  isSettledQualityLocked: boolean;
  settleTime: number;
  renderCount: number;
  fps: number;
  dpr: number;
  viewportSize: { width: number; height: number };
  panels: {
    paramsEnabled: boolean;
    slicerExpanded: boolean;
    debugExpanded: boolean;
  };
  view: {
    position: [number, number, number];
    focusDist: number;
    zoom: number;
    offset: [number, number, number];
    rotation: [number, number, number, number];
    parameters: {
      qualityOffset: number;
      param1: number;
      param2: number;
      param3: number;
      baseColor?: string;
      accentColor?: string;
    };
    slicer: {
      enabled: boolean;
      offset: number;
      axis: number;
    };
    renderConfig?: {
      flags?: {
        aoEnabled?: boolean;
        fogEnabled?: boolean;
        slicerInvert?: boolean;
      };
    };
  } | null;
}

export interface DebugBridgeHandle {
  getState: () => DebugBridgeState;
  setFractalType: (type: number) => void;
  setView: (updates: Record<string, unknown>) => void;
  setPanels: (panels: {
    paramsEnabled?: boolean;
    slicerExpanded?: boolean;
    debugExpanded?: boolean;
  }) => void;
  resetView: (type?: number) => void;
}

export interface PngPixelStats {
  nonBlackRatio: number;
  nonBlackPct: number;
  meanLuma: number;
  lumaStdDev: number;
  blackout: boolean;
}

export interface RuntimeErrorCollector {
  pageErrors: string[];
  consoleErrors: string[];
  failedRequests: string[];
}

export interface LayoutAuditIssue {
  severity: 'error' | 'warn';
  message: string;
}

export interface LayoutAuditReport {
  viewport: string;
  passed: boolean;
  horizontalOverflowPx: number;
  canvasCoverageRatio: number;
  hasMainLandmark: boolean;
  hasHeaderLandmark: boolean;
  h1Count: number;
  issues: LayoutAuditIssue[];
}

export interface PreviewServerHandle {
  url: string;
  port: number;
  host: string;
  close: () => Promise<void>;
}

async function isPortFree(port: number, host: string): Promise<boolean> {
  return await new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

async function findAvailablePort(startPort: number, host: string): Promise<number> {
  for (let offset = 0; offset < 40; offset++) {
    const candidate = startPort + offset;
    if (await isPortFree(candidate, host)) return candidate;
  }
  throw new Error(`Could not find a free port in range ${startPort}..${startPort + 39}`);
}

async function waitForHttpReady(url: string, proc: ChildProcess, logs: () => string): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Preview server exited early (${proc.exitCode}):\n${logs()}`);
    }
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for preview server at ${url}\n${logs()}`);
}

/**
 * Start a Vite production preview server (`dist/`) bound cleanly for Playwright verification.
 */
export async function startPreviewServer(options: {
  repoRoot?: string;
  port?: number;
  lan?: boolean;
  skipDistCheck?: boolean;
} = {}): Promise<PreviewServerHandle> {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  if (!options.skipDistCheck) {
    const freshness = checkDistFreshness(repoRoot);
    if (!freshness.fresh) {
      throw new Error(freshness.reason);
    }
  }

  const bindHost = options.lan ? '0.0.0.0' : '127.0.0.1';
  const port = await findAvailablePort(options.port ?? 4180, '127.0.0.1');
  const viteBin = path.join(repoRoot, 'node_modules', '.bin', 'vite');

  let stderrBuf = '';
  let stdoutBuf = '';
  const proc = spawn(
    viteBin,
    ['preview', '--host', bindHost, '--port', String(port), '--strictPort'],
    {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0' },
    },
  );
  proc.stdout?.on('data', (chunk) => {
    stdoutBuf += String(chunk);
  });
  proc.stderr?.on('data', (chunk) => {
    stderrBuf += String(chunk);
  });

  const url = `http://127.0.0.1:${port}/`;
  const getLogs = () => [stdoutBuf.trim(), stderrBuf.trim()].filter(Boolean).join('\n');

  try {
    await waitForHttpReady(url, proc, getLogs);
  } catch (err) {
    proc.kill('SIGKILL');
    throw err;
  }

  return {
    url,
    port,
    host: bindHost,
    close: async () => {
      if (proc.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (proc.exitCode === null) proc.kill('SIGKILL');
          resolve();
        }, 1500);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        proc.kill('SIGTERM');
      });
    },
  };
}

/**
 * Launch Playwright headless Chrome configured for macOS Metal WebGPU rendering.
 */
export async function launchAgentBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: WEBGPU_CHROME_ARGS,
    });
  } catch (channelErr) {
    console.warn(
      `[agent-harness] System Chrome launch failed (${(channelErr as Error).message}); falling back to bundled Chromium.`,
    );
    return await chromium.launch({
      headless: true,
      args: WEBGPU_CHROME_ARGS,
    });
  }
}

/**
 * Create a Playwright BrowserContext pre-configured with the esbuild/tsx `__name` shim.
 */
export async function createConfiguredContext(
  browser: Browser,
  options: Parameters<Browser['newContext']>[0],
): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  // String script bypasses tsx/esbuild compilation so __name is defined before any page.evaluate runs.
  await context.addInitScript('globalThis.__name = globalThis.__name || function(target) { return target; };');
  return context;
}

/**
 * Attach pageerror, WebGPU-aware console error, and failed-request listeners to a Page.
 */
export function attachRuntimeErrorCollector(page: Page): RuntimeErrorCollector {
  const errors: RuntimeErrorCollector = {
    pageErrors: [],
    consoleErrors: [],
    failedRequests: [],
  };

  page.on('pageerror', (err) => {
    errors.pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    const type = msg.type();
    if (type !== 'error' && type !== 'warning') return;
    const text = msg.text();
    const locUrl = msg.location()?.url ?? '';
    // Ignore third-party Google Analytics tag errors when running offline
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
    if (isThirdPartyAnalyticsUrl(reqUrl)) {
      return;
    }
    errors.failedRequests.push(`${req.method()} ${reqUrl}: ${req.failure()?.errorText ?? 'failed'}`);
  });

  return errors;
}

export function drainRuntimeErrorCount(errors: RuntimeErrorCollector): number {
  const count =
    errors.pageErrors.length + errors.consoleErrors.length + errors.failedRequests.length;
  errors.pageErrors.length = 0;
  errors.consoleErrors.length = 0;
  errors.failedRequests.length = 0;
  return count;
}

/**
 * Wait until `__FRACTAL_DIVER_DEBUG__` and a non-zero `<canvas>` are mounted.
 */
export async function waitForFractalAppReady(page: Page, timeoutMs = 15000): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle };
      const canvas = document.querySelector('canvas');
      if (!w.__FRACTAL_DIVER_DEBUG__ || !canvas) return false;
      const rect = canvas.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    },
    undefined,
    { timeout: timeoutMs },
  );
}

/**
 * Inject or remove the shared stylesheet hiding non-canvas HUD elements for clean captures.
 */
export async function setHudHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate(
    ({ shouldHide, styleId, css }) => {
      const existing = document.getElementById(styleId);
      if (!shouldHide) {
        existing?.remove();
        return;
      }
      if (!existing) {
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = css;
        document.head.appendChild(style);
      }
    },
    { shouldHide: hidden, styleId: HUD_HIDE_STYLE_ID, css: HUD_HIDE_CSS },
  );
}

export async function getDebugState(page: Page): Promise<DebugBridgeState> {
  return await page.evaluate(() => {
    const dbg = (window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle })
      .__FRACTAL_DIVER_DEBUG__;
    if (!dbg) throw new Error('Missing __FRACTAL_DIVER_DEBUG__ bridge on window');
    return dbg.getState();
  });
}

export async function resetDebugView(page: Page, fractalType?: number): Promise<void> {
  await page.evaluate((targetType) => {
    const dbg = (window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle })
      .__FRACTAL_DIVER_DEBUG__;
    if (!dbg) throw new Error('Missing __FRACTAL_DIVER_DEBUG__ bridge on window');
    dbg.resetView(targetType);
  }, fractalType);
}

export async function setDebugView(page: Page, updates: Record<string, unknown>): Promise<void> {
  await page.evaluate((viewUpdates) => {
    const dbg = (window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle })
      .__FRACTAL_DIVER_DEBUG__;
    if (!dbg) throw new Error('Missing __FRACTAL_DIVER_DEBUG__ bridge on window');
    dbg.setView(viewUpdates);
  }, updates);
}

export async function setDebugPanels(
  page: Page,
  panels: { paramsEnabled?: boolean; slicerExpanded?: boolean; debugExpanded?: boolean },
): Promise<void> {
  await page.evaluate((panelUpdates) => {
    const dbg = (window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle })
      .__FRACTAL_DIVER_DEBUG__;
    if (!dbg) throw new Error('Missing __FRACTAL_DIVER_DEBUG__ bridge on window');
    dbg.setPanels(panelUpdates);
  }, panels);
}

/**
 * Sample center 60% crop of a PNG screenshot buffer to detect blackouts and compute luminance stats.
 */
export async function measurePngPixelStats(
  page: Page,
  pngBuffer: Buffer,
  options: { sampleWidth?: number; sampleHeight?: number } = {},
): Promise<PngPixelStats> {
  const dataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
  const sampleWidth = options.sampleWidth ?? 160;
  const sampleHeight = options.sampleHeight ?? 100;

  return await page.evaluate(
    async ({ src, w, h }) => {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to load captured PNG for pixel check'));
        img.src = src;
      });

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D context unavailable');
      ctx.drawImage(
        img,
        img.width * 0.2,
        img.height * 0.2,
        img.width * 0.6,
        img.height * 0.6,
        0,
        0,
        w,
        h,
      );

      const data = ctx.getImageData(0, 0, w, h).data;
      const total = w * h;
      let lit = 0;
      let lumaSum = 0;
      let lumaSqSum = 0;

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (r + g + b > 18) lit += 1;
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lumaSum += luma;
        lumaSqSum += luma * luma;
      }

      const mean = total > 0 ? lumaSum / total : 0;
      const variance = total > 0 ? Math.max(0, lumaSqSum / total - mean * mean) : 0;
      const nonBlackRatio = total > 0 ? Number((lit / total).toFixed(4)) : 0;
      return {
        nonBlackRatio,
        nonBlackPct: Number((nonBlackRatio * 100).toFixed(1)),
        meanLuma: Number(mean.toFixed(1)),
        lumaStdDev: Number(Math.sqrt(variance).toFixed(2)),
        blackout: nonBlackRatio < 0.02,
      };
    },
    { src: dataUrl, w: sampleWidth, h: sampleHeight },
  );
}

/**
 * Create a viewport-bound Playwright context with esbuild `__name` shim and error tracking.
 */
export async function createViewportContext(
  browser: Browser,
  preset: ViewportPreset,
  url: string,
): Promise<{
  context: BrowserContext;
  page: Page;
  errors: RuntimeErrorCollector;
}> {
  const context = await createConfiguredContext(browser, {
    viewport: { width: preset.width, height: preset.height },
    deviceScaleFactor: preset.deviceScaleFactor,
    isMobile: preset.isMobile,
    hasTouch: preset.hasTouch,
  });

  const page = await context.newPage();
  const errors = attachRuntimeErrorCollector(page);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForFractalAppReady(page, 15000);

  return { context, page, errors };
}

/**
 * Wait until camera damping completes and adaptive settled quality locks on the current view.
 */
export async function waitForFractalSettled(
  page: Page,
  options: { timeoutMs?: number; minWaitAfterLockMs?: number } = {},
): Promise<DebugBridgeState> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const minWaitAfterLockMs = options.minWaitAfterLockMs ?? 250;

  await page.waitForFunction(
    () => {
      const dbg = (window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle })
        .__FRACTAL_DIVER_DEBUG__;
      const state = dbg?.getState();
      return Boolean(state && state.isSettledQualityLocked && state.settleTime >= 0.99);
    },
    undefined,
    { timeout: timeoutMs },
  );

  await page.waitForTimeout(minWaitAfterLockMs);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve()),
          ),
        );
      }),
  );

  return await getDebugState(page);
}

/**
 * Audit DOM geometry, landmarks, viewport clipping, and sibling panel collisions.
 */
export async function auditViewportGeometry(
  page: Page,
  preset: ViewportPreset,
): Promise<LayoutAuditReport> {
  const raw = await page.evaluate(() => {
    const issues: Array<{ severity: 'error' | 'warn'; message: string }> = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const horizontalOverflowPx = Math.max(0, document.documentElement.scrollWidth - vw);
    if (horizontalOverflowPx > 1) {
      issues.push({
        severity: 'error',
        message: `Horizontal overflow detected: scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${vw}`,
      });
    }

    const mainEl = document.querySelector('main[data-testid="app-container"]');
    const headerEl = document.querySelector('header');
    const h1Count = document.querySelectorAll('h1').length;
    if (!mainEl) issues.push({ severity: 'error', message: 'Missing <main data-testid="app-container"> landmark.' });
    if (!headerEl) issues.push({ severity: 'error', message: 'Missing <header> landmark.' });
    if (h1Count !== 1) issues.push({ severity: 'error', message: `Expected 1 <h1> heading, found ${h1Count}.` });

    const canvas = document.querySelector('canvas');
    let canvasCoverageRatio = 0;
    if (!canvas) {
      issues.push({ severity: 'error', message: 'Missing <canvas> element.' });
    } else {
      const rect = canvas.getBoundingClientRect();
      canvasCoverageRatio = (rect.width * rect.height) / Math.max(1, vw * vh);
      if (rect.width < vw * 0.95 || rect.height < vh * 0.95) {
        issues.push({
          severity: 'error',
          message: `Canvas size ${Math.round(rect.width)}x${Math.round(rect.height)} does not fill viewport ${vw}x${vh}`,
        });
      }
    }

    const interactiveEls = Array.from(
      document.querySelectorAll('button, [role="combobox"], [role="listbox"], input[type="range"]'),
    );
    for (const el of interactiveEls) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < -2 || r.top < -2 || r.right > vw + 2 || r.bottom > vh + 2) {
        const label =
          el.getAttribute('aria-label') ||
          el.getAttribute('data-testid') ||
          el.textContent?.trim() ||
          el.tagName;
        issues.push({
          severity: 'error',
          message: `Control "${label}" extends past viewport (${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}x${vh})`,
        });
      }
    }

    const toRect = (el: Element | null): RectLike | null => {
      if (!el) return null;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    };

    const panelRects: Record<string, RectLike | null> = {
      parameters: toRect(document.querySelector('[data-testid="parameters-panel"]')),
      slicer: toRect(document.querySelector('[data-testid="slicer-panel"]')),
      debug: toRect(document.querySelector('[data-testid="debug-panel"]')),
      overflow: toRect(document.querySelector('[data-testid="overflow-menu"]')),
      worldGallery: toRect(document.querySelector('[data-testid="world-gallery-panel"]')),
      cameraRail: toRect(document.querySelector('[data-testid="camera-rail"]')),
      mainDock: toRect(document.querySelector('[data-testid="main-controls-group"]')),
      header: toRect(document.querySelector('header')),
    };

    const truncatedWorldTitles: Array<{ label: string; scrollWidth: number; clientWidth: number }> = [];
    if (panelRects.worldGallery) {
      const titleEls = document.querySelectorAll(
        '[data-testid="world-gallery-panel"] [role="option"] span.truncate',
      );
      for (const el of Array.from(titleEls)) {
        const optionLabel = el.closest('[role="option"]')?.getAttribute('aria-label') || el.textContent?.trim() || 'world';
        truncatedWorldTitles.push({
          label: optionLabel,
          scrollWidth: Math.round(el.scrollWidth),
          clientWidth: Math.round(el.clientWidth),
        });
      }
    }

    const helpDialogRect = toRect(document.querySelector('dialog[data-testid="help-dialog"][open]'));
    const helpRows: NamedRect[] = [];
    if (helpDialogRect) {
      if (
        helpDialogRect.left < -2 ||
        helpDialogRect.top < -2 ||
        helpDialogRect.right > vw + 2 ||
        helpDialogRect.bottom > vh + 2
      ) {
        issues.push({
          severity: 'error',
          message: `Help dialog extends past viewport (${Math.round(helpDialogRect.left)},${Math.round(helpDialogRect.top)}..${Math.round(helpDialogRect.right)},${Math.round(helpDialogRect.bottom)} in ${vw}x${vh}).`,
        });
      }
      const rowEls = document.querySelectorAll('dialog[data-testid="help-dialog"][open] dl > div');
      for (let idx = 0; idx < rowEls.length; idx++) {
        const rowEl = rowEls[idx];
        const rowRect = toRect(rowEl);
        if (!rowRect) continue;
        const label = rowEl.querySelector('dt')?.textContent?.trim() || `row-${idx + 1}`;
        helpRows.push({ id: `help-row-${idx}`, label, rect: rowRect });
      }
    }

    return {
      vw,
      vh,
      horizontalOverflowPx,
      canvasCoverageRatio,
      hasMainLandmark: Boolean(mainEl),
      hasHeaderLandmark: Boolean(headerEl),
      h1Count,
      panelRects,
      truncatedWorldTitles,
      helpRows,
      issues,
    };
  });

  const overlapChecks: ReadonlyArray<[string, string, string, string]> = [
    ['parameters', 'Parameter panel', 'slicer', 'Slicer panel'],
    ['parameters', 'Parameter panel', 'debug', 'Debug panel'],
    ['slicer', 'Slicer panel', 'debug', 'Debug panel'],
    ['overflow', 'Overflow menu', 'parameters', 'Parameter panel'],
    ['overflow', 'Overflow menu', 'slicer', 'Slicer panel'],
    ['overflow', 'Overflow menu', 'cameraRail', 'Camera rail'],
    ['worldGallery', 'World gallery', 'mainDock', 'Bottom dock'],
    ['worldGallery', 'World gallery', 'cameraRail', 'Camera rail'],
    ['worldGallery', 'World gallery', 'header', 'Header'],
    ['debug', 'Debug panel', 'cameraRail', 'Camera rail'],
    ['debug', 'Debug panel', 'mainDock', 'Bottom dock'],
    ['mainDock', 'Bottom dock', 'header', 'Header'],
    ['cameraRail', 'Camera rail', 'header', 'Header'],
    ['mainDock', 'Bottom dock', 'cameraRail', 'Camera rail'],
  ];

  for (const [keyA, nameA, keyB, nameB] of overlapChecks) {
    const a = raw.panelRects[keyA];
    const b = raw.panelRects[keyB];
    if (a && b && rectsOverlap(a, b, 1)) {
      raw.issues.push({
        severity: 'error',
        message: `${nameA} overlaps ${nameB} (${raw.vw}x${raw.vh}).`,
      });
    }
  }

  for (const title of raw.truncatedWorldTitles) {
    if (isHorizontallyTruncated(title.scrollWidth, title.clientWidth, 1)) {
      raw.issues.push({
        severity: 'error',
        message: `World card title "${title.label}" is horizontally truncated (${title.scrollWidth}px > ${title.clientWidth}px in ${raw.vw}x${raw.vh}).`,
      });
    }
  }

  for (const [rowA, rowB] of findPairwiseOverlaps(raw.helpRows, 1)) {
    raw.issues.push({
      severity: 'error',
      message: `Help dialog row "${rowA.label}" overlaps "${rowB.label}" (${raw.vw}x${raw.vh}).`,
    });
  }

  const hasErrors = raw.issues.some((i) => i.severity === 'error');
  return {
    viewport: preset.name,
    passed: !hasErrors,
    horizontalOverflowPx: raw.horizontalOverflowPx,
    canvasCoverageRatio: raw.canvasCoverageRatio,
    hasMainLandmark: raw.hasMainLandmark,
    hasHeaderLandmark: raw.hasHeaderLandmark,
    h1Count: raw.h1Count,
    issues: raw.issues,
  };
}

export interface PwaOfflineReport {
  passed: boolean;
  swScriptUrl: string | null;
  cacheKeys: string[];
  offlineSettled: boolean;
  issues: string[];
}

/**
 * Verify end-to-end Service Worker registration, precaching, and 100% offline WebGPU boot/settle.
 */
export async function verifyPwaOfflineReadiness(
  browser: Browser,
  url: string,
): Promise<PwaOfflineReport> {
  const { context, page, errors } = await createViewportContext(
    browser,
    VIEWPORT_PRESETS.desktop,
    url,
  );
  const issues: string[] = [];
  let swScriptUrl: string | null = null;
  let cacheKeys: string[] = [];
  let offlineSettled = false;

  try {
    await page.waitForFunction(
      async () => {
        if (!('serviceWorker' in navigator)) return false;
        const reg = await navigator.serviceWorker.ready;
        return Boolean(reg.active);
      },
      undefined,
      { timeout: 12000 },
    );

    // Ensure controller is attached (clients.claim runs asynchronously after install)
    const hasController = await page
      .waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, {
        timeout: 4000,
      })
      .then(() => true)
      .catch(() => false);

    if (!hasController) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, {
        timeout: 8000,
      });
    }

    const swInfo = await page.evaluate(async () => ({
      scriptUrl: navigator.serviceWorker.controller?.scriptURL ?? null,
      cacheKeys: typeof caches !== 'undefined' ? await caches.keys() : [],
    }));
    swScriptUrl = swInfo.scriptUrl;
    cacheKeys = swInfo.cacheKeys;

    if (!swScriptUrl || !swScriptUrl.endsWith('/sw.js')) {
      issues.push(`Expected controller ending in /sw.js, got "${String(swScriptUrl)}".`);
    }
    if (!cacheKeys.some((k) => k.startsWith('fractal-diver-'))) {
      issues.push(`Expected fractal-diver-* precache key, got [${cacheKeys.join(', ')}].`);
    }

    // Switch context completely offline, reload cold, and verify settled WebGPU rendering
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    await waitForFractalAppReady(page, 15000);
    await waitForFractalSettled(page);

    // Navigate offline to a shared V2 #v= URL carrying non-default params, custom colors, & flipped slicer
    const nonDefaultPayload = {
      v: 2,
      f: 'mandelbox',
      p: [0.1, -0.05, -0.5],
      d: 0.5,
      params: {
        param1: 1.85,
        param2: 0.25,
        param3: 1.2,
      },
      r: {
        baseColor: '#11ccaa',
        accentColor: '#ff4488',
        flags: { slicerInvert: true },
      },
      s: [1, 1, -0.35],
      m: 1,
    };
    const encodedHash = `#v=${Buffer.from(JSON.stringify(nonDefaultPayload), 'utf8').toString('base64url')}`;
    const baseOriginUrl = new URL('/', url).toString();
    await page.goto(`${baseOriginUrl}${encodedHash}`, {
      waitUntil: 'domcontentloaded',
      timeout: 15000,
    });
    await page.waitForFunction(
      () => {
        const dbg = (window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle })
          .__FRACTAL_DIVER_DEBUG__;
        return dbg?.getState?.()?.fractalType === 4;
      },
      undefined,
      { timeout: 15000 },
    );
    await waitForFractalSettled(page);

    const restoredCheck = await page.evaluate(async () => {
      const dbg = (window as unknown as { __FRACTAL_DIVER_DEBUG__?: DebugBridgeHandle })
        .__FRACTAL_DIVER_DEBUG__;
      const state = dbg?.getState?.() ?? null;
      const cacheEntryUrls: string[] = [];
      if (typeof caches !== 'undefined') {
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          const reqs = await cache.keys();
          for (const req of reqs) {
            cacheEntryUrls.push(req.url);
          }
        }
      }
      const flyPressed = document
        .querySelector('[data-testid="fly-mode-btn"]')
        ?.getAttribute('aria-pressed');
      const railNavMode = document
        .querySelector('[data-testid="camera-rail"]')
        ?.getAttribute('data-nav-mode');
      return { state, cacheEntryUrls, flyPressed, railNavMode };
    });

    const restoredView = restoredCheck.state?.view;
    if (
      restoredCheck.state?.fractalType !== 4 ||
      !restoredView ||
      Math.abs(restoredView.parameters.param1 - 1.85) > 1e-6 ||
      Math.abs(restoredView.parameters.param2 - 0.25) > 1e-6 ||
      Math.abs(restoredView.parameters.param3 - 1.2) > 1e-6 ||
      restoredView.parameters.baseColor !== '#11ccaa' ||
      restoredView.parameters.accentColor !== '#ff4488' ||
      restoredView.slicer.enabled !== true ||
      restoredView.slicer.axis !== 1 ||
      Math.abs(restoredView.slicer.offset - -0.35) > 1e-6 ||
      restoredView.renderConfig?.flags?.slicerInvert !== true ||
      restoredCheck.flyPressed !== 'true' ||
      restoredCheck.railNavMode !== 'fly'
    ) {
      issues.push(
        `Offline #v= non-default restoration mismatch: ${JSON.stringify({
          state: restoredCheck.state,
          flyPressed: restoredCheck.flyPressed,
          railNavMode: restoredCheck.railNavMode,
        })}`,
      );
    }

    const pollutedCacheEntries = restoredCheck.cacheEntryUrls.filter((u) => u.includes('#v='));
    if (pollutedCacheEntries.length > 0) {
      issues.push(`Service Worker caches polluted with #v=: ${pollutedCacheEntries.join(', ')}`);
    }

    offlineSettled = true;

    if (errors.pageErrors.length > 0) {
      issues.push(`Offline pageErrors: ${errors.pageErrors.join(' | ')}`);
    }
    if (errors.failedRequests.length > 0) {
      issues.push(`Offline failedRequests: ${errors.failedRequests.join(' | ')}`);
    }
    const nonGaConsoleErrors = errors.consoleErrors.filter(
      (msg) => !msg.includes('Failed to load resource: net::ERR_INTERNET_DISCONNECTED'),
    );
    if (nonGaConsoleErrors.length > 0) {
      issues.push(`Offline consoleErrors: ${nonGaConsoleErrors.join(' | ')}`);
    }
  } catch (err) {
    issues.push(`PWA offline verification threw: ${(err as Error).message}`);
  } finally {
    await context.close().catch(() => {});
  }

  return {
    passed: issues.length === 0 && offlineSettled,
    swScriptUrl,
    cacheKeys,
    offlineSettled,
    issues,
  };
}

/**
 * Run an automation session managing preview HTTP server + Chromium browser cleanup reliably.
 */
export async function withHarnessSession<T>(
  options: { repoRoot?: string; port?: number; lan?: boolean; skipDistCheck?: boolean },
  fn: (ctx: { server: PreviewServerHandle; browser: Browser }) => Promise<T>,
): Promise<T> {
  const server = await startPreviewServer(options);
  const browser = await launchAgentBrowser();
  const handleSignal = () => {
    void browser.close().catch(() => {});
    void server.close().catch(() => {});
    process.exit(130);
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  try {
    return await fn({ server, browser });
  } finally {
    process.removeListener('SIGINT', handleSignal);
    process.removeListener('SIGTERM', handleSignal);
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
