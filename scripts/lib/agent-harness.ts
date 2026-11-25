import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '../..');

export const WEBGPU_CHROME_ARGS = [
  '--use-angle=metal',
  '--enable-gpu-rasterization',
  '--ignore-gpu-blocklist',
  '--enable-unsafe-webgpu',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
];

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

/**
 * Parse a comma-separated `--viewports` CLI spec (`quick`, `all`, preset names, or `WxH`).
 */
export function parseViewportSpec(spec = 'quick'): ViewportPreset[] {
  const normalized = spec.trim().toLowerCase();
  if (!normalized || normalized === 'quick') {
    return [VIEWPORT_PRESETS.mobile, VIEWPORT_PRESETS.desktop];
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
      text.includes('Failed to load resource: net::ERR_NAME_NOT_RESOLVED')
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

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __FRACTAL_DIVER_DEBUG__?: { getState?: () => unknown } };
      const canvas = document.querySelector('canvas');
      if (!w.__FRACTAL_DIVER_DEBUG__ || !canvas) return false;
      const rect = canvas.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    },
    undefined,
    { timeout: 15000 },
  );

  return { context, page, errors };
}

/**
 * Wait until camera damping completes and adaptive settled quality locks on the current view.
 */
export async function waitForFractalSettled(
  page: Page,
  options: { timeoutMs?: number; minWaitAfterLockMs?: number } = {},
): Promise<Record<string, unknown>> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const minWaitAfterLockMs = options.minWaitAfterLockMs ?? 250;

  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        __FRACTAL_DIVER_DEBUG__?: {
          getState: () => {
            isSettledQualityLocked: boolean;
            settleTime: number;
          };
        };
      };
      const state = w.__FRACTAL_DIVER_DEBUG__?.getState();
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

  return await page.evaluate(() => {
    const w = window as unknown as {
      __FRACTAL_DIVER_DEBUG__: { getState: () => Record<string, unknown> };
    };
    return w.__FRACTAL_DIVER_DEBUG__.getState();
  });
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

    const panelA = document.querySelector('[data-testid="parameters-panel"]')?.getBoundingClientRect();
    const panelB = document.querySelector('[data-testid="slicer-panel"]')?.getBoundingClientRect();
    if (panelA && panelB) {
      const overlaps = !(
        panelA.right <= panelB.left ||
        panelA.left >= panelB.right ||
        panelA.bottom <= panelB.top ||
        panelA.top >= panelB.bottom
      );
      if (overlaps) {
        issues.push({
          severity: 'error',
          message: 'Parameter panel overlaps Slicer panel.',
        });
      }
    }

    return {
      horizontalOverflowPx,
      canvasCoverageRatio,
      hasMainLandmark: Boolean(mainEl),
      hasHeaderLandmark: Boolean(headerEl),
      h1Count,
      issues,
    };
  });

  const hasErrors = raw.issues.some((i) => i.severity === 'error');
  return {
    viewport: preset.name,
    passed: !hasErrors,
    ...raw,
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
    await page.waitForFunction(
      () => {
        const w = window as unknown as { __FRACTAL_DIVER_DEBUG__?: { getState?: () => unknown } };
        const canvas = document.querySelector('canvas');
        return Boolean(w.__FRACTAL_DIVER_DEBUG__ && canvas);
      },
      undefined,
      { timeout: 15000 },
    );
    await waitForFractalSettled(page);

    // Navigate offline to a shared #v= URL carrying non-default params, custom colors, & flipped slicer
    const nonDefaultPayload = {
      f: 4,
      p: [0.1, -0.05, -0.5],
      d: 0.5,
      q: [0, 0, 0, 1],
      m: [1.85, 0.25, 1.2, 0],
      c: ['#11ccaa', '#ff4488'],
      s: [1, 1, -0.35],
    };
    const encodedHash = `#v=${Buffer.from(JSON.stringify(nonDefaultPayload), 'utf8').toString('base64url')}`;
    const baseOriginUrl = new URL('/', url).toString();
    await page.goto(`${baseOriginUrl}${encodedHash}`, {
      waitUntil: 'domcontentloaded',
      timeout: 15000,
    });
    await page.waitForFunction(
      () => {
        const w = window as unknown as {
          __FRACTAL_DIVER_DEBUG__?: { getState?: () => { fractalType?: number } };
        };
        return w.__FRACTAL_DIVER_DEBUG__?.getState?.()?.fractalType === 4;
      },
      undefined,
      { timeout: 15000 },
    );
    await waitForFractalSettled(page);

    const restoredCheck = await page.evaluate(async () => {
      const w = window as unknown as {
        __FRACTAL_DIVER_DEBUG__?: {
          getState?: () => {
            fractalType: number;
            view: {
              parameters: {
                param1: number;
                param2: number;
                param3: number;
                baseColor?: string;
                accentColor?: string;
              };
              slicer: { enabled: boolean; axis: number; offset: number };
            } | null;
          };
        };
      };
      const state = w.__FRACTAL_DIVER_DEBUG__?.getState?.() ?? null;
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
      return { state, cacheEntryUrls };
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
      Math.abs(restoredView.slicer.offset - -0.35) > 1e-6
    ) {
      issues.push(
        `Offline #v= non-default restoration mismatch: ${JSON.stringify(restoredCheck.state)}`,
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
