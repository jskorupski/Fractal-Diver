import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Antigravity Remote upstream proxy hard reassembly cap (`2 MiB`).
 */
export const REMOTE_PROXY_HARD_LIMIT_BYTES = 2 * 1024 * 1024; // 2,097,152 bytes

/**
 * Default preview byte ceiling (`1.4 MB` ~ `1.33 MiB`).
 * Leaves ample headroom below the 2 MiB proxy limit even when responses are base64-wrapped (~1.34x).
 */
export const DEFAULT_REMOTE_PREVIEW_MAX_BYTES = 1_400_000;

export const SUPPORTED_PREVIEW_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const DEFAULT_QUALITY_LADDER = [86, 78, 70, 62, 54] as const;
const DEFAULT_SCALE_LADDER = [0.85, 0.72, 0.6, 0.48, 0.36, 0.25] as const;

export interface PreviewCompressOptions {
  /** Maximum allowed byte size before triggering compression (default: 1,400,000 bytes). */
  maxBytes?: number;
  /**
   * When true, replace the original file (removing an oversized `.png`/`.webp` after writing `.jpg`,
   * or atomically replacing an oversized `.jpg` in place).
   * When false (default), preserve the original file and write a remote-safe sibling `.jpg`.
   */
  replace?: boolean;
  /** Descending JPEG quality values (1..100) tried at full resolution first. */
  qualityLadder?: readonly number[];
  /** Descending scale factors tried only if full-resolution JPEG still exceeds `maxBytes`. */
  scaleLadder?: readonly number[];
}

export interface PreviewCompressResult {
  status: 'ok' | 'compressed' | 'skipped' | 'failed';
  originalPath: string;
  previewPath: string;
  originalBytes: number;
  finalBytes: number;
  compressed: boolean;
  quality?: number;
  scale?: number;
  reason?: string;
}

const SIPS_BIN = '/usr/bin/sips';

export function hasNativeSips(): boolean {
  return process.platform === 'darwin' && fs.existsSync(SIPS_BIN);
}

function getImagePixelDimensions(filePath: string): { width: number; height: number } | null {
  try {
    const out = execFileSync(SIPS_BIN, ['-g', 'pixelWidth', '-g', 'pixelHeight', filePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const wMatch = /pixelWidth:\s*(\d+)/.exec(out);
    const hMatch = /pixelHeight:\s*(\d+)/.exec(out);
    if (!wMatch || !hMatch) return null;
    const width = Number(wMatch[1]);
    const height = Number(hMatch[1]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null;
    }
    return { width, height };
  } catch {
    return null;
  }
}

function encodeJpegWithSips(
  inputPath: string,
  outputPath: string,
  quality: number,
  maxEdgePx?: number,
): number {
  const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality)];
  if (typeof maxEdgePx === 'number' && Number.isFinite(maxEdgePx) && maxEdgePx >= 64) {
    args.push('-Z', String(Math.round(maxEdgePx)));
  }
  args.push(inputPath, '--out', outputPath);
  execFileSync(SIPS_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  return fs.statSync(outputPath).size;
}

function resolveCompressedOutputPath(absInput: string, replace: boolean): string {
  const dir = path.dirname(absInput);
  const ext = path.extname(absInput).toLowerCase();
  const stem = path.basename(absInput, path.extname(absInput));
  if (ext === '.jpg' || ext === '.jpeg') {
    return replace ? absInput : path.join(dir, `${stem}.preview.jpg`);
  }
  return path.join(dir, `${stem}.jpg`);
}

/**
 * Ensures an image preview fits safely within `maxBytes` for remote UI proxying:
 * - Images already `<= maxBytes` are returned untouched (`status: 'ok'`, `compressed: false`).
 * - Oversized images are compressed via macOS `sips` (JPEG quality pass first, then gentle downscale
 *   only if full-resolution JPEG still exceeds `maxBytes`).
 */
export function ensureRemoteSafePreviewImage(
  inputPath: string,
  options: PreviewCompressOptions = {},
): PreviewCompressResult {
  const absInput = path.resolve(inputPath);
  const maxBytes =
    typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEFAULT_REMOTE_PREVIEW_MAX_BYTES;
  const replace = Boolean(options.replace);
  const qualityLadder =
    options.qualityLadder && options.qualityLadder.length > 0
      ? options.qualityLadder
      : DEFAULT_QUALITY_LADDER;
  const scaleLadder =
    options.scaleLadder && options.scaleLadder.length > 0
      ? options.scaleLadder
      : DEFAULT_SCALE_LADDER;

  if (!fs.existsSync(absInput)) {
    return {
      status: 'failed',
      originalPath: absInput,
      previewPath: absInput,
      originalBytes: 0,
      finalBytes: 0,
      compressed: false,
      reason: 'File does not exist',
    };
  }

  const stat = fs.statSync(absInput);
  const originalBytes = stat.size;
  if (originalBytes <= maxBytes) {
    return {
      status: 'ok',
      originalPath: absInput,
      previewPath: absInput,
      originalBytes,
      finalBytes: originalBytes,
      compressed: false,
    };
  }

  if (!hasNativeSips()) {
    return {
      status: 'skipped',
      originalPath: absInput,
      previewPath: absInput,
      originalBytes,
      finalBytes: originalBytes,
      compressed: false,
      reason: 'Native macOS sips compressor unavailable on this platform',
    };
  }

  const targetPath = resolveCompressedOutputPath(absInput, replace);
  const tmpPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp.jpg`,
  );

  try {
    let bestBytes = Number.POSITIVE_INFINITY;
    let bestQuality: number = qualityLadder[0];
    let bestScale = 1;
    let metBudget = false;

    // 1. Try full-resolution JPEG across quality ladder first (preserves sharp text & micro-detail)
    for (const q of qualityLadder) {
      const bytes = encodeJpegWithSips(absInput, tmpPath, q);
      bestBytes = bytes;
      bestQuality = q;
      bestScale = 1;
      if (bytes <= maxBytes) {
        metBudget = true;
        break;
      }
    }

    // 2. Only downscale if full-resolution JPEG still exceeded maxBytes (e.g., huge tall contact sheets)
    if (!metBudget) {
      const dims = getImagePixelDimensions(absInput);
      const maxEdge = dims ? Math.max(dims.width, dims.height) : 0;
      if (maxEdge > 0) {
        const downscaleQuality = Math.min(76, qualityLadder[Math.min(1, qualityLadder.length - 1)]);
        const fallbackQuality = Math.min(60, qualityLadder[qualityLadder.length - 1]);
        for (const scale of scaleLadder) {
          const targetEdge = Math.max(64, Math.min(maxEdge, Math.round(maxEdge * scale)));
          let bytes = encodeJpegWithSips(absInput, tmpPath, downscaleQuality, targetEdge);
          let usedQuality = downscaleQuality;
          if (bytes > maxBytes && fallbackQuality < downscaleQuality) {
            bytes = encodeJpegWithSips(absInput, tmpPath, fallbackQuality, targetEdge);
            usedQuality = fallbackQuality;
          }
          bestBytes = bytes;
          bestQuality = usedQuality;
          bestScale = scale;
          if (bytes <= maxBytes) {
            metBudget = true;
            break;
          }
        }
      }
    }

    fs.renameSync(tmpPath, targetPath);
    if (replace && targetPath !== absInput && fs.existsSync(absInput)) {
      fs.unlinkSync(absInput);
    }

    return {
      status: metBudget ? 'compressed' : 'failed',
      originalPath: absInput,
      previewPath: targetPath,
      originalBytes,
      finalBytes: bestBytes,
      compressed: true,
      quality: bestQuality,
      scale: bestScale,
      ...(metBudget
        ? {}
        : {
            reason: `Still exceeds maxBytes (${bestBytes} > ${maxBytes}) after compression ladder`,
          }),
    };
  } catch (err) {
    return {
      status: 'failed',
      originalPath: absInput,
      previewPath: absInput,
      originalBytes,
      finalBytes: originalBytes,
      compressed: false,
      reason: (err as Error).message,
    };
  } finally {
    if (fs.existsSync(tmpPath)) {
      fs.rmSync(tmpPath, { force: true });
    }
  }
}

function collectImagePaths(
  targetPath: string,
  recursive: boolean,
  out: string[],
): void {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    out.push(abs);
    return;
  }
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    out.push(abs);
    return;
  }
  if (!stat.isDirectory()) return;

  const entries = fs
    .readdirSync(abs, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(abs, entry.name);
    if (entry.isDirectory()) {
      if (recursive) collectImagePaths(full, true, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.preview.jpg')) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (SUPPORTED_PREVIEW_IMAGE_EXTS.has(ext)) {
      out.push(full);
    }
  }
}

/**
 * Checks one or more files/directories and compresses only those exceeding `maxBytes`.
 */
export function ensureRemoteSafePreviewTargets(
  targets: readonly string[],
  options: PreviewCompressOptions & { recursive?: boolean } = {},
): PreviewCompressResult[] {
  const recursive = options.recursive ?? true;
  const collected: string[] = [];
  for (const target of targets) {
    collectImagePaths(target, recursive, collected);
  }
  const uniquePaths = Array.from(new Set(collected));
  return uniquePaths.map((filePath) => ensureRemoteSafePreviewImage(filePath, options));
}

export function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}
