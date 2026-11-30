/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { FractalShaderModule, ShaderRegime } from '../fractals/types.ts';
import { WGSL_SLICER_CSG_DF64, WGSL_SLICER_CSG_F32 } from './slicer.ts';

function branchKeyword(index: number): string {
  return index === 0 ? `if` : `else if`;
}

function formatFloat(value: number, minDecimals = 1): string {
  const s = String(value);
  if (s.includes('.') || /[eE]/.test(s)) return s;
  return value.toFixed(minDecimals);
}

/**
 * Generates `fn getItersPerOctave(fractalType: i32, param1: f32) -> f32` from
 * registered fractal shader modules.
 */
export function buildItersPerOctave(modules: readonly FractalShaderModule[]): string {
  const last = modules[modules.length - 1];
  const branches = modules
    .slice(0, -1)
    .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      ${m.itersPerOctaveWgsl}\n    }`)
    .join(` `);
  return `
  fn getItersPerOctave(fractalType: i32, param1: f32) -> f32 {
    ${branches}
    ${last.itersPerOctaveWgsl}
  }
`;
}

/**
 * Generates `df64FloorFrac` selection, distinguishing triple-float (`tf`) fractals
 * (`1e-15`) from standard `df64` fractals (`6.0 * maxOriginAbs * 7.105427e-15`).
 */
export function buildDf64FloorExpr(modules: readonly FractalShaderModule[]): string {
  const tfIds = modules.filter((m) => m.usesTripleFloatOrigin).map((m) => `uniformType == ${m.id}`);
  const tfCond = tfIds.length > 0 ? tfIds.join(` || `) : `false`;
  return `let df64FloorFrac = select(6.0 * maxOriginAbs * 7.105427e-15, 1e-15, ${tfCond});`;
}

/**
 * Generates the precision-regime normal finite-difference floor block.
 */
export function buildEpsFloorBlock(
  modules: readonly FractalShaderModule[],
  regime: ShaderRegime,
): string {
  if (regime === 'f32') {
    return `let epsFloorFrac = f32FloorFrac;`;
  }
  const df64FloorExpr = buildDf64FloorExpr(modules);
  if (regime === 'df64') {
    return `${df64FloorExpr}
          let epsFloorFrac = df64FloorFrac;`;
  }
  return `${df64FloorExpr}
          let epsFloorFrac = select(f32FloorFrac, df64FloorFrac, uniformPrecisionMode == 1);`;
}

/**
 * Generates per-fractal `df64` step cap assignments from `FRACTAL_DEF_BY_ID[id].marchPolicy.df64StepCap`.
 */
export function buildDf64StepCapLogic(modules: readonly FractalShaderModule[]): string {
  const baseInteractive = 80;
  const baseSettled = 240;
  const overrides = modules.filter(
    (m) =>
      m.def.marchPolicy.df64StepCap.interactive !== baseInteractive ||
      m.def.marchPolicy.df64StepCap.settled !== baseSettled,
  );
  const branches = overrides
    .map((m, idx) => {
      const cap = m.def.marchPolicy.df64StepCap;
      const stmts: string[] = [];
      if (cap.interactive !== baseInteractive) {
        stmts.push(`interactiveDfSteps = ${formatFloat(cap.interactive)};`);
      }
      if (cap.settled !== baseSettled) {
        stmts.push(`settledDfSteps = ${formatFloat(cap.settled)};`);
      }
      return `${branchKeyword(idx)} (uniformType == ${m.id}) { ${stmts.join(` `)} }`;
    })
    .join(` `);
  return `var interactiveDfSteps = ${formatFloat(baseInteractive)};
    var settledDfSteps = ${formatFloat(baseSettled)};
    ${branches}`;
}

/**
 * Generates the `df64` step-cap clamp block for the active shader regime.
 */
export function buildDf64StepCapBlock(
  modules: readonly FractalShaderModule[],
  regime: ShaderRegime,
): string {
  if (regime === 'f32') return ``;
  const stepCapLogic = buildDf64StepCapLogic(modules);
  if (regime === 'df64') {
    return `\n    ${stepCapLogic}\n    maxSteps = min(maxSteps, i32(mix(interactiveDfSteps, settledDfSteps, clampedSettle)));`;
  }
  return `\n    ${stepCapLogic}\n    if (uniformPrecisionMode == 1) { maxSteps = min(maxSteps, i32(mix(interactiveDfSteps, settledDfSteps, clampedSettle))); }`;
}

/**
 * Generates `df64MinConeWorld` using `excludeFromDf64MinCone` from `FRACTAL_DEF_BY_ID[id].marchPolicy`.
 */
export function buildDf64MinConeBlock(
  modules: readonly FractalShaderModule[],
  regime: ShaderRegime,
): string {
  if (regime === 'f32') {
    return `\n    let df64MinConeWorld = 0.0;`;
  }
  const excluded = modules
    .filter((m) => m.def.marchPolicy.excludeFromDf64MinCone)
    .map((m) => `uniformType != ${m.id}`);
  const maxOriginTopExpr = `let maxOriginAbsTop = max(1.0, max(abs(uniformOriginHi.x), max(abs(uniformOriginHi.y), abs(uniformOriginHi.z))));`;
  const condParts = regime === 'dual' ? [`uniformPrecisionMode == 1`, ...excluded] : excluded;
  const cond = condParts.length > 0 ? condParts.join(` && `) : `true`;
  return `\n    ${maxOriginTopExpr}\n    let df64MinConeWorld = select(0.0, 12.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale, ${cond});`;
}

/**
 * Generates per-fractal `df64` iteration cap logic.
 */
export function buildDf64IterCapLogic(modules: readonly FractalShaderModule[]): string {
  return modules
    .map((m, idx) => `${branchKeyword(idx)} (uniformType == ${m.id}) {\n        ${m.df64IterCapWgsl}\n      }`)
    .join(`\n      `);
}

/**
 * Generates the `maxIterCap` block for the active shader regime.
 */
export function buildDf64IterCapBlock(
  modules: readonly FractalShaderModule[],
  regime: ShaderRegime,
): string {
  if (regime === 'f32') return ``;
  const iterCapLogic = buildDf64IterCapLogic(modules);
  if (regime === 'df64') {
    return `\n    var maxIterCap = 384.0;\n    ${iterCapLogic}`;
  }
  return `\n    var maxIterCap = 384.0;\n    if (uniformPrecisionMode == 1) {\n      ${iterCapLogic}\n    }`;
}

/**
 * Generates `minLip` and `baseOmega` over-relaxation policy variables from
 * `FRACTAL_DEF_BY_ID[id].marchPolicy.stepper` and each module's `minLipWgsl`.
 */
export function buildStepperPolicyBlock(modules: readonly FractalShaderModule[]): string {
  const conservative = modules.filter((m) => m.def.marchPolicy.stepper.kind === 'conservative');
  const exact = modules.filter((m) => m.def.marchPolicy.stepper.kind === 'exact');

  const preMinLip = conservative
    .map((m) => m.preMinLipWgsl)
    .filter((s): s is string => Boolean(s))
    .join(`\n    `);

  const useConservativeExpr = conservative.map((m) => `uniformType == ${m.id}`).join(` || `);

  const defaultConsMinLip = conservative[0]?.minLipWgsl ?? `0.45`;
  let consMinLipExpr = defaultConsMinLip;
  for (const m of conservative) {
    if (m.minLipWgsl && m.minLipWgsl !== defaultConsMinLip) {
      consMinLipExpr = `select(${consMinLipExpr}, ${m.minLipWgsl}, uniformType == ${m.id})`;
    }
  }

  const omegaExpr = (m: FractalShaderModule) =>
    m.baseOmegaWgsl ?? formatFloat(m.def.marchPolicy.stepper.baseOmega, 2);
  let exactOmegaExpr = exact.length > 0 ? omegaExpr(exact[0]) : `1.35`;
  for (let i = 1; i < exact.length; i++) {
    const m = exact[i];
    exactOmegaExpr = `select(${exactOmegaExpr}, ${omegaExpr(m)}, uniformType == ${m.id})`;
  }
  const conservativeOmega =
    conservative.length > 0 ? formatFloat(conservative[0].def.marchPolicy.stepper.baseOmega, 2) : `1.25`;

  return `${preMinLip ? `${preMinLip}\n    ` : ``}let useConservativeLip = ${useConservativeExpr};
    let consMinLip = ${consMinLipExpr};
    let minLip = select(1.0, consMinLip, useConservativeLip);
    let baseOmega = select(${exactOmegaExpr}, ${conservativeOmega}, useConservativeLip);`;
}

const WGSL_FRACTAL_DATA_PARAMS = `
    originHi: vec3<f32>,
    originLo: vec3<f32>,
    originSub: vec3<f32>,
    deltaFrac: vec3<f32>,
    fractalType: i32,
    params: vec4<f32>,
    iterFloat: f32,
    coneWorld: f32,
    effectiveSettle: f32,
    slicerEnabled: f32,
    slicerOffset: f32,
    slicerAxis: i32,
    log2Zoom: f32,
    zeroGuard: f32,
    precisionMode: i32
`;

const WGSL_FRACTAL_DATA_ARGS = `
      originHi,
      originLo,
      originSub,
      deltaFrac,
      fractalType,
      params,
      iterFloat,
      coneWorld,
      effectiveSettle,
      slicerEnabled,
      slicerOffset,
      slicerAxis,
      log2Zoom,
      zeroGuard,
      precisionMode
`;

/**
 * Generates `fn getFractalDataF32(...) -> vec2<f32>` dispatching all modules' `f32` kernels.
 */
export function buildGetFractalDataF32(modules: readonly FractalShaderModule[]): string {
  const dispatchBranches = modules
    .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      data = ${m.f32DispatchCallWgsl};\n    }`)
    .join(` `);

  return `
  fn getFractalDataF32(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    let kCone = mix(4.0, 16.0, effectiveSettle);
    let kConeSierp = mix(5.0, 24.0, effectiveSettle);
    let kConeMbox = mix(16.0, 96.0, effectiveSettle);
    let kEscape = mix(64.0, 256.0, effectiveSettle);
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let pt = originHi + dfBarrier3(originLo + deltaFrac, zeroMask);
    ${dispatchBranches}

    ${WGSL_SLICER_CSG_F32}
    return data;
  }
`;
}

/**
 * Generates `fn getFractalDataDf64(...) -> vec2<f32>` dispatching 72-bit `tf` and `df64`
 * kernels, sinking `makePointDf` below unsliced triple-float evaluations.
 */
export function buildGetFractalDataDf64(modules: readonly FractalShaderModule[]): string {
  const tfModules = modules.filter((m) => m.usesTripleFloatOrigin);
  const dfModules = modules.filter((m) => !m.usesTripleFloatOrigin);

  const tfPreBlock = tfModules
    .map(
      (m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {
      data = ${m.df64DispatchCallWgsl};
      if (abs(slicerEnabled) <= 0.5) {
        return data;
      }
    }`,
    )
    .join(` `);

  const nonTfCond = tfModules.map((m) => `fractalType != ${m.id}`).join(` && `);
  const dfBranches = dfModules
    .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n        data = ${m.df64DispatchCallWgsl};\n      }`)
    .join(` `);

  return `
  // --- Regime 1: Pure df64 / 72-bit tf Fractal Dispatcher & CSG Slicer ---

  fn getFractalDataDf64(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let kConeDf = mix(4.5, 8.0, effectiveSettle);
    ${tfPreBlock}
    let ptDf = makePointDf(originHi, originLo, originSub, deltaFrac, zeroMask);
    if (${nonTfCond}) {
      let kConeSierpDf = mix(5.0, 24.0, effectiveSettle);
      let kConeMbox = mix(12.0, 48.0, effectiveSettle);
      let kEscapeDf = mix(24.0, 96.0, effectiveSettle);
      ${dfBranches}
    }

    ${WGSL_SLICER_CSG_DF64}

    return data;
  }
`;
}

/**
 * Master dual-regime WGSL dispatcher routing `precisionMode == 0` to `getFractalDataF32`
 * and `precisionMode == 1` to `getFractalDataDf64`.
 */
export const WGSL_GET_FRACTAL_DATA_DUAL = `
  // --- Master Dual-Regime Fractal Dispatcher & CSG Slicer ---

  fn getFractalData(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    if (precisionMode == 0) {
      return getFractalDataF32(${WGSL_FRACTAL_DATA_ARGS});
    }
    return getFractalDataDf64(${WGSL_FRACTAL_DATA_ARGS});
  }
`;
