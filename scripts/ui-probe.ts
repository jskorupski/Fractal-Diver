import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import {
  REPO_ROOT,
  auditViewportGeometry,
  createConfiguredContext,
  createViewportContext,
  measurePngPixelStats,
  parseViewportSpec,
  resetDebugView,
  setDebugPanels,
  setDebugView,
  setHudHidden,
  verifyPwaOfflineReadiness,
  waitForFractalSettled,
  withHarnessSession,
  type DebugBridgeState,
  type LayoutAuditReport,
  type PngPixelStats,
  type PwaOfflineReport,
  type RuntimeErrorCollector,
  type ViewportPreset,
} from './lib/agent-harness.js';
import {
  BUILTIN_SCENES,
  DEFAULT_SCENES,
  VALID_PANELS,
  expandSceneSpec,
} from './lib/scene-spec.js';
import { FRACTAL_NAMES } from '../src/constants/fractals.js';
import {
  DEFAULT_REMOTE_PREVIEW_MAX_BYTES,
  ensureRemoteSafePreviewImage,
  formatByteSize,
} from './lib/preview-image-limit.js';

export { expandSceneSpec };

export type PixelStats = Pick<PngPixelStats, 'nonBlackRatio' | 'lumaStdDev' | 'blackout'>;

export interface ProbeCaptureRecord {
  scene: string;
  viewport: string;
  file: string;
  settledState: DebugBridgeState;
  audit: LayoutAuditReport | null;
  errors: RuntimeErrorCollector;
  pixelStats?: PixelStats;
}

interface CliOptions {
  scenes: string[];
  viewports: ViewportPreset[];
  outDir: string;
  port: number;
  prefix: string;
  lan: boolean;
  skipDistCheck: boolean;
  strictAudit: boolean;
  viewJson: Record<string, unknown> | null;
  panels: string[];
  contactSheet: boolean;
  pwaCheck: boolean;
  compressPreviews: boolean;
  maxPreviewBytes: number;
}

function printHelp(): void {
  const knownFractals = Object.entries(FRACTAL_NAMES)
    .map(([id, name]) => `fractal-${id} (${name})`)
    .join(', ');

  console.log(`
Fractal Diver UI & WebGPU Visual Probe

Usage:
  npm run probe:ui -- [options]

Options:
  --scene <list>        Comma-separated scenes: catalog, fractal-<id>, or built-ins
                        (${Array.from(BUILTIN_SCENES).join(', ')})
                        Fractals: ${knownFractals}
                        Default: ${DEFAULT_SCENES.join(',')} (or "custom" when --view-json is set)
  --viewports <spec>    quick (mobile,desktop), responsive (incl. mobile-landscape 844x390), all, preset names (mobile,mobile-landscape,tablet,desktop,wide), or WxH
                        Default: quick
  --out-dir <path>      Output directory for screenshots, contact sheet, and probe-report.json
                        Default: test-results/ui-probe
  --view-json <json>    JSON object passed to window.__FRACTAL_DIVER_DEBUG__.setView(...)
  --panels <list>       Comma-separated HUD panels to open: params,slicer,debug
  --no-contact-sheet    Disable generating probe-contact-sheet.png when >= 2 captures run
  --no-compress-previews Disable auto-compressing oversized preview PNGs (> 1.4 MB) to JPEG
  --max-preview-bytes <n> Byte ceiling for auto-compressing preview outputs (Default: ${DEFAULT_REMOTE_PREVIEW_MAX_BYTES})
  --skip-pwa-check      Skip offline Service Worker & PWA readiness check
  --port <number>       Base local preview port (Default: 4180)
  --prefix <string>     Optional filename prefix (e.g. "after-")
  --lan                 Bind preview server on 0.0.0.0
  --skip-dist-check     Skip dist/ freshness check
  --no-strict-audit     Record layout or blackout issues without non-zero exit code
  --help                Show this help text
`);
}

function parseArgs(argv: string[]): CliOptions {
  let sceneArg = DEFAULT_SCENES.join(',');
  let sceneExplicit = false;
  let viewportsArg = 'quick';
  let outDir = path.join(REPO_ROOT, 'test-results', 'ui-probe');
  let port = 4180;
  let prefix = '';
  let lan = false;
  let skipDistCheck = false;
  let strictAudit = true;
  let viewJson: Record<string, unknown> | null = null;
  let panels: string[] = [];
  let contactSheet = true;
  let pwaCheck = true;
  let compressPreviews = true;
  let maxPreviewBytes = DEFAULT_REMOTE_PREVIEW_MAX_BYTES;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--scene') {
      sceneArg = argv[++i] ?? '';
      sceneExplicit = true;
    } else if (arg === '--viewports') {
      viewportsArg = argv[++i] ?? 'quick';
    } else if (arg === '--out-dir') {
      outDir = path.resolve(argv[++i] ?? outDir);
    } else if (arg === '--port') {
      port = Number(argv[++i] ?? '4180');
    } else if (arg === '--prefix') {
      prefix = argv[++i] ?? '';
    } else if (arg === '--view-json') {
      const raw = argv[++i];
      if (!raw) throw new Error('--view-json requires a JSON string argument.');
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('--view-json must parse to a JSON object.');
      }
      viewJson = parsed as Record<string, unknown>;
    } else if (arg === '--panels') {
      const raw = argv[++i] ?? '';
      const tokens = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      for (const t of tokens) {
        if (!VALID_PANELS.has(t)) {
          throw new Error(`Unknown panel "${t}". Valid panels: params, slicer, debug.`);
        }
      }
      panels = tokens;
    } else if (arg === '--no-contact-sheet') {
      contactSheet = false;
    } else if (arg === '--no-compress-previews') {
      compressPreviews = false;
    } else if (arg === '--max-preview-bytes') {
      const parsedMax = Number(argv[++i]);
      if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
        throw new Error('--max-preview-bytes must be a positive integer.');
      }
      maxPreviewBytes = Math.floor(parsedMax);
    } else if (arg === '--skip-pwa-check') {
      pwaCheck = false;
    } else if (arg === '--lan') {
      lan = true;
    } else if (arg === '--skip-dist-check') {
      skipDistCheck = true;
    } else if (arg === '--no-strict-audit') {
      strictAudit = false;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  const resolvedSceneArg = !sceneExplicit && viewJson ? '' : sceneArg;
  const scenes = expandSceneSpec(resolvedSceneArg, Boolean(viewJson));

  return {
    scenes,
    viewports: parseViewportSpec(viewportsArg),
    outDir,
    port,
    prefix,
    lan,
    skipDistCheck,
    strictAudit,
    viewJson,
    panels,
    contactSheet,
    pwaCheck,
    compressPreviews,
    maxPreviewBytes,
  };
}

async function applyScene(
  page: Page,
  scene: string,
  options: { viewJson: Record<string, unknown> | null; panels: string[] },
): Promise<DebugBridgeState> {
  const openListbox = page.getByRole('listbox');
  if (await openListbox.isVisible().catch(() => false)) {
    await page.keyboard.press('Escape');
    await openListbox.waitFor({ state: 'hidden', timeout: 2000 }).catch(() => {});
  }

  // Always start from clean panels and hidden override stylesheet reset
  await setHudHidden(page, false);
  await setDebugPanels(page, { paramsEnabled: false, slicerExpanded: false, debugExpanded: false });
  await resetDebugView(page, 0);

  if (scene.startsWith('fractal-')) {
    const id = Number(scene.slice('fractal-'.length));
    await resetDebugView(page, id);
  } else if (scene === 'mandelbox') {
    await setDebugView(page, {
      fractalType: 4,
      zoom: 0.23,
      offset: [-0.6, 0.04, 0.45],
      rotationEuler: [0.38, 0.66, -0.09],
      parameters: {
        param1: 1.92,
        param2: 0.22,
        param3: 1.0,
        baseColor: '#ec4899',
        accentColor: '#22d3ee',
      },
    });
  } else if (scene === 'mandelbulb') {
    await setDebugView(page, {
      fractalType: 0,
      zoom: 0.68,
      rotationEuler: [0.22, -0.45, 0.08],
    });
  } else if (scene === 'parameters') {
    await page.getByTestId('sculpt-toggle').click();
    await page.locator('[data-testid="parameters-panel"]').waitFor({ state: 'visible', timeout: 5000 });
  } else if (scene === 'slicer') {
    await page.getByTestId('slicer-toggle').click();
    await page.locator('[data-testid="slicer-panel"]').waitFor({ state: 'visible', timeout: 5000 });
    const axisBtn = page.getByRole('button', { name: 'Y', exact: true });
    if (await axisBtn.isVisible()) {
      await axisBtn.click();
    }
  } else if (scene === 'debug') {
    await setDebugPanels(page, { debugExpanded: true });
    await page.getByText(/Engine Telemetry/i).waitFor({ state: 'visible', timeout: 5000 });
  } else if (scene === 'deep') {
    await setDebugView(page, {
      fractalType: 0,
      position: [-1.8231067379119868e-8, 1.3230474770219393e-8, -1.1040895382044338],
      focusDist: 5.0 / 3500.0,
    });
    await setDebugPanels(page, { debugExpanded: true });
    await page.getByTestId('df64-kernel-badge').waitFor({ state: 'visible', timeout: 5000 });
  } else if (scene === 'view-peel') {
    await setDebugView(page, {
      fractalType: 5,
      zoom: 1.5,
      slicer: { enabled: true, axis: 3, offset: 0.1 },
    });
    await setDebugPanels(page, { slicerExpanded: true });
    await page.locator('[data-testid="slicer-panel"]').waitFor({ state: 'visible', timeout: 5000 });
  } else if (scene === 'fly') {
    const flyModeBtn = page.getByTestId('fly-mode-btn');
    if ((await flyModeBtn.getAttribute('aria-pressed')) !== 'true') {
      await flyModeBtn.click();
      await page.getByTestId('fly-forward-btn').waitFor({ state: 'visible', timeout: 5000 });
    }
  } else if (scene === 'share-restore') {
    const payload = {
      v: 2,
      f: 'mandelbox',
      p: [0.1, -0.05, -3.5],
      d: 2.5,
      params: { param1: 1.9, param2: 0.24, param3: 1.1 },
      r: { baseColor: '#11ccaa', accentColor: '#ff4488', lighting: { keyIntensity: 1.3 } },
      s: [1, 1, -0.25],
    };
    const hash = `#v=${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
    const originUrl = new URL('/', page.url()).toString();
    await page.goto(`${originUrl}${hash}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForFunction(
      () => {
        const dbg = (window as unknown as {
          __FRACTAL_DIVER_DEBUG__?: { getState: () => { fractalType: number } };
        }).__FRACTAL_DIVER_DEBUG__;
        return dbg?.getState?.()?.fractalType === 4;
      },
      undefined,
      { timeout: 15000 },
    );
  } else if (scene === 'hud-hidden') {
    await setDebugView(page, {
      fractalType: 4,
      zoom: 0.23,
      offset: [-0.6, 0.04, 0.45],
      rotationEuler: [0.38, 0.66, -0.09],
      parameters: {
        param1: 1.92,
        param2: 0.22,
        param3: 1.0,
        baseColor: '#ec4899',
        accentColor: '#22d3ee',
      },
    });
    await setHudHidden(page, true);
  }

  if (options.viewJson) {
    await setDebugView(page, options.viewJson);
  }

  if (options.panels.length > 0) {
    if (options.panels.includes('slicer')) {
      await setDebugView(page, { slicer: { enabled: true } });
    }
    await setDebugPanels(page, {
      ...(options.panels.includes('params') ? { paramsEnabled: true } : {}),
      ...(options.panels.includes('slicer') ? { slicerExpanded: true } : {}),
      ...(options.panels.includes('debug') ? { debugExpanded: true } : {}),
    });
  }

  const settledState = await waitForFractalSettled(page);
  if (scene === 'select-open') {
    await page.getByRole('combobox').click();
    await page.getByRole('listbox').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(180);
  }
  return settledState;
}

interface CapturedArtifact {
  record: ProbeCaptureRecord;
  png: Buffer;
  runtimeErrorCount: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function renderContactSheet(
  page: Page,
  items: CapturedArtifact[],
  outPath: string,
): Promise<void> {
  const cardsHtml = items
    .map(({ record, png, runtimeErrorCount }) => {
      const stats = record.pixelStats ?? { nonBlackRatio: 0, lumaStdDev: 0, blackout: true };
      const auditOk = record.audit ? record.audit.passed : true;
      const ok = auditOk && !stats.blackout && runtimeErrorCount === 0;
      const statusText = ok ? 'ok' : 'FAIL';
      const statusColor = ok ? '#5eead4' : '#fda4af';
      const borderColor = ok ? '#1e293b' : '#be123c';
      const litPct = Math.round(stats.nonBlackRatio * 100);
      const dprLabel = String(record.settledState.dpr ?? '?');
      const fractalSuffix = record.scene.startsWith('fractal-')
        ? ` (${FRACTAL_NAMES[record.scene.slice('fractal-'.length)] ?? ''})`
        : '';
      const label = `${record.scene}${fractalSuffix} • ${record.viewport} • dpr=${dprLabel} • lit=${litPct}% • `;

      return `
        <div style="background:#0f172a;border:1px solid ${borderColor};border-radius:10px;overflow:hidden;display:flex;flex-direction:column;">
          <div style="padding:10px 14px;border-bottom:1px solid #1e293b;font-size:12px;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;">
            <span>${escapeHtml(label)}<strong style="color:${statusColor};">${statusText}</strong></span>
          </div>
          <div style="background:#020617;padding:10px;display:flex;align-items:center;justify-content:center;">
            <img src="data:image/png;base64,${png.toString('base64')}" style="width:100%;max-height:520px;object-fit:contain;display:block;border-radius:6px;" />
          </div>
        </div>
      `;
    })
    .join('');

  await page.setContent(`
    <!doctype html>
    <html>
      <body style="margin:0;padding:28px;background:#060911;color:#e2e8f0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        <h2 style="margin:0 0 18px;font-size:16px;color:#67e8f9;letter-spacing:0.08em;">
          FRACTAL DIVER — VISUAL PROBE CONTACT SHEET (${items.length} captures)
        </h2>
        <div style="display:grid;grid-template-columns:repeat(2,560px);gap:20px;">
          ${cardsHtml}
        </div>
      </body>
    </html>
  `);

  await page.screenshot({ path: outPath, fullPage: true, type: 'png' });
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.outDir, { recursive: true });

  const captured: CapturedArtifact[] = [];
  let pwaOffline: PwaOfflineReport | null = null;
  let hasFailures = false;

  await withHarnessSession(
    {
      port: opts.port,
      lan: opts.lan,
      skipDistCheck: opts.skipDistCheck,
    },
    async ({ server, browser }) => {
      console.log(`[ui-probe] Preview server listening on ${server.url}`);
      for (const viewport of opts.viewports) {
        const { context, page, errors } = await createViewportContext(browser, viewport, server.url);
        try {
          for (const scene of opts.scenes) {
            const settledState = await applyScene(page, scene, {
              viewJson: opts.viewJson,
              panels: opts.panels,
            });
            const audit =
              scene === 'hud-hidden' ? null : await auditViewportGeometry(page, viewport);

            const filename = `${opts.prefix}${scene}--${viewport.name}.png`;
            let filePath = path.join(opts.outDir, filename);
            const png = await page.screenshot({ path: filePath, type: 'png' });
            if (opts.compressPreviews) {
              const checked = ensureRemoteSafePreviewImage(filePath, {
                maxBytes: opts.maxPreviewBytes,
                replace: true,
              });
              if (checked.status === 'compressed') {
                console.log(
                  `[ui-probe] compressed oversized preview ${filename} (${formatByteSize(checked.originalBytes)} -> ${formatByteSize(checked.finalBytes)}) -> ${path.basename(checked.previewPath)}`,
                );
                filePath = checked.previewPath;
              }
            }

            const snapshotErrors: RuntimeErrorCollector = {
              pageErrors: [...errors.pageErrors],
              consoleErrors: [...errors.consoleErrors],
              failedRequests: [...errors.failedRequests],
            };
            errors.pageErrors.length = 0;
            errors.consoleErrors.length = 0;
            errors.failedRequests.length = 0;

            const runtimeErrorCount =
              snapshotErrors.pageErrors.length +
              snapshotErrors.consoleErrors.length +
              snapshotErrors.failedRequests.length;
            const auditFailed = Boolean(audit && !audit.passed);
            if (runtimeErrorCount > 0 || (opts.strictAudit && auditFailed)) {
              hasFailures = true;
            }

            const record: ProbeCaptureRecord = {
              scene,
              viewport: viewport.name,
              file: filePath,
              settledState,
              audit,
              errors: snapshotErrors,
            };
            captured.push({ record, png, runtimeErrorCount });

            console.log(
              `[ui-probe] captured ${filename} (dpr=${String(settledState.dpr)}, settle=${String(settledState.settleTime)}, audit=${audit ? (audit.passed ? 'ok' : 'FAIL') : 'skipped'}, runtimeErrors=${runtimeErrorCount})`,
            );
            if (audit && !audit.passed) {
              for (const issue of audit.issues) {
                console.warn(`  [${issue.severity}] ${issue.message}`);
              }
            }
          }
        } finally {
          await context.close();
        }
      }

      if (captured.length > 0) {
        const utilContext = await createConfiguredContext(browser, {
          viewport: { width: 1240, height: 800 },
          deviceScaleFactor: 1,
        });
        try {
          const utilPage = await utilContext.newPage();
          for (const item of captured) {
            const fullStats = await measurePngPixelStats(utilPage, item.png);
            const stats: PixelStats = {
              nonBlackRatio: fullStats.nonBlackRatio,
              lumaStdDev: fullStats.lumaStdDev,
              blackout: fullStats.blackout,
            };
            item.record.pixelStats = stats;
            const basename = path.basename(item.record.file);
            if (stats.blackout) {
              console.warn(
                `[WARN] BLACKOUT_DETECTED on ${basename} (nonBlackRatio=${stats.nonBlackRatio}, lumaStdDev=${stats.lumaStdDev})`,
              );
              if (opts.strictAudit) {
                hasFailures = true;
              }
            }
          }

          if (opts.contactSheet && captured.length >= 2) {
            const rawSheetPath = path.join(opts.outDir, `${opts.prefix}probe-contact-sheet.png`);
            await renderContactSheet(utilPage, captured, rawSheetPath);
            let finalSheetPath = rawSheetPath;
            if (opts.compressPreviews) {
              const checked = ensureRemoteSafePreviewImage(rawSheetPath, {
                maxBytes: opts.maxPreviewBytes,
                replace: true,
              });
              if (checked.status === 'compressed') {
                finalSheetPath = checked.previewPath;
                console.log(
                  `[ui-probe] compressed oversized contact sheet (${formatByteSize(checked.originalBytes)} -> ${formatByteSize(checked.finalBytes)}) -> ${finalSheetPath}`,
                );
              }
            }
            console.log(`[ui-probe] wrote contact sheet -> ${finalSheetPath}`);
          }
        } finally {
          await utilContext.close();
        }
      }

      if (opts.pwaCheck) {
        pwaOffline = await verifyPwaOfflineReadiness(browser, server.url);
        console.log(
          `[ui-probe] pwa offline check: ${pwaOffline.passed ? 'ok' : 'FAIL'} (caches=${pwaOffline.cacheKeys.length}, controller=${pwaOffline.swScriptUrl ?? 'none'})`,
        );
        if (!pwaOffline.passed) {
          for (const issue of pwaOffline.issues) {
            console.warn(`  [pwa] ${issue}`);
          }
          if (opts.strictAudit) {
            hasFailures = true;
          }
        }
      }
    },
  );

  const captures = captured.map((c) => c.record);
  const reportPath = path.join(opts.outDir, `${opts.prefix}probe-report.json`);
  fs.writeFileSync(
    reportPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), captures, pwaOffline }, null, 2),
  );
  console.log(`[ui-probe] wrote report -> ${reportPath}`);

  if (hasFailures) {
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error('[ui-probe] fatal:', err);
    process.exit(1);
  });
}
