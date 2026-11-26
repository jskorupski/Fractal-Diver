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
import {
  ensureRemoteSafePreviewImage,
  formatByteSize,
} from './lib/preview-image-limit.js';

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

/**
 * Generates the pure geometric Obsidian Octagram brand mark (Mark 1) in brushed warm gold
 * across favicon, app icon, W3C 80%-safe maskable icon, and transparent overlay variants.
 * Crisp at 16px browser tabs through 512px launchers with < 2 KB vector output.
 */
function buildMark1Svg(options: {
  scale: number;
  roundedBadge: boolean;
  transparentBackground?: boolean;
}): string {
  const size = 512;
  const bg = '#0E0D10';
  const s = options.scale;
  const half = size / 2;

  const badgeBg = options.transparentBackground
    ? ''
    : options.roundedBadge
      ? `<rect x="8" y="8" width="496" height="496" rx="112" fill="${bg}"/>` +
        `<rect x="8" y="8" width="496" height="496" rx="112" fill="url(#fd_glow)"/>` +
        `<rect x="11" y="11" width="490" height="490" rx="109" fill="none" stroke="#E2B887" stroke-opacity="0.28" stroke-width="6"/>`
      : `<rect width="512" height="512" fill="${bg}"/>` +
        `<rect width="512" height="512" fill="url(#fd_glow)"/>`;

  const octagram =
    `<g transform="translate(${half} ${half}) scale(${s}) translate(-50 -50)">` +
    `<rect x="24" y="24" width="52" height="52" rx="3" fill="none" stroke="url(#fd_gold)" stroke-width="6.2" stroke-linejoin="round"/>` +
    `<rect x="24" y="24" width="52" height="52" rx="3" transform="rotate(45 50 50)" fill="none" stroke="url(#fd_gold)" stroke-width="6.2" stroke-linejoin="round" opacity="0.88"/>` +
    `<rect x="39" y="39" width="22" height="22" rx="2" transform="rotate(45 50 50)" fill="#F5E1C3" fill-opacity="0.14" stroke="url(#fd_gold)" stroke-width="5.2" stroke-linejoin="round"/>` +
    `<circle cx="50" cy="50" r="4.6" fill="#D4A36A"/>` +
    `</g>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">` +
    `<defs>` +
    `<linearGradient id="fd_gold" x1="15%" y1="10%" x2="85%" y2="90%">` +
    `<stop offset="0%" stop-color="#F7E6CA"/>` +
    `<stop offset="52%" stop-color="#E2B887"/>` +
    `<stop offset="100%" stop-color="#C89359"/>` +
    `</linearGradient>` +
    `<radialGradient id="fd_glow" cx="50%" cy="22%" r="72%">` +
    `<stop offset="0%" stop-color="#F5E1C3" stop-opacity="0.16"/>` +
    `<stop offset="68%" stop-color="${bg}" stop-opacity="0"/>` +
    `</radialGradient>` +
    `</defs>` +
    badgeBg +
    octagram +
    `</svg>\n`
  );
}

/**
 * Pack PNG buffers into a multi-resolution Windows/browser ICO container.
 */
function buildMultiSizeIco(entries: Array<{ size: number; png: Buffer }>): Buffer {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const dirEntries: Buffer[] = [];
  let offset = 6 + count * 16;

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(size >= 256 ? 0 : size, 0);
    dir.writeUInt8(size >= 256 ? 0 : size, 1);
    dir.writeUInt8(0, 2);
    dir.writeUInt8(0, 3);
    dir.writeUInt16LE(1, 4);
    dir.writeUInt16LE(32, 6);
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
          baseColor: '#cba17c',
          accentColor: '#b37229',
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

/**
 * Composes the 1200x630 Open Graph preview card (Card C layout + Mark 1 emblem):
 * preserves the exact Julia fractal spiral geometry from `og-hero-source.jpg` while remapping
 * its palette into warm sandstone & antique bronze-gold to harmonize with the classic editorial UI.
 */
async function composeOgImage(
  browser: Browser,
  bgImageBuf: Buffer,
  badgeSvg: string,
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
    const badgeUrl = `data:image/svg+xml;base64,${Buffer.from(badgeSvg, 'utf8').toString('base64')}`;

    await page.setContent(`
      <!doctype html>
      <html>
        <body style="margin:0;background:#080709;overflow:hidden;">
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

        // 1. Deep warm obsidian backdrop
        ctx.fillStyle = '#080709';
        ctx.fillRect(0, 0, 1200, 630);

        // 2. Render original Julia spiral into an offscreen buffer and remap its palette cleanly
        // into warm gilded sandstone / bronze-ochre while keeping 100% of its sculptural shading.
        const heroCanvas = document.createElement('canvas');
        heroCanvas.width = 1200;
        heroCanvas.height = 630;
        const hctx = heroCanvas.getContext('2d');
        if (!hctx) throw new Error('Offscreen 2D context unavailable');
        hctx.imageSmoothingEnabled = true;
        hctx.imageSmoothingQuality = 'high';

        if (bgImg.height > bgImg.width) {
          // Cover-crop portrait spiral on the right side (matching Card C composition)
          const targetW = 790;
          const targetH = 630;
          const scale = Math.max(targetW / bgImg.width, targetH / bgImg.height);
          const drawW = bgImg.width * scale;
          const drawH = bgImg.height * scale;
          const dx = 1200 - targetW + (targetW - drawW) * 0.5;
          const dy = (targetH - drawH) * 0.44;
          hctx.save();
          hctx.beginPath();
          hctx.rect(1200 - targetW, 0, targetW, targetH);
          hctx.clip();
          hctx.drawImage(bgImg, dx, dy, drawW, drawH);
          hctx.restore();
        } else {
          const scale = Math.max(1200 / bgImg.width, 630 / bgImg.height);
          const w = bgImg.width * scale;
          const h = bgImg.height * scale;
          hctx.drawImage(bgImg, (1200 - w) / 2, (630 - h) / 2, w, h);
        }

        const imgData = hctx.getImageData(0, 0, 1200, 630);
        const px = imgData.data;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i] / 255;
          const g = px[i + 1] / 255;
          const b = px[i + 2] / 255;
          const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          if (luma < 0.012) continue;

          // Subtle contrast curve & warm sandstone/bronze/parchment ramp preserving pink edge highlights
          const t = Math.pow(Math.min(1, luma * 1.14), 0.94);
          const warmBias = Math.max(0, r - g * 0.55); // original lilac/rose rim highlights

          let outR: number;
          let outG: number;
          let outB: number;
          if (t < 0.45) {
            const u = t / 0.45;
            outR = 26 + u * (152 - 26);
            outG = 17 + u * (104 - 17);
            outB = 11 + u * (60 - 11);
          } else {
            const u = (t - 0.45) / 0.55;
            outR = 152 + u * (244 - 152);
            outG = 104 + u * (212 - 104);
            outB = 60 + u * (164 - 60);
          }

          // Gently tint original warm rim fringes toward antique terracotta-copper
          if (warmBias > 0.04) {
            const wMix = Math.min(0.42, warmBias * 1.2);
            outR = outR * (1 - wMix) + 234 * wMix;
            outG = outG * (1 - wMix) + 158 * wMix;
            outB = outB * (1 - wMix) + 122 * wMix;
          }

          px[i] = Math.max(0, Math.min(255, Math.round(outR)));
          px[i + 1] = Math.max(0, Math.min(255, Math.round(outG)));
          px[i + 2] = Math.max(0, Math.min(255, Math.round(outB)));
        }
        hctx.putImageData(imgData, 0, 0);
        ctx.drawImage(heroCanvas, 0, 0);

        // 3. Seamless left obsidian editorial fade + warm candlelight aura behind emblem
        const leftFade = ctx.createLinearGradient(0, 0, 920, 0);
        leftFade.addColorStop(0.0, '#080709');
        leftFade.addColorStop(0.42, '#080709');
        leftFade.addColorStop(0.58, 'rgba(8, 7, 9, 0.86)');
        leftFade.addColorStop(0.80, 'rgba(8, 7, 9, 0.14)');
        leftFade.addColorStop(1.0, 'rgba(8, 7, 9, 0.0)');
        ctx.fillStyle = leftFade;
        ctx.fillRect(0, 0, 1200, 630);

        const warmAura = ctx.createRadialGradient(132, 134, 10, 132, 134, 240);
        warmAura.addColorStop(0, 'rgba(226, 184, 135, 0.14)');
        warmAura.addColorStop(1, 'rgba(226, 184, 135, 0)');
        ctx.fillStyle = warmAura;
        ctx.fillRect(0, 0, 520, 420);

        const vertVig = ctx.createLinearGradient(0, 0, 0, 630);
        vertVig.addColorStop(0.0, 'rgba(8, 7, 9, 0.30)');
        vertVig.addColorStop(0.14, 'rgba(8, 7, 9, 0)');
        vertVig.addColorStop(0.84, 'rgba(8, 7, 9, 0)');
        vertVig.addColorStop(1.0, 'rgba(8, 7, 9, 0.42)');
        ctx.fillStyle = vertVig;
        ctx.fillRect(0, 0, 1200, 630);

        // 4. Top-left: Mark 1 emblem + technical eyebrow (ZERO theme-naming copy)
        const bx = 72;
        const by = 60;
        const bs = 66;
        ctx.drawImage(logoImg, bx, by, bs, bs);

        ctx.fillStyle = '#E2B887';
        ctx.font = '600 13.5px "Avenir Next", -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText('WEBGPU  ·  WGSL RAYMARCHER', bx + bs + 18, by + 38);

        // 5. Center-left: Title Lockup A (Roman `Fractal` + italic brass `Diver`) + hairline rule + functional copy
        ctx.font = '400 76px "Baskerville", "Hoefler Text", Georgia, serif';
        ctx.fillStyle = '#F6F1E8';
        ctx.fillText('Fractal', bx, 296);
        const fractalW = ctx.measureText('Fractal ').width;
        ctx.font = 'italic 400 76px "Baskerville", "Hoefler Text", Georgia, serif';
        ctx.fillStyle = '#E8C391';
        ctx.fillText('Diver', bx + fractalW, 296);

        const ruleGrad = ctx.createLinearGradient(bx, 0, bx + 150, 0);
        ruleGrad.addColorStop(0, '#E2B887');
        ruleGrad.addColorStop(1, 'rgba(226, 184, 135, 0.12)');
        ctx.fillStyle = ruleGrad;
        ctx.fillRect(bx, 318, 150, 1.5);

        ctx.fillStyle = '#EDE8DF';
        ctx.font = '400 25px "Avenir Next", -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText('Real-time 3D fractals in your browser.', bx, 368);

        ctx.fillStyle = '#B5AFA4';
        ctx.font = '400 19px "Avenir Next", -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText('64-bit deep zoom, CSG slicing, interior flight & wallpapers.', bx, 406);

        // Functional capability plates (sharp 2px double-hairline Copperplate Folio tags)
        const tags = ['10¹³× Zoom', '6 Worlds', 'CSG Slicer', 'Wallpapers'];
        let tx = bx;
        const ty = 446;
        ctx.font = '500 13.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        for (const tag of tags) {
          const tw = ctx.measureText(tag).width + 22;
          ctx.fillStyle = 'rgba(15, 14, 16, 0.92)';
          ctx.fillRect(tx, ty, tw, 30);
          ctx.lineWidth = 1;
          ctx.strokeStyle = 'rgba(226, 184, 135, 0.38)';
          ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, 29);
          ctx.strokeStyle = 'rgba(246, 241, 232, 0.09)';
          ctx.strokeRect(tx + 3.5, ty + 3.5, tw - 7, 23);
          ctx.fillStyle = '#E2B887';
          ctx.fillText(tag, tx + 11, ty + 20);
          tx += tw + 9;
        }

        // Bottom-left domain
        ctx.fillStyle = '#9B958C';
        ctx.font = '500 16px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText('fractal.skorupski.org', bx, 566);

        // 6. Bottom-right: Sharp Copperplate Folio Mini Toolbar inset
        const dockW = 358;
        const dockH = 46;
        const dockX = 1200 - dockW - 40;
        const dockY = 630 - dockH - 36;

        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
        ctx.shadowBlur = 28;
        ctx.shadowOffsetY = 10;
        ctx.fillStyle = 'rgba(15, 14, 16, 0.92)';
        ctx.fillRect(dockX, dockY, dockW, dockH);
        ctx.restore();

        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(226, 184, 135, 0.40)';
        ctx.strokeRect(dockX + 0.5, dockY + 0.5, dockW - 1, dockH - 1);
        ctx.strokeStyle = 'rgba(246, 241, 232, 0.10)';
        ctx.strokeRect(dockX + 3.5, dockY + 3.5, dockW - 7, dockH - 7);

        // Sharp square-cropped golden Julia thumbnail inside mini bar
        const thumbX = dockX + 10;
        const thumbY = dockY + 9;
        ctx.drawImage(heroCanvas, 580, 145, 340, 340, thumbX, thumbY, 28, 28);
        ctx.strokeStyle = 'rgba(226, 184, 135, 0.42)';
        ctx.strokeRect(thumbX + 0.5, thumbY + 0.5, 27, 27);

        ctx.fillStyle = '#F6F1E8';
        ctx.font = '400 14.5px "Baskerville", Georgia, serif';
        ctx.fillText('Julia Set', dockX + 47, dockY + 28);

        // Full-height tabular hairline dividers + scale + Slice | Sculpt
        ctx.fillStyle = 'rgba(226, 184, 135, 0.22)';
        ctx.fillRect(dockX + 114, dockY + 4, 1, dockH - 8);

        ctx.fillStyle = '#E2B887';
        ctx.font = '500 12.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText('4.1×10⁷×', dockX + 127, dockY + 27);

        ctx.fillStyle = 'rgba(226, 184, 135, 0.22)';
        ctx.fillRect(dockX + 206, dockY + 4, 1, dockH - 8);

        ctx.fillStyle = '#E2B887';
        ctx.font = '500 12.5px "Avenir Next", -apple-system, sans-serif';
        ctx.fillText('Slice', dockX + 225, dockY + 27);
        ctx.fillRect(dockX + 210, dockY + dockH - 6, 58, 2);

        ctx.fillStyle = 'rgba(226, 184, 135, 0.22)';
        ctx.fillRect(dockX + 272, dockY + 4, 1, dockH - 8);

        ctx.fillStyle = '#B5AFA4';
        ctx.fillText('Sculpt', dockX + 292, dockY + 27);

        // Outer Copperplate Folio double-hairline frame + corner registration brackets
        ctx.strokeStyle = 'rgba(226, 184, 135, 0.30)';
        ctx.lineWidth = 1;
        ctx.strokeRect(10.5, 10.5, 1179, 609);
        ctx.strokeStyle = 'rgba(246, 241, 232, 0.09)';
        ctx.strokeRect(16.5, 16.5, 1167, 597);
        ctx.fillStyle = 'rgba(226, 184, 135, 0.72)';
        for (const [cx0, cy0, dx, dy] of [
          [22, 22, 1, 1],
          [1178, 22, -1, 1],
          [22, 608, 1, -1],
          [1178, 608, -1, -1],
        ]) {
          ctx.fillRect(dx > 0 ? cx0 : cx0 - 14, cy0, 14, 1.5);
          ctx.fillRect(cx0, dy > 0 ? cy0 : cy0 - 14, 1.5, 14);
        }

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
      { bgSrc: masterUrl, logoSrc: badgeUrl },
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
        <body style="margin:0;padding:32px;background:#0A090C;color:#F5F3EF;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
          <h2 style="margin:0 0 18px;font-size:18px;color:#E2B887;letter-spacing:0.08em;">
            FRACTAL DIVER — LAUNCHER & SOCIAL PREVIEW VERIFICATION
          </h2>
          <div style="display:flex;gap:28px;align-items:flex-start;">
            <div>
              <div style="margin-bottom:8px;font-size:12px;color:#B4B0A8;">
                og-image.jpg (1200x630, ${(assets.ogBytes / 1024).toFixed(1)} KB)
              </div>
              <img src="${toUrl(assets.ogJpg, 'image/jpeg')}" style="width:760px;height:399px;border:1px solid rgba(226,184,135,0.32);border-radius:10px;display:block;" />
            </div>
            <div style="display:flex;flex-direction:column;gap:18px;flex:1;">
              <div style="padding:14px;background:#141316;border-radius:10px;border:1px solid rgba(255,255,255,0.10);">
                <div style="font-size:11px;color:#B4B0A8;margin-bottom:10px;">
                  favicon.svg (${(assets.faviconSvgBytes / 1024).toFixed(1)} KB) — Dark & Light Tab Chrome
                </div>
                <div style="display:flex;gap:14px;align-items:center;">
                  <div style="padding:8px 14px;background:#1E1D21;border-radius:8px;display:flex;align-items:center;gap:8px;">
                    <img src="${toUrl(assets.faviconPng32, 'image/png')}" width="16" height="16"/>
                    <span style="font-size:12px;">Fractal Diver</span>
                  </div>
                  <div style="padding:8px 14px;background:#F5F3EF;color:#141316;border-radius:8px;display:flex;align-items:center;gap:8px;">
                    <img src="${toUrl(assets.faviconPng32, 'image/png')}" width="16" height="16"/>
                    <span style="font-size:12px;">Fractal Diver</span>
                  </div>
                </div>
              </div>
              <div style="display:flex;gap:18px;">
                <div style="padding:14px;background:#141316;border-radius:10px;border:1px solid rgba(255,255,255,0.10);">
                  <div style="font-size:11px;color:#B4B0A8;margin-bottom:8px;">icon-512 (any)</div>
                  <img src="${toUrl(assets.icon512, 'image/png')}" width="120" height="120" style="border-radius:24px;display:block;"/>
                </div>
                <div style="padding:14px;background:#141316;border-radius:10px;border:1px solid rgba(255,255,255,0.10);">
                  <div style="font-size:11px;color:#B4B0A8;margin-bottom:8px;">apple-touch (180)</div>
                  <img src="${toUrl(assets.appleTouch180, 'image/png')}" width="120" height="120" style="border-radius:27px;display:block;"/>
                </div>
                <div style="padding:14px;background:#141316;border-radius:10px;border:1px solid rgba(255,255,255,0.10);position:relative;">
                  <div style="font-size:11px;color:#B4B0A8;margin-bottom:8px;">maskable (80% safe)</div>
                  <div style="position:relative;width:120px;height:120px;">
                    <img src="${toUrl(assets.maskable512, 'image/png')}" width="120" height="120" style="display:block;"/>
                    <div style="position:absolute;inset:12px;border:2px dashed #E2B887;border-radius:9999px;pointer-events:none;"></div>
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

  // 1. Build crisp Mark 1 SVG variants (< 2 KB each, viewBox="0 0 512 512")
  const faviconSvg = buildMark1Svg({ scale: 4.15, roundedBadge: true });
  const maskableSvg = buildMark1Svg({ scale: 3.15, roundedBadge: false }); // Safely inside W3C 80% safe circle
  const appleSvg = buildMark1Svg({ scale: 3.9, roundedBadge: false });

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
      rasterizeSvgToPng(browser, maskableSvg, 192, { background: '#0E0D10' }),
      rasterizeSvgToPng(browser, maskableSvg, 512, { background: '#0E0D10' }),
      rasterizeSvgToPng(browser, appleSvg, 180, { background: '#0E0D10' }),
      opts.captureLiveOg && server
        ? captureMandelboxMaster(browser, server.url)
        : Promise.resolve(fs.readFileSync(opts.ogSource)),
    ]);

    const ogJpg = await composeOgImage(browser, ogBgBuffer, faviconSvg);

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
    const rawSheetPath = path.join(opts.outDir, 'launcher-and-og-preview.png');
    fs.writeFileSync(rawSheetPath, contactSheet);
    const checkedSheet = ensureRemoteSafePreviewImage(rawSheetPath, { replace: true });
    const sheetPath = checkedSheet.previewPath;

    console.log(`[generate-icons] Wrote public/og-image.jpg (${(ogJpg.length / 1024).toFixed(1)} KB)`);
    console.log(`[generate-icons] Wrote public/favicon.ico (16/32/48) & PNG/SVG icons (${Buffer.byteLength(faviconSvg, 'utf8')} B)`);
    if (checkedSheet.status === 'compressed') {
      console.log(
        `[generate-icons] Compressed oversized verification sheet (${formatByteSize(checkedSheet.originalBytes)} -> ${formatByteSize(checkedSheet.finalBytes)}) -> ${sheetPath}`,
      );
    } else {
      console.log(`[generate-icons] Wrote verification sheet -> ${sheetPath}`);
    }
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
