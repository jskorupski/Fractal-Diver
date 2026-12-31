/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  buildAccumSignature,
  createAccumMaterial,
  createAccumRtOptions,
  createBlitMaterial,
  createFractalUniforms,
  createFullscreenTriangleGeometry,
  createInteractiveMaterial,
  createPlaceholderTex,
  halton,
  writeFractalUniforms,
  type AccumSignatureInput,
  type FractalUniformInit,
} from './fractalPipeline';
import { DEFAULT_RENDER_CONFIG, type RenderConfig } from '../renderConfig/types';

function makeInit(overrides: Partial<FractalUniformInit> = {}): FractalUniformInit {
  return {
    width: 1280,
    height: 720,
    fractalType: 0,
    hi: [0, 0, -4.1666665],
    lo: [0, 0, -1.6e-7],
    sub: [0, 0, 0],
    worldScale: 0.8333333,
    log2Zoom: Math.log2(1.2),
    rotation: new THREE.Quaternion(0, 0, 0, 1),
    precisionMode: 0,
    interacting: 0,
    interactionType: 0,
    adaptiveIterations: 10,
    adaptiveSettledIterations: 16,
    settleTime: 1.0,
    interactiveSteps: 120,
    settledSteps: 800,
    interactiveEpsilon: 0.0005,
    settledEpsilon: 0.0001,
    slicerEnabled: false,
    slicerOffset: 0,
    slicerAxis: 2,
    param0: 1.5,
    param1: 8.0,
    param2: 0,
    param3: 0,
    baseColor: '#cba17c',
    accentColor: '#b37229',
    ...overrides,
  };
}

function makeSigInput(overrides: Partial<AccumSignatureInput> = {}): AccumSignatureInput {
  return {
    fractalType: 0,
    position: [0, 0, -4.166666666666667],
    focusDist: 4.166666666666667,
    rotation: new THREE.Quaternion(0, 0, 0, 1),
    precisionMode: 0,
    adaptiveSettledIterations: 16,
    settledSteps: 800,
    settledEpsilon: 0.0001,
    slicerEnabled: false,
    slicerOffset: 0,
    slicerAxis: 2,
    focalLength: 1.5,
    param1: 8.0,
    param2: 0,
    param3: 0,
    baseColor: '#cba17c',
    accentColor: '#b37229',
    physW: 1280,
    physH: 720,
    renderConfig: DEFAULT_RENDER_CONFIG,
    ...overrides,
  };
}

describe('fractalPipeline', () => {
  it('writes default and customized RenderConfig uniforms with bitmask flags and normalized keyDir', () => {
    const uniforms = createFractalUniforms(makeInit());

    expect(uniforms.uniformLightMain.value.w).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.keyIntensity, 6);
    expect(uniforms.uniformLightFill.value.x).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.fillIntensity, 6);
    expect(uniforms.uniformLightFill.value.y).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.ambient, 6);
    expect(uniforms.uniformLightFill.value.z).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.specPower, 6);
    expect(uniforms.uniformLightFill.value.w).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.specStrength, 6);
    expect(uniforms.uniformColorOpts.value.x).toBeCloseTo(1.35, 6);
    expect(uniforms.uniformAtmosphere.value.x).toBeCloseTo(0.25, 6);
    expect(uniforms.uniformAtmosphere.value.w).toBeCloseTo(1.0, 6);
    // Bit 0 (AO) | Bit 1 (Fog) = 3, Bit 2 (slicerInvert) = 0
    expect(uniforms.uniformRenderFlags.value).toBe(3);

    const customCfg: RenderConfig = {
      lighting: {
        keyDir: [0, 3, 4], // non-unit vector -> must normalize to (0, 0.6, 0.8)
        keyIntensity: 1.4,
        fillIntensity: 0.5,
        ambient: 0.2,
        specPower: 64,
        specStrength: 0.45,
        rimStrength: 0.3,
      },
      material: {
        exposure: 1.8,
        trapBias: 0.25,
        variationMix: 0.18,
        paletteMode: 1,
      },
      atmosphere: {
        fogDensity: 0.6,
        fogStart: 8.0,
        fogScaleExp: 0.75,
        aoStrength: 1.5,
        fogColor: '#112233',
        skyColor: '#050607',
      },
      flags: {
        aoEnabled: false,
        fogEnabled: true,
        slicerInvert: true,
      },
    };

    writeFractalUniforms(uniforms, makeInit({ renderConfig: customCfg }));
    expect(uniforms.uniformLightMain.value.x).toBeCloseTo(0, 6);
    expect(uniforms.uniformLightMain.value.y).toBeCloseTo(0.6, 6);
    expect(uniforms.uniformLightMain.value.z).toBeCloseTo(0.8, 6);
    expect(uniforms.uniformLightMain.value.w).toBeCloseTo(1.4, 6);
    expect(uniforms.uniformColorOpts.value.x).toBeCloseTo(1.8, 6);
    expect(uniforms.uniformColorOpts.value.y).toBeCloseTo(0.3, 6);
    expect(uniforms.uniformColorOpts.value.z).toBeCloseTo(0.18, 6);
    expect(uniforms.uniformColorOpts.value.w).toBeCloseTo(0.25, 6);
    expect(uniforms.uniformAtmosphere.value.x).toBeCloseTo(0.6, 6);
    expect(uniforms.uniformAtmosphere.value.w).toBeCloseTo(1.5, 6);
    expect(uniforms.uniformFogColor.value.getHexString()).toBe('112233');
    expect(uniforms.uniformSkyColor.value.getHexString()).toBe('050607');
    // Bit 1 (Fog=2) | Bit 2 (slicerInvert=4) = 6
    expect(uniforms.uniformRenderFlags.value).toBe(6);
  });

  it('invalidates buildAccumSignature on any RenderConfig change while remaining stable for defaults', () => {
    const baseSig = buildAccumSignature(makeSigInput());
    expect(buildAccumSignature(makeSigInput({ renderConfig: undefined }))).toBe(baseSig);

    const changedLighting: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyIntensity: 1.25 },
    };
    const changedFog: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere, fogColor: '#102030' },
    };
    const changedFlags: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      flags: { ...DEFAULT_RENDER_CONFIG.flags, slicerInvert: true },
    };

    const sLight = buildAccumSignature(makeSigInput({ renderConfig: changedLighting }));
    const sFog = buildAccumSignature(makeSigInput({ renderConfig: changedFog }));
    const sFlag = buildAccumSignature(makeSigInput({ renderConfig: changedFlags }));

    expect(new Set([baseSig, sLight, sFog, sFlag]).size).toBe(4);

    // Reserved/unwired material.paletteMode must NOT invalidate accumSig
    const changedPaletteOnly: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      material: { ...DEFAULT_RENDER_CONFIG.material, paletteMode: 3 },
    };
    expect(buildAccumSignature(makeSigInput({ renderConfig: changedPaletteOnly }))).toBe(baseSig);
    const changedPaletteAndExposure: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      material: { ...DEFAULT_RENDER_CONFIG.material, paletteMode: 2, exposure: 1.9 },
    };
    const changedExposureOnly: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      material: { ...DEFAULT_RENDER_CONFIG.material, exposure: 1.9 },
    };
    expect(buildAccumSignature(makeSigInput({ renderConfig: changedPaletteAndExposure }))).toBe(
      buildAccumSignature(makeSigInput({ renderConfig: changedExposureOnly })),
    );
  });

  it('computes deterministic Halton low-discrepancy terms inside [0, 1)', () => {
    expect(halton(0, 2)).toBe(0);
    expect(halton(1, 2)).toBeCloseTo(0.5, 8);
    expect(halton(2, 2)).toBeCloseTo(0.25, 8);
    expect(halton(1, 3)).toBeCloseTo(1 / 3, 8);
    for (let i = 0; i < 32; i++) {
      const hx = halton(i, 2);
      const hy = halton(i, 3);
      expect(hx).toBeGreaterThanOrEqual(0);
      expect(hx).toBeLessThan(1);
      expect(hy).toBeGreaterThanOrEqual(0);
      expect(hy).toBeLessThan(1);
    }
  });

  it('skips redundant color.set and Matrix3 math when hex strings, quaternion, and renderConfig match across calls', () => {
    const uniforms = createFractalUniforms(makeInit());
    const init = makeInit();
    writeFractalUniforms(uniforms, init);

    const setColorSpy = vi.spyOn(uniforms.uniformBaseColor.value, 'set');
    const setFogColorSpy = vi.spyOn(uniforms.uniformFogColor.value, 'set');

    // Identical hex colors + quaternion + renderConfig ref -> skips Color.set completely
    writeFractalUniforms(uniforms, init);
    expect(setColorSpy).not.toHaveBeenCalled();
    expect(setFogColorSpy).not.toHaveBeenCalled();

    // Changing baseColor calls Color.set only once for the changed uniform
    writeFractalUniforms(uniforms, makeInit({ baseColor: '#123456' }));
    expect(setColorSpy).toHaveBeenCalledTimes(1);
    expect(setFogColorSpy).not.toHaveBeenCalled();

    // Identical buildAccumSignature input hits WeakMap cache on RenderConfig cleanly
    expect(buildAccumSignature(makeSigInput())).toBe(buildAccumSignature(makeSigInput()));

    // Default-by-value RenderConfig (distinct object ref) produces identical signature to DEFAULT_RENDER_CONFIG
    const clonedDefault: RenderConfig = {
      lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyDir: [...DEFAULT_RENDER_CONFIG.lighting.keyDir] },
      material: { ...DEFAULT_RENDER_CONFIG.material },
      atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere },
      flags: { ...DEFAULT_RENDER_CONFIG.flags },
    };
    const baseSig = buildAccumSignature(makeSigInput());
    expect(buildAccumSignature(makeSigInput({ renderConfig: clonedDefault }))).toBe(baseSig);

    // Custom non-default RenderConfig hits WeakMap cache on second call
    const customCfg: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyIntensity: 2.2 },
    };
    const customSig1 = buildAccumSignature(makeSigInput({ renderConfig: customCfg }));
    const customSig2 = buildAccumSignature(makeSigInput({ renderConfig: customCfg }));
    expect(customSig2).toBe(customSig1);
    expect(customSig1).not.toBe(baseSig);

    // Every non-RenderConfig input invalidates buildAccumSignature
    const fieldOverrides: Array<Partial<AccumSignatureInput>> = [
      { fractalType: 1 },
      { position: [0.1, 0, -4.166666666666667] },
      { focusDist: 2.0 },
      { rotation: new THREE.Quaternion(0, 0.7071068, 0, 0.7071068) },
      { precisionMode: 1 },
      { adaptiveSettledIterations: 24 },
      { settledSteps: 400 },
      { settledEpsilon: 0.0002 },
      { slicerEnabled: true },
      { slicerOffset: 0.5 },
      { slicerAxis: 3 },
      { focalLength: 0.9 },
      { param1: 9.0 },
      { param2: 0.25 },
      { param3: -0.5 },
      { baseColor: '#111111' },
      { accentColor: '#eeeeee' },
      { physW: 1920 },
      { physH: 1080 },
    ];
    for (const override of fieldOverrides) {
      expect(buildAccumSignature(makeSigInput(override))).not.toBe(baseSig);
    }

    // Changing rotation, accentColor, fogColor, skyColor, and empty color fallbacks invalidate write cache
    const setAccentSpy = vi.spyOn(uniforms.uniformAccentColor.value, 'set');
    const setSkySpy = vi.spyOn(uniforms.uniformSkyColor.value, 'set');
    const setRotSpy = vi.spyOn(uniforms.uniformRotation.value, 'setFromMatrix4');
    const changedCfg: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyDir: [1, 0, 0] }, // already unit length
      atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere, fogColor: '#223344', skyColor: '#556677' },
    };
    writeFractalUniforms(
      uniforms,
      makeInit({
        rotation: new THREE.Quaternion(0, 0.7071068, 0, 0.7071068),
        accentColor: '#abcdef',
        jitterX: 0.25,
        jitterY: 0.5,
        sampleIndex: 3,
        renderConfig: changedCfg,
      }),
    );
    expect(setRotSpy).toHaveBeenCalledTimes(1);
    expect(setAccentSpy).toHaveBeenCalledTimes(1);
    expect(setFogColorSpy).toHaveBeenCalledTimes(1);
    expect(setSkySpy).toHaveBeenCalledTimes(1);
    expect(uniforms.uniformJitter.value.x).toBeCloseTo(0.25, 6);
    expect(uniforms.uniformJitter.value.y).toBeCloseTo(0.5, 6);
    expect(uniforms.uniformSampleIndex.value).toBe(3);
    expect(uniforms.uniformLightMain.value.x).toBeCloseTo(1, 6);
    expect(uniforms.uniformLightMain.value.y).toBeCloseTo(0, 6);
    expect(uniforms.uniformLightMain.value.z).toBeCloseTo(0, 6);

    // Omitting optional fields (width/height/jitter/sampleIndex/interacting/settleTime) preserves prior values
    writeFractalUniforms(uniforms, {
      ...makeInit({ baseColor: '', accentColor: '' }),
      width: undefined,
      height: undefined,
      jitterX: undefined,
      jitterY: undefined,
      sampleIndex: undefined,
      interacting: undefined,
      settleTime: undefined,
      renderConfig: {
        ...DEFAULT_RENDER_CONFIG,
        atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere, fogColor: '', skyColor: '' },
      },
    });
    expect(uniforms.uniformResolution.value.x).toBe(1280);
    expect(uniforms.uniformJitter.value.x).toBeCloseTo(0.25, 6);
    expect(uniforms.uniformSampleIndex.value).toBe(3);
    expect(uniforms.uniformBaseColor.value.getHexString()).toBe('ffffff');
    expect(uniforms.uniformAccentColor.value.getHexString()).toBe('ffffff');
    expect(uniforms.uniformFogColor.value.getHexString()).toBe('000000');
    expect(uniforms.uniformSkyColor.value.getHexString()).toBe('000000');
  });

  it('falls back to default keyDir on zero-length/NaN/Infinity keyDir and builds fullscreen triangle, placeholder tex, RT options, and NodeMaterials', () => {
    const uniforms = createFractalUniforms(
      makeInit({
        baseColor: '',
        accentColor: '',
        renderConfig: {
          ...DEFAULT_RENDER_CONFIG,
          lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyIntensity: 99 }, // clamped on init
        },
      }),
    );
    expect(uniforms.uniformLightMain.value.w).toBe(4);
    expect(uniforms.uniformBaseColor.value.getHexString()).toBe('ffffff');

    for (const badDir of [
      [0, 0, 0] as const,
      [Number.NaN, 0, 1] as const,
      [Infinity, 0, 0] as const,
    ]) {
      writeFractalUniforms(
        uniforms,
        makeInit({
          renderConfig: {
            ...DEFAULT_RENDER_CONFIG,
            lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyDir: badDir },
          },
        }),
      );
      expect(uniforms.uniformLightMain.value.x).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.keyDir[0], 6);
      expect(uniforms.uniformLightMain.value.y).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.keyDir[1], 6);
      expect(uniforms.uniformLightMain.value.z).toBeCloseTo(DEFAULT_RENDER_CONFIG.lighting.keyDir[2], 6);
    }

    const geom = createFullscreenTriangleGeometry();
    expect(geom.drawRange).toEqual({ start: 0, count: 3 });
    geom.dispose();

    const placeholder = createPlaceholderTex();
    expect(placeholder.image.width).toBe(1);
    expect(placeholder.image.height).toBe(1);
    expect(placeholder.minFilter).toBe(THREE.NearestFilter);
    expect(placeholder.colorSpace).toBe(THREE.LinearSRGBColorSpace);
    placeholder.dispose();

    const f32Rt = createAccumRtOptions(true);
    const f16Rt = createAccumRtOptions(false);
    expect(f32Rt.type).toBe(THREE.FloatType);
    expect(f16Rt.type).toBe(THREE.HalfFloatType);
    expect(f32Rt.depthBuffer).toBe(false);
    expect(f16Rt.samples).toBe(0);

    const fakeShader = vi.fn((args: Record<string, unknown>) => ({ _shader: true, args })) as any;
    const interactiveMat = createInteractiveMaterial(fakeShader, uniforms);
    const accumMat = createAccumMaterial(fakeShader, uniforms, { _tex: 'history' });
    const blitMat = createBlitMaterial({ _tex: 'blit' });
    expect(fakeShader).toHaveBeenCalledTimes(2);
    expect(interactiveMat.depthTest).toBe(false);
    expect(interactiveMat.blending).toBe(THREE.NoBlending);
    expect(interactiveMat.vertexNode).toBeTruthy();
    expect(interactiveMat.fragmentNode).toBeTruthy();
    expect(accumMat.depthWrite).toBe(false);
    expect(accumMat.vertexNode).toBeTruthy();
    expect(accumMat.fragmentNode).toBeTruthy();
    expect(blitMat.vertexNode).toBeTruthy();
    expect(blitMat.fragmentNode).toBeTruthy();
    interactiveMat.dispose();
    accumMat.dispose();
    blitMat.dispose();
  });

  it('falls back to uv() when screenCoordinate is unavailable and skips vertexNode when array/vertexIndex are absent', async () => {
    vi.resetModules();
    const uvMock = vi.fn(() => ({ isFallbackUv: true }));
    vi.doMock('three/tsl', async () => {
      const { createThreeTslMock } = await import('../test/threeWebGpuMock');
      return {
        ...createThreeTslMock(),
        screenCoordinate: null,
        array: null,
        vertexIndex: null,
        uv: uvMock,
      };
    });
    try {
      const mod = await import('./fractalPipeline');
      const uniforms = mod.createFractalUniforms(makeInit());
      const fakeShader = vi.fn((args: Record<string, unknown>) => args) as any;
      const res = mod.buildFractalColorNode(fakeShader, uniforms) as unknown as Record<string, unknown>;
      expect(uvMock).toHaveBeenCalledTimes(1);
      expect(res.vUv).toEqual({ isFallbackUv: true });

      const mat = mod.createBlitMaterial({ _tex: 'blit' });
      expect(mat.vertexNode).toBeFalsy();
      mat.dispose();
    } finally {
      vi.doUnmock('three/tsl');
      vi.resetModules();
    }
  });
});
