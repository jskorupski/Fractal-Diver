import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkDistFreshness,
  expandSceneSpec,
  findPairwiseOverlaps,
  isHorizontallyTruncated,
  isThirdPartyAnalyticsUrl,
  isWebGpuValidationWarning,
  parseViewportSpec,
  rectsOverlap,
} from '../scripts/lib/scene-spec';
import {
  attachRuntimeErrorCollector,
  drainRuntimeErrorCount,
} from '../scripts/lib/agent-harness';
import { parseArgs as parseUiProbeArgs } from '../scripts/ui-probe';
import { parseArgs as parsePreviewCompressArgs } from '../scripts/optimize-preview-images';
import {
  DEFAULT_REMOTE_PREVIEW_MAX_BYTES,
  REMOTE_PROXY_HARD_LIMIT_BYTES,
  ensureRemoteSafePreviewImage,
  ensureRemoteSafePreviewTargets,
  hasNativeSips,
} from '../scripts/lib/preview-image-limit';
import { FRACTAL_NAMES } from './constants/fractals';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Playwright Verification Harness Helpers', () => {
  it('parses quick, all, named, and custom WxH viewport specs', () => {
    expect(parseViewportSpec('quick').map((v) => v.name)).toEqual(['mobile', 'desktop']);
    expect(parseViewportSpec('all').map((v) => v.name)).toEqual([
      'mobile',
      'mobile-landscape',
      'tablet',
      'desktop',
      'wide',
    ]);

    const custom = parseViewportSpec('1280x720,412x915');
    expect(custom).toEqual([
      {
        name: '1280x720',
        width: 1280,
        height: 720,
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: false,
      },
      {
        name: '412x915',
        width: 412,
        height: 915,
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    ]);

    expect(() => parseViewportSpec('watch-ultra')).toThrow(/Unknown viewport preset/i);
  });

  it('detects missing, fresh, and stale dist/ bundles against source timestamps', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-harness-'));
    tempDirs.push(tmpRoot);

    expect(checkDistFreshness(tmpRoot)).toEqual({
      fresh: false,
      reason: 'dist/index.html is missing. Run `npm run build` first.',
    });

    fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'dist'), { recursive: true });

    const srcFile = path.join(tmpRoot, 'src', 'app.ts');
    const distIndex = path.join(tmpRoot, 'dist', 'index.html');
    fs.writeFileSync(srcFile, 'export const ok = true;\n');
    fs.writeFileSync(distIndex, '<!doctype html><html></html>\n');

    const older = new Date(Date.now() - 10_000);
    const newer = new Date(Date.now());
    fs.utimesSync(srcFile, older, older);
    fs.utimesSync(distIndex, newer, newer);
    expect(checkDistFreshness(tmpRoot)).toEqual({ fresh: true });

    const muchNewer = new Date(Date.now() + 5_000);
    fs.utimesSync(srcFile, muchNewer, muchNewer);
    const stale = checkDistFreshness(tmpRoot);
    expect(stale.fresh).toBe(false);
    expect(stale.reason).toContain('dist/ is older than src');
  });

  it('expands catalog, fractal-<id>, custom view fallback, and validates unknown scenes', () => {
    const expectedCatalog = Object.keys(FRACTAL_NAMES)
      .sort((a, b) => Number(a) - Number(b))
      .map((id) => `fractal-${id}`);

    expect(expandSceneSpec('catalog')).toEqual(expectedCatalog);
    expect(expandSceneSpec('default,fractal-2,slicer')).toEqual([
      'default',
      'fractal-2',
      'slicer',
    ]);
    expect(expandSceneSpec('', true)).toEqual(['custom']);

    expect(() => expandSceneSpec('nonexistent-scene')).toThrow(/Unknown scene/i);
    expect(() => expandSceneSpec('fractal-999')).toThrow(/Unknown fractal id/i);
  });

  it('classifies Chrome WebGPU/WGSL console warnings as fatal validation errors while ignoring benign warnings', () => {
    expect(
      isWebGpuValidationWarning(
        "Error while parsing WGSL: :123:45 error: unresolved value 'maxIterCap'",
      ),
    ).toBe(true);
    expect(
      isWebGpuValidationWarning(
        '[Invalid ShaderModule] is invalid. - While validating [ProgrammableStageDescriptor]',
      ),
    ).toBe(true);
    expect(
      isWebGpuValidationWarning('GPUValidationError: [Invalid RenderPipeline] in render pass'),
    ).toBe(true);
    expect(isWebGpuValidationWarning('WebGPU device lost: destroyed')).toBe(true);
    expect(isWebGpuValidationWarning('Download the React DevTools for a better experience')).toBe(
      false,
    );
  });

  it('passes through preview images within budget and compresses oversized PNGs below the remote proxy cap', () => {
    expect(DEFAULT_REMOTE_PREVIEW_MAX_BYTES).toBeLessThan(REMOTE_PROXY_HARD_LIMIT_BYTES * 0.72);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-preview-limit-'));
    tempDirs.push(tmpRoot);

    // Helper to synthesize a valid multi-color RGBA PNG without external deps
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    const crc32 = (buf: Buffer): number => {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const pngChunk = (type: string, data: Buffer): Buffer => {
      const typeBuf = Buffer.from(type, 'ascii');
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(data.length, 0);
      const crcBuf = Buffer.alloc(4);
      crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
      return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
    };
    const makeGradientDetailPng = (w: number, h: number): Buffer => {
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8; // bit depth
      ihdr[9] = 2; // RGB
      const raw = Buffer.alloc(h * (1 + w * 3));
      for (let y = 0; y < h; y++) {
        const row = y * (1 + w * 3);
        raw[row] = 0;
        for (let x = 0; x < w; x++) {
          const wave = Math.sin(x * 0.08) * Math.cos(y * 0.08);
          raw[row + 1 + x * 3] = Math.round(((x / w) * 0.65 + (wave * 0.5 + 0.5) * 0.35) * 255);
          raw[row + 2 + x * 3] = Math.round(((y / h) * 0.6 + ((x ^ y) & 15) / 40) * 255);
          raw[row + 3 + x * 3] = Math.round((((x + y) % 127) / 127) * 255);
        }
      }
      const idat = zlib.deflateSync(raw, { level: 0 });
      return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
      ]);
    };

    const smallPath = path.join(tmpRoot, 'small.png');
    const bigPath = path.join(tmpRoot, 'oversized.png');
    fs.writeFileSync(smallPath, makeGradientDetailPng(32, 32));
    fs.writeFileSync(bigPath, makeGradientDetailPng(360, 240));

    const smallBytes = fs.statSync(smallPath).size;
    const bigBytes = fs.statSync(bigPath).size;
    expect(smallBytes).toBeLessThan(20_000);
    expect(bigBytes).toBeGreaterThan(80_000);

    // 1. Pass-through check for files already within budget
    const smallRes = ensureRemoteSafePreviewImage(smallPath, { maxBytes: 25_000 });
    expect(smallRes.status).toBe('ok');
    expect(smallRes.compressed).toBe(false);
    expect(smallRes.previewPath).toBe(smallPath);
    expect(smallRes.finalBytes).toBe(smallBytes);

    if (hasNativeSips()) {
      // 2. Sibling-copy compression mode leaves original intact and emits valid JPEG under budget
      const bigRes = ensureRemoteSafePreviewImage(bigPath, { maxBytes: 25_000 });
      expect(bigRes.status).toBe('compressed');
      expect(bigRes.compressed).toBe(true);
      expect(bigRes.previewPath).toBe(path.join(tmpRoot, 'oversized.jpg'));
      expect(bigRes.finalBytes).toBeLessThanOrEqual(25_000);
      expect(fs.existsSync(bigPath)).toBe(true);
      const jpegHeader = fs.readFileSync(bigRes.previewPath).subarray(0, 2);
      expect(jpegHeader[0]).toBe(0xff);
      expect(jpegHeader[1]).toBe(0xd8);

      // 3. Directory sweep with replace=true keeps small.png untouched and removes oversized PNG
      const replaceDir = path.join(tmpRoot, 'replace-dir');
      fs.mkdirSync(replaceDir);
      fs.copyFileSync(smallPath, path.join(replaceDir, 'ok.png'));
      fs.copyFileSync(bigPath, path.join(replaceDir, 'huge.png'));

      const batch = ensureRemoteSafePreviewTargets([replaceDir], {
        maxBytes: 25_000,
        replace: true,
      });
      expect(batch).toHaveLength(2);
      const hugeEntry = batch.find((r) => r.originalPath.endsWith('huge.png'));
      const okEntry = batch.find((r) => r.originalPath.endsWith('ok.png'));
      expect(okEntry?.status).toBe('ok');
      expect(hugeEntry?.status).toBe('compressed');
      expect(hugeEntry?.previewPath.endsWith('huge.jpg')).toBe(true);
      expect(fs.existsSync(path.join(replaceDir, 'huge.png'))).toBe(false);
      expect(fs.existsSync(path.join(replaceDir, 'huge.jpg'))).toBe(true);
      expect(fs.existsSync(path.join(replaceDir, 'ok.png'))).toBe(true);
    }
  }, 15000);

  it('classifies third-party analytics URLs, drains error counters, promotes WebGPU console warnings, and parses preview:compress CLI args', () => {
    expect(isThirdPartyAnalyticsUrl('https://www.googletagmanager.com/gtag/js')).toBe(true);
    expect(isThirdPartyAnalyticsUrl('https://static.cloudflareinsights.com/beacon.min.js')).toBe(true);
    expect(isThirdPartyAnalyticsUrl('https://fractal.skorupski.org/assets/app.js')).toBe(false);

    const listeners = new Map<string, (...args: unknown[]) => void>();
    const fakePage = {
      on: (event: string, cb: (...args: unknown[]) => void) => {
        listeners.set(event, cb);
      },
    } as any;
    const collector = attachRuntimeErrorCollector(fakePage);
    listeners.get('pageerror')?.(new Error('uncaught boom'));
    listeners.get('console')?.({
      type: () => 'warning',
      text: () => 'GPUValidationError: invalid pipeline',
      location: () => ({ url: 'https://fractal.skorupski.org/assets/app.js' }),
    });
    listeners.get('console')?.({
      type: () => 'error',
      text: () => 'GA blocked offline',
      location: () => ({ url: 'https://www.google-analytics.com/g/collect' }),
    });
    listeners.get('requestfailed')?.({
      method: () => 'GET',
      url: () => 'https://www.googletagmanager.com/gtag/js',
      failure: () => ({ errorText: 'ERR_FAILED' }),
    });
    listeners.get('requestfailed')?.({
      method: () => 'GET',
      url: () => 'https://fractal.skorupski.org/assets/missing.js',
      failure: () => ({ errorText: 'ERR_ABORTED' }),
    });

    expect(collector.pageErrors).toEqual(['uncaught boom']);
    expect(collector.consoleErrors).toEqual(['[webgpu-warn] GPUValidationError: invalid pipeline']);
    expect(collector.failedRequests).toHaveLength(1);
    expect(drainRuntimeErrorCount(collector)).toBe(3);
    expect(drainRuntimeErrorCount(collector)).toBe(0);

    expect(parsePreviewCompressArgs(['out.png', '--replace', '--no-recursive', '--json', '--strict', '--max-bytes', '900000'])).toEqual({
      targets: ['out.png'],
      maxBytes: 900000,
      replace: true,
      recursive: false,
      json: true,
      strict: true,
    });
    expect(() => parsePreviewCompressArgs([])).toThrow(/at least one image/i);
    expect(() => parsePreviewCompressArgs(['out.png', '--max-bytes', '0'])).toThrow(/positive integer/i);
    expect(() => parsePreviewCompressArgs(['out.png', '--bogus'])).toThrow(/Unknown CLI argument/i);

    expect(parseViewportSpec('responsive').map((v) => v.name)).toEqual([
      'mobile',
      'mobile-landscape',
      'desktop',
    ]);
    expect(expandSceneSpec('deep,view-peel,fly,share-restore,overflow-open,help-dialog')).toEqual([
      'deep',
      'view-peel',
      'fly',
      'share-restore',
      'overflow-open',
      'help-dialog',
    ]);
  });

  it('detects rect overlaps, horizontal truncation, pairwise collisions, and parses --verify-regressions', () => {
    const a = { left: 10, top: 10, right: 110, bottom: 50, width: 100, height: 40 };
    const touching = { left: 110, top: 10, right: 200, bottom: 50, width: 90, height: 40 };
    const overlapping = { left: 95, top: 30, right: 160, bottom: 70, width: 65, height: 40 };
    const empty = { left: 20, top: 20, right: 20, bottom: 20, width: 0, height: 0 };

    expect(rectsOverlap(a, touching, 1)).toBe(false);
    expect(rectsOverlap(a, overlapping, 1)).toBe(true);
    expect(rectsOverlap(a, empty, 1)).toBe(false);

    expect(isHorizontallyTruncated(104, 104, 1)).toBe(false);
    expect(isHorizontallyTruncated(105, 104, 1)).toBe(false);
    expect(isHorizontallyTruncated(106, 104, 1)).toBe(true);
    expect(isHorizontallyTruncated(10, 0, 1)).toBe(false);

    const pairs = findPairwiseOverlaps(
      [
        { id: 'r1', label: 'Row 1', rect: a },
        { id: 'r2', label: 'Row 2', rect: touching },
        { id: 'r3', label: 'Row 3', rect: overlapping },
      ],
      1,
    );
    expect(pairs.map(([x, y]) => `${x.id}:${y.id}`)).toEqual(['r1:r3', 'r2:r3']);

    expect(parseUiProbeArgs(['--scene', 'overflow-open,help-dialog']).verifyRegressions).toBe(false);
    expect(parseUiProbeArgs(['--scene', 'default', '--verify-regressions']).verifyRegressions).toBe(true);
    expect(() => parseUiProbeArgs(['--not-a-real-flag'])).toThrow(/Unknown CLI argument/i);
  });
});
