import fs from 'node:fs';
import path from 'node:path';
import type { Browser } from '@playwright/test';
import {
  REPO_ROOT,
  createConfiguredContext,
  createViewportContext,
  launchAgentBrowser,
  startPreviewServer,
  waitForFractalSettled,
  type PreviewServerHandle,
} from './lib/agent-harness.js';

interface ParsedPath {
  d: string;
  fill: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface CliOptions {
  outDir: string;
  port: number;
  skipDistCheck: boolean;
  ogSource: string;
  captureLiveOg: boolean;
}

function printHelp(): void {
  console.log(`
Fractal Diver Icon & Social Preview Generator

Usage:
  npm run generate:icons -- [options]

Options:
  --out-dir <path>    Directory for verification contact sheet (Default: test-results/icons)
  --og-source <path>  Source image for og-image.jpg (Default: scripts/assets/og-hero-source.jpg)
  --capture-live-og   Capture live WebGPU Mandelbox instead of compositing --og-source
  --port <number>     Base local preview port for WebGPU capture (Default: 4182)
  --skip-dist-check   Skip dist/ freshness check
  --help              Show this help text
`);
}

function parseArgs(argv: string[]): CliOptions {
  let outDir = path.join(REPO_ROOT, 'test-results', 'icons');
  let port = 4182;
  let skipDistCheck = false;
  let ogSource = path.join(REPO_ROOT, 'scripts', 'assets', 'og-hero-source.jpg');
  let captureLiveOg = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--out-dir') {
      outDir = path.resolve(argv[++i] ?? outDir);
    } else if (arg === '--og-source') {
      ogSource = path.resolve(argv[++i] ?? ogSource);
    } else if (arg === '--capture-live-og') {
      captureLiveOg = true;
    } else if (arg === '--port') {
      port = Number(argv[++i] ?? '4182');
    } else if (arg === '--skip-dist-check') {
      skipDistCheck = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return { outDir, port, skipDistCheck, ogSource, captureLiveOg };
}

function parseLogoPaths(svgSource: string): {
  diamondPaths: ParsedPath[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
} {
  const pathTagRegex = /<path\b([^>]*)\/>/gi;
  const parsed: ParsedPath[] = [];
  let match: RegExpExecArray | null;

  while ((match = pathTagRegex.exec(svgSource)) !== null) {
    const attrs = match[1];
    const dMatch = /\bd="([^"]+)"/i.exec(attrs);
    const fillMatch = /\bfill="([^"]+)"/i.exec(attrs);
    if (!dMatch || !fillMatch) continue;

    const d = dMatch[1];
    const fill = fillMatch[1];
    const nums = d.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi);
    if (!nums || nums.length < 2) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = Number(nums[i]);
      const y = Number(nums[i + 1]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    parsed.push({ d, fill, minX, maxX, minY, maxY });
  }

  // Filter out index 0 background rect mask (spans nearly entire 1024x1024 viewBox)
  // and bottom wordmark glyphs ("FRACTAL DIVER" at y >= 740).
  const diamondPaths = parsed.filter((p) => {
    const spanW = p.maxX - p.minX;
    const spanH = p.maxY - p.minY;
    if (spanW > 900 && spanH > 900) return false;
    if (p.minY >= 740) return false;
    return true;
  });

  if (diamondPaths.length === 0) {
    throw new Error('Could not isolate diamond mark paths from scripts/assets/logo.svg');
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of diamondPaths) {
    if (p.minX < minX) minX = p.minX;
    if (p.maxX > maxX) maxX = p.maxX;
    if (p.minY < minY) minY = p.minY;
    if (p.maxY > maxY) maxY = p.maxY;
  }

  return { diamondPaths, bounds: { minX, maxX, minY, maxY } };
}

function pointToLineDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { dist: number; t: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return { dist: Math.hypot(px - ax, py - ay), t: 0 };
  }
  const t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return { dist: Math.hypot(px - projX, py - projY), t };
}

function quantizeHexColor(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  // Dark interior cavity voids map cleanly to pure #000000 against the black badge background
  if (r < 16 && g < 22 && b < 22) return '#000000';
  // Collapse minor SVG auto-trace RGB jitter (e.g. #57F3EE vs #58F3EF)
  const snap = (v: number) => Math.min(255, Math.round(v / 8) * 8);
  return `#${[snap(r), snap(g), snap(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`;
}

function convertAndSimplifyPath(
  d: string,
  cx: number,
  cy: number,
  scale: number,
  size: number,
): string {
  const mapX = (v: number) => Math.round((v - cx) * scale + size / 2);
  const mapY = (v: number) => Math.round((v - cy) * scale + size / 2);
  const tokens = d.match(/[MCz]|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) ?? [];

  const out: string[] = [];
  let i = 0;
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCmd = '';

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === 'z' || tok === 'Z') {
      out.push('z');
      curX = startX;
      curY = startY;
      lastCmd = 'z';
      i += 1;
      continue;
    }
    if (tok === 'M' && i + 2 < tokens.length) {
      const x = mapX(Number(tokens[i + 1]));
      const y = mapY(Number(tokens[i + 2]));
      out.push(`M${x} ${y}`);
      curX = x;
      curY = y;
      startX = x;
      startY = y;
      lastCmd = 'M';
      i += 3;
      continue;
    }
    if (tok === 'C' && i + 6 < tokens.length) {
      const x1 = mapX(Number(tokens[i + 1]));
      const y1 = mapY(Number(tokens[i + 2]));
      const x2 = mapX(Number(tokens[i + 3]));
      const y2 = mapY(Number(tokens[i + 4]));
      const x3 = mapX(Number(tokens[i + 5]));
      const y3 = mapY(Number(tokens[i + 6]));

      const d1 = pointToLineDist(x1, y1, curX, curY, x3, y3);
      const d2 = pointToLineDist(x2, y2, curX, curY, x3, y3);
      if (d1.dist <= 0.85 && d2.dist <= 0.85 && d1.t >= -0.05 && d1.t <= 1.05 && d2.t >= -0.05 && d2.t <= 1.05) {
        if (x3 !== curX || y3 !== curY) {
          out.push(lastCmd === 'L' ? `${x3} ${y3}` : `L${x3} ${y3}`);
          lastCmd = 'L';
        }
      } else {
        const coords = `${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`;
        out.push(lastCmd === 'C' ? coords : `C${coords}`);
        lastCmd = 'C';
      }
      curX = x3;
      curY = y3;
      i += 7;
      continue;
    }
    i += 1;
  }

  return out.join(' ').replace(/ z/g, 'z');
}

function buildCompactMarkSvg(
  diamondPaths: ParsedPath[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  options: {
    targetRatio: number;
    roundedBadge: boolean;
    transparentBackground?: boolean;
  },
): string {
  const size = 512;
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  const scale = (size * options.targetRatio) / span;

  // Group in paint order cleanly: coalesce consecutive paths that share quantized fill color
  const coalesced: Array<{ fill: string; dParts: string[] }> = [];
  for (const p of diamondPaths) {
    const fill = quantizeHexColor(p.fill);
    if (fill === 'none') continue;
    const compactD = convertAndSimplifyPath(p.d, cx, cy, scale, size);
    if (!compactD) continue;
    const prev = coalesced[coalesced.length - 1];
    if (prev && prev.fill === fill) {
      prev.dParts.push(compactD);
    } else {
      coalesced.push({ fill, dParts: [compactD] });
    }
  }

  const pathsMarkup = coalesced
    .map((group) => `<path fill="${group.fill}" d="${group.dParts.join('')}"/>`)
    .join('');

  const bgMarkup = options.transparentBackground
    ? ''
    : options.roundedBadge
      ? `<rect width="${size}" height="${size}" rx="112" fill="#000000"/><rect x="4" y="4" width="${size - 8}" height="${size - 8}" rx="108" fill="none" stroke="#22d3ee" stroke-opacity="0.35" stroke-width="6"/>`
      : `<rect width="${size}" height="${size}" fill="#000000"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">${bgMarkup}${pathsMarkup}</svg>\n`;
}

/**
 * Pack PNG buffers into a multi-resolution Windows/browser ICO container.
 */
function buildMultiSizeIco(entries: Array<{ size: number; png: Buffer }>): Buffer {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries: Buffer[] = [];
  let offset = 6 + count * 16;

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(size >= 256 ? 0 : size, 0);
    dir.writeUInt8(size >= 256 ? 0 : size, 1);
    dir.writeUInt8(0, 2); // color palette
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

async function rasterizeSvgToPng(
  browser: Browser,
  svgContent: string,
  size: number,
  options: { background?: string } = {},
): Promise<Buffer> {
  const context = await createConfiguredContext(browser, {
    viewport: { width: size, height: size },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  try {
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svgContent, 'utf8').toString('base64')}`;
    await page.setContent(`
      <!doctype html>
      <html>
        <body style="margin:0;background:${options.background ?? 'transparent'};overflow:hidden;">
          <canvas id="c" width="${size}" height="${size}" style="width:${size}px;height:${size}px;display:block;"></canvas>
        </body>
      </html>
    `);

    const pngBase64 = await page.evaluate(
      async ({ url, s, bg }) => {
        const canvas = document.getElementById('c') as HTMLCanvasElement;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('2D context unavailable');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        if (bg) {
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, s, s);
        }
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Failed to load SVG into Image'));
          img.src = url;
        });
        ctx.drawImage(img, 0, 0, s, s);
        return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
      },
      { url: dataUrl, s: size, bg: options.background ?? null },
    );

    return Buffer.from(pngBase64, 'base64');
  } finally {
    await context.close();
  }
}

async function captureMandelboxMaster(browser: Browser, url: string): Promise<Buffer> {
  const { context, page, errors } = await createViewportContext(
    browser,
    {
      name: 'og-master',
      width: 1200,
      height: 630,
      deviceScaleFactor: 2,
      isMobile: false,
      hasTouch: false,
    },
    url,
  );
  try {
    await page.evaluate(() => {
      const dbg = (window as unknown as {
        __FRACTAL_DIVER_DEBUG__: {
          setPanels: (p: { paramsEnabled?: boolean; slicerExpanded?: boolean; debugExpanded?: boolean }) => void;
          setView: (u: Record<string, unknown>) => void;
        };
      }).__FRACTAL_DIVER_DEBUG__;
      dbg.setPanels({ paramsEnabled: false, slicerExpanded: false, debugExpanded: false });
      dbg.setView({
        fractalType: 4,
        zoom: 0.27,
        offset: [-3.0, 0.08, 2.3],
        rotationEuler: [0.38, 0.66, -0.09],
        parameters: {
          param1: 1.92,
          param2: 0.22,
          param3: 1.0,
          baseColor: '#ec4899',
          accentColor: '#22d3ee',
        },
      });
      const style = document.createElement('style');
      style.id = 'og-hide-hud';
      style.textContent =
        'main[data-testid="app-container"] > :not(:has(canvas)) { opacity: 0 !important; pointer-events: none !important; }';
      document.head.appendChild(style);
    });

    await waitForFractalSettled(page, { timeoutMs: 20000, minWaitAfterLockMs: 350 });
    if (errors.pageErrors.length > 0 || errors.consoleErrors.length > 0) {
      throw new Error(
        `Runtime errors while capturing Mandelbox: ${JSON.stringify(errors)}`,
      );
    }
    return await page.screenshot({ type: 'png' });
  } finally {
    await context.close();
  }
}

async function composeOgImage(
  browser: Browser,
  bgImageBuf: Buffer,
  transparentMarkSvg: string,
): Promise<Buffer> {
  const context = await createConfiguredContext(browser, {
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  try {
    const mimeType =
      bgImageBuf[0] === 0xff && bgImageBuf[1] === 0xd8 ? 'image/jpeg' : 'image/png';
    const masterUrl = `data:${mimeType};base64,${bgImageBuf.toString('base64')}`;
    const markUrl = `data:image/svg+xml;base64,${Buffer.from(transparentMarkSvg, 'utf8').toString('base64')}`;

    await page.setContent(`
      <!doctype html>
      <html>
        <body style="margin:0;background:#000000;overflow:hidden;">
          <svg width="0" height="0" style="position:absolute;">
            <filter id="og-crisp">
              <feConvolveMatrix
                order="3"
                kernelMatrix="0 -0.16 0 -0.16 1.64 -0.16 0 -0.16 0"
                preserveAlpha="true"
              />
            </filter>
          </svg>
          <canvas id="og" width="1200" height="630" style="width:1200px;height:630px;display:block;"></canvas>
        </body>
      </html>
    `);

    const jpegDataUrl = await page.evaluate(
      async ({ bgSrc, logoSrc }) => {
        const loadImg = (src: string) =>
          new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Failed to load composer image'));
            img.src = src;
          });

        const [bgImg, logoImg] = await Promise.all([loadImg(bgSrc), loadImg(logoSrc)]);
        const canvas = document.getElementById('og') as HTMLCanvasElement;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('2D context unavailable');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // 1. Pure #000000 backdrop + hero fractal background
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, 1200, 630);

        if (bgImg.height > bgImg.width) {
          // Rotate 90deg CW so 472x1024 portrait becomes 1024x472 widescreen seamlessly on the right
          const scale = 630 / bgImg.width;
          const dx = 36;
          const dy = 0;
          ctx.save();
          ctx.filter = 'url(#og-crisp) contrast(1.04) saturate(1.06)';
          ctx.setTransform(0, scale, -scale, 0, dx + bgImg.height * scale, dy);
          ctx.drawImage(bgImg, 0, 0);
          ctx.restore();
        } else {
          // Cover-fit landscape source across 1200x630
          const scale = Math.max(1200 / bgImg.width, 630 / bgImg.height);
          const w = bgImg.width * scale;
          const h = bgImg.height * scale;
          ctx.drawImage(bgImg, (1200 - w) / 2, (630 - h) / 2, w, h);
        }

        // 2. Left readability & seam-feather scrim in pure black alpha stops
        const leftScrim = ctx.createLinearGradient(0, 0, 640, 0);
        leftScrim.addColorStop(0.0, 'rgba(0, 0, 0, 0.98)');
        leftScrim.addColorStop(0.14, 'rgba(0, 0, 0, 0.92)');
        leftScrim.addColorStop(0.42, 'rgba(0, 0, 0, 0.78)');
        leftScrim.addColorStop(0.72, 'rgba(0, 0, 0, 0.34)');
        leftScrim.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
        ctx.fillStyle = leftScrim;
        ctx.fillRect(0, 0, 1200, 630);

        // Gentle vertical frame vignette
        const vertVignette = ctx.createLinearGradient(0, 0, 0, 630);
        vertVignette.addColorStop(0.0, 'rgba(0, 0, 0, 0.28)');
        vertVignette.addColorStop(0.12, 'rgba(0, 0, 0, 0.0)');
        vertVignette.addColorStop(0.88, 'rgba(0, 0, 0, 0.0)');
        vertVignette.addColorStop(1.0, 'rgba(0, 0, 0, 0.34)');
        ctx.fillStyle = vertVignette;
        ctx.fillRect(0, 0, 1200, 630);

        // 3. Harmonized seafoam-jade aura behind brand badge
        const cyanAura = ctx.createRadialGradient(132, 162, 10, 132, 162, 190);
        cyanAura.addColorStop(0, 'rgba(45, 212, 191, 0.20)');
        cyanAura.addColorStop(1, 'rgba(45, 212, 191, 0)');
        ctx.fillStyle = cyanAura;
        ctx.fillRect(0, 0, 420, 420);

        // 4. Framed dark glass badge + diamond mark
        const bx = 68;
        const by = 88;
        const bs = 104;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(bx, by, bs, bs, 24);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.92)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(45, 212, 191, 0.45)';
        ctx.stroke();
        ctx.restore();
        ctx.drawImage(logoImg, bx + 10, by + 10, bs - 20, bs - 20);

        // Eyebrow badge next to mark
        const tagX = bx + bs + 22;
        const tagY = by + 35;
        ctx.font = '600 15px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        const tagText = 'WEBGPU • WGSL RAYMARCHER';
        ctx.fillStyle = 'rgba(45, 212, 191, 0.14)';
        const tagW = ctx.measureText(tagText).width + 28;
        ctx.beginPath();
        ctx.roundRect(tagX, tagY, tagW, 32, 999);
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(45, 212, 191, 0.45)';
        ctx.stroke();
        ctx.fillStyle = '#5eead4';
        ctx.fillText(tagText, tagX + 14, tagY + 21);

        // 5. Title & subtitle
        ctx.fillStyle = '#f8fafc';
        ctx.font = '800 66px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillText('Fractal Diver', bx, 276);

        const ruleGrad = ctx.createLinearGradient(bx, 0, bx + 180, 0);
        ruleGrad.addColorStop(0, '#2dd4bf');
        ruleGrad.addColorStop(0.55, '#22d3ee');
        ruleGrad.addColorStop(1, '#d8b4fe');
        ctx.fillStyle = ruleGrad;
        ctx.fillRect(bx, 298, 180, 4);

        ctx.fillStyle = 'rgba(226, 232, 240, 0.92)';
        ctx.font = '500 28px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillText('Real-time 3D fractals in your browser.', bx, 354);

        ctx.fillStyle = 'rgba(203, 213, 225, 0.94)';
        ctx.font = '400 21px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillText('Interactive raymarching, CSG slicing & 4K export.', bx, 392);

        // 6. Fractal pills + live domain footer
        const pills = ['Julia', 'Mandelbulb', 'Mandelbox', 'Menger', 'Apollonian'];
        let px = bx;
        const py = 446;
        ctx.font = '600 15px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        for (let i = 0; i < pills.length; i++) {
          const label = pills[i];
          const pw = ctx.measureText(label).width + 24;
          const isHighlight = i === 0;
          ctx.beginPath();
          ctx.roundRect(px, py, pw, 34, 8);
          ctx.fillStyle = isHighlight ? 'rgba(45, 212, 191, 0.18)' : 'rgba(15, 23, 42, 0.80)';
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = isHighlight ? 'rgba(94, 234, 212, 0.55)' : 'rgba(45, 212, 191, 0.28)';
          ctx.stroke();
          ctx.fillStyle = isHighlight ? '#99f6e4' : '#cbd5e1';
          ctx.fillText(label, px + 12, py + 22);
          px += pw + 10;
        }

        ctx.fillStyle = 'rgba(94, 234, 212, 0.82)';
        ctx.font = '600 16px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        ctx.fillText('fractal.skorupski.org', bx, 560);

        // Subtle outer border hairline
        ctx.strokeStyle = 'rgba(45, 212, 191, 0.22)';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, 1198, 628);

        // Encode JPEG under 240 KB cleanly (WhatsApp limit is 300 KB)
        for (const q of [0.90, 0.86, 0.82, 0.78]) {
          const encoded = canvas.toDataURL('image/jpeg', q);
          const approxBytes = Math.floor(((encoded.length - 'data:image/jpeg;base64,'.length) * 3) / 4);
          if (approxBytes <= 240 * 1024 || q === 0.78) {
            return encoded;
          }
        }
        return canvas.toDataURL('image/jpeg', 0.82);
      },
      { bgSrc: masterUrl, logoSrc: markUrl },
    );

    const b64 = jpegDataUrl.replace(/^data:image\/jpeg;base64,/, '');
    return Buffer.from(b64, 'base64');
  } finally {
    await context.close();
  }
}

async function renderVerificationSheet(
  browser: Browser,
  assets: {
    ogJpg: Buffer;
    faviconPng32: Buffer;
    icon512: Buffer;
    appleTouch180: Buffer;
    maskable512: Buffer;
    ogBytes: number;
    faviconSvgBytes: number;
  },
): Promise<Buffer> {
  const context = await createConfiguredContext(browser, {
    viewport: { width: 1360, height: 540 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  try {
    const toUrl = (buf: Buffer, mime: string) =>
      `data:${mime};base64,${buf.toString('base64')}`;

    await page.setContent(`
      <!doctype html>
      <html>
        <body style="margin:0;padding:32px;background:#090d16;color:#e2e8f0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
          <h2 style="margin:0 0 18px;font-size:18px;color:#67e8f9;letter-spacing:0.08em;">
            FRACTAL DIVER — LAUNCHER & SOCIAL PREVIEW VERIFICATION
          </h2>
          <div style="display:flex;gap:28px;align-items:flex-start;">
            <div>
              <div style="margin-bottom:8px;font-size:12px;color:#94a3b8;">
                og-image.jpg (1200x630, ${(assets.ogBytes / 1024).toFixed(1)} KB)
              </div>
              <img src="${toUrl(assets.ogJpg, 'image/jpeg')}" style="width:760px;height:399px;border:1px solid rgba(34,211,238,0.35);border-radius:10px;display:block;" />
            </div>
            <div style="display:flex;flex-direction:column;gap:18px;flex:1;">
              <div style="padding:14px;background:#0f172a;border-radius:10px;border:1px solid #1e293b;">
                <div style="font-size:11px;color:#94a3b8;margin-bottom:10px;">
                  favicon.svg (${(assets.faviconSvgBytes / 1024).toFixed(1)} KB) — Dark & Light Tab Chrome
                </div>
                <div style="display:flex;gap:14px;align-items:center;">
                  <div style="padding:8px 14px;background:#1e293b;border-radius:8px;display:flex;align-items:center;gap:8px;">
                    <img src="${toUrl(assets.faviconPng32, 'image/png')}" width="16" height="16"/>
                    <span style="font-size:12px;">Fractal Diver</span>
                  </div>
                  <div style="padding:8px 14px;background:#f8fafc;color:#0f172a;border-radius:8px;display:flex;align-items:center;gap:8px;">
                    <img src="${toUrl(assets.faviconPng32, 'image/png')}" width="16" height="16"/>
                    <span style="font-size:12px;">Fractal Diver</span>
                  </div>
                </div>
              </div>
              <div style="display:flex;gap:18px;">
                <div style="padding:14px;background:#0f172a;border-radius:10px;border:1px solid #1e293b;">
                  <div style="font-size:11px;color:#94a3b8;margin-bottom:8px;">icon-512 (any)</div>
                  <img src="${toUrl(assets.icon512, 'image/png')}" width="120" height="120" style="border-radius:24px;display:block;"/>
                </div>
                <div style="padding:14px;background:#0f172a;border-radius:10px;border:1px solid #1e293b;">
                  <div style="font-size:11px;color:#94a3b8;margin-bottom:8px;">apple-touch (180)</div>
                  <img src="${toUrl(assets.appleTouch180, 'image/png')}" width="120" height="120" style="border-radius:27px;display:block;"/>
                </div>
                <div style="padding:14px;background:#0f172a;border-radius:10px;border:1px solid #1e293b;position:relative;">
                  <div style="font-size:11px;color:#94a3b8;margin-bottom:8px;">maskable (80% safe)</div>
                  <div style="position:relative;width:120px;height:120px;">
                    <img src="${toUrl(assets.maskable512, 'image/png')}" width="120" height="120" style="display:block;"/>
                    <div style="position:absolute;inset:12px;border:2px dashed #f472b6;border-radius:9999px;pointer-events:none;"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </body>
      </html>
    `);

    return await page.screenshot({ type: 'png' });
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const publicDir = path.join(REPO_ROOT, 'public');
  const logoPath = path.join(REPO_ROOT, 'scripts', 'assets', 'logo.svg');
  const logoSource = fs.readFileSync(logoPath, 'utf8');

  const { diamondPaths, bounds } = parseLogoPaths(logoSource);
  console.log(
    `[generate-icons] Parsed ${diamondPaths.length} diamond mark paths (bounds: x=${bounds.minX.toFixed(1)}..${bounds.maxX.toFixed(1)}, y=${bounds.minY.toFixed(1)}..${bounds.maxY.toFixed(1)})`,
  );

  // 1. Write compact SVGs
  const faviconSvg = buildCompactMarkSvg(diamondPaths, bounds, {
    targetRatio: 0.78,
    roundedBadge: true,
  });
  const maskableSvg = buildCompactMarkSvg(diamondPaths, bounds, {
    targetRatio: 0.56, // Safely inside W3C 80% safe circle including star tips
    roundedBadge: false,
  });
  const appleSvg = buildCompactMarkSvg(diamondPaths, bounds, {
    targetRatio: 0.72,
    roundedBadge: false,
  });
  const transparentMarkSvg = buildCompactMarkSvg(diamondPaths, bounds, {
    targetRatio: 0.86,
    roundedBadge: false,
    transparentBackground: true,
  });

  // 2. Rasterize PNGs, build ICO, and prepare hero background for OG social card
  // (Write public/* files after any capture so dist/ freshness check isn't invalidated mid-run)
  if (!opts.captureLiveOg && !fs.existsSync(opts.ogSource)) {
    throw new Error(
      `OG source image not found at ${opts.ogSource}. Pass --og-source <path> or --capture-live-og.`,
    );
  }

  let server: PreviewServerHandle | null = null;
  if (opts.captureLiveOg) {
    server = await startPreviewServer({
      port: opts.port,
      skipDistCheck: opts.skipDistCheck,
    });
  }
  const browser = await launchAgentBrowser();

  try {
    const [
      faviconPng16,
      faviconPng32,
      faviconPng48,
      icon192,
      icon512,
      maskable192,
      maskable512,
      appleTouch180,
      ogBgBuffer,
    ] = await Promise.all([
      rasterizeSvgToPng(browser, faviconSvg, 16),
      rasterizeSvgToPng(browser, faviconSvg, 32),
      rasterizeSvgToPng(browser, faviconSvg, 48),
      rasterizeSvgToPng(browser, faviconSvg, 192),
      rasterizeSvgToPng(browser, faviconSvg, 512),
      rasterizeSvgToPng(browser, maskableSvg, 192, { background: '#000000' }),
      rasterizeSvgToPng(browser, maskableSvg, 512, { background: '#000000' }),
      rasterizeSvgToPng(browser, appleSvg, 180, { background: '#000000' }),
      opts.captureLiveOg && server
        ? captureMandelboxMaster(browser, server.url)
        : Promise.resolve(fs.readFileSync(opts.ogSource)),
    ]);

    const ogJpg = await composeOgImage(browser, ogBgBuffer, transparentMarkSvg);

    fs.writeFileSync(path.join(publicDir, 'favicon.svg'), faviconSvg, 'utf8');
    fs.writeFileSync(path.join(publicDir, 'icon-maskable.svg'), maskableSvg, 'utf8');
    fs.writeFileSync(path.join(publicDir, 'favicon-32x32.png'), faviconPng32);
    fs.writeFileSync(path.join(publicDir, 'favicon-48x48.png'), faviconPng48);
    fs.writeFileSync(path.join(publicDir, 'icon-192.png'), icon192);
    fs.writeFileSync(path.join(publicDir, 'icon-512.png'), icon512);
    fs.writeFileSync(path.join(publicDir, 'icon-maskable-192.png'), maskable192);
    fs.writeFileSync(path.join(publicDir, 'icon-maskable-512.png'), maskable512);
    fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), appleTouch180);
    fs.writeFileSync(
      path.join(publicDir, 'favicon.ico'),
      buildMultiSizeIco([
        { size: 16, png: faviconPng16 },
        { size: 32, png: faviconPng32 },
        { size: 48, png: faviconPng48 },
      ]),
    );
    fs.writeFileSync(path.join(publicDir, 'og-image.jpg'), ogJpg);

    fs.mkdirSync(opts.outDir, { recursive: true });
    const contactSheet = await renderVerificationSheet(browser, {
      ogJpg,
      faviconPng32,
      icon512,
      appleTouch180,
      maskable512,
      ogBytes: ogJpg.length,
      faviconSvgBytes: Buffer.byteLength(faviconSvg, 'utf8'),
    });
    const sheetPath = path.join(opts.outDir, 'launcher-and-og-preview.png');
    fs.writeFileSync(sheetPath, contactSheet);

    console.log(`[generate-icons] Wrote public/og-image.jpg (${(ogJpg.length / 1024).toFixed(1)} KB)`);
    console.log(`[generate-icons] Wrote public/favicon.ico (16/32/48) & PNG icons`);
    console.log(`[generate-icons] Wrote verification sheet -> ${sheetPath}`);
  } finally {
    await browser.close().catch(() => {});
    if (server) {
      await server.close().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('[generate-icons] fatal:', err);
  process.exit(1);
});
