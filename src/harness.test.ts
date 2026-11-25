import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkDistFreshness,
  isWebGpuValidationWarning,
  parseViewportSpec,
} from '../scripts/lib/agent-harness';
import { expandSceneSpec } from '../scripts/ui-probe';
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
});
