/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { FractalShaderModule, ShaderRegime } from '../fractals/types.ts';
import {
  WGSL_SLICER_CSG_DF64,
  WGSL_SLICER_CSG_F32,
  WGSL_SLICER_CSG_TF_1AXIS,
} from './slicer.ts';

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
  if (modules.length === 1) {
    return `
  fn getItersPerOctave(fractalType: i32, param1: f32) -> f32 {
    ${modules[0].itersPerOctaveWgsl}
  }
`;
  }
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
 * (`1e-15`) from standard `df64` fractals (`6.0 * maxOriginAbsTop * 7.105427e-15`).
 */
export function buildDf64FloorExpr(modules: readonly FractalShaderModule[]): string {
  if (modules.length === 1) {
    return modules[0].usesTripleFloatOrigin
      ? `let df64FloorFrac = 1e-15;`
      : `let df64FloorFrac = 6.0 * maxOriginAbsTop * 7.105427e-15;`;
  }
  const tfIds = modules.filter((m) => m.usesTripleFloatOrigin).map((m) => `uniformType == ${m.id}`);
  const tfCond = tfIds.length > 0 ? tfIds.join(` || `) : `false`;
  return `let df64FloorFrac = select(6.0 * maxOriginAbsTop * 7.105427e-15, 1e-15, ${tfCond});`;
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
  if (modules.length === 1) {
    const cap = modules[0].def.marchPolicy.df64StepCap;
    return `var interactiveDfSteps = ${formatFloat(cap.interactive)};
    var settledDfSteps = ${formatFloat(cap.settled)};`;
  }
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
 * Generates `df64MinConeWorld` using `excludeFromDf64MinCone` from `FRACTAL_DEF_BY_ID[id].marchPolicy`,
 * reusing hoisted `maxOriginAbsTop`.
 */
export function buildDf64MinConeBlock(
  modules: readonly FractalShaderModule[],
  regime: ShaderRegime,
): string {
  if (regime === 'f32') {
    return `\n    let df64MinConeWorld = 0.0;`;
  }
  if (modules.length === 1) {
    if (modules[0].def.marchPolicy.excludeFromDf64MinCone) {
      return `\n    let df64MinConeWorld = 0.0;`;
    }
    if (regime === 'df64') {
      return `\n    let df64MinConeWorld = 12.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale;`;
    }
    return `\n    let df64MinConeWorld = select(0.0, 12.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale, uniformPrecisionMode == 1);`;
  }
  const excluded = modules
    .filter((m) => m.def.marchPolicy.excludeFromDf64MinCone)
    .map((m) => `uniformType != ${m.id}`);
  const condParts = regime === 'dual' ? [`uniformPrecisionMode == 1`, ...excluded] : excluded;
  const cond = condParts.length > 0 ? condParts.join(` && `) : `true`;
  return `\n    let df64MinConeWorld = select(0.0, 12.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale, ${cond});`;
}

/**
 * Generates per-fractal `df64` iteration cap logic.
 */
export function buildDf64IterCapLogic(modules: readonly FractalShaderModule[]): string {
  if (modules.length === 1) {
    return modules[0].df64IterCapWgsl;
  }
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
  const omegaExpr = (m: FractalShaderModule) =>
    m.baseOmegaWgsl ?? formatFloat(m.def.marchPolicy.stepper.baseOmega, 2);
  if (modules.length === 1) {
    const m = modules[0];
    const pre = m.preMinLipWgsl ? `${m.preMinLipWgsl}\n    ` : ``;
    const minLipExpr =
      m.def.marchPolicy.stepper.kind === 'conservative'
        ? (m.minLipWgsl ?? `0.45`)
        : `1.0`;
    return `${pre}let minLip = ${minLipExpr};
    let baseOmega = ${omegaExpr(m)};`;
  }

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

/**
 * Generates the finite-domain bounding-sphere early exit & `escapeDist` tightening block
 * for fractals `0..4`, omitting the check completely for infinite `Apollonian` (`5`).
 */
export function buildBoundingSphereBlock(modules: readonly FractalShaderModule[]): string {
  const finiteModules = modules.filter((m) => m.def.capabilities.finite && m.boundRadiusWgsl);
  if (finiteModules.length === 0) return ``;

  const sphereIntersectBody = (rExpr: string, indented: boolean) => {
    const pad = indented ? `      ` : `    `;
    return `${pad}let bsRPadded = ${rExpr} + 1e-5 * maxOriginAbsTop + 6.0 * effectiveEpsilon * escapeDist * uniformWorldScale;
${pad}let bsDot = dot(uniformOriginHi, rayDirection) + dot(uniformOriginLo, rayDirection);
${pad}let bsPerp = (uniformOriginHi - rayDirection * bsDot) + uniformOriginLo;
${pad}let bsDisc = bsRPadded * bsRPadded - dot(bsPerp, bsPerp);
${pad}if (bsDisc < 0.0) {
${pad}  return vec4<f32>(uniformSkyColor, 1.0);
${pad}}
${pad}let bsTExitWorld = (sqrt(bsDisc) - bsDot) * zoomScale;
${pad}if (bsTExitWorld < totalDist) {
${pad}  return vec4<f32>(uniformSkyColor, 1.0);
${pad}}
${pad}escapeDist = min(escapeDist, bsTExitWorld);`;
  };

  if (modules.length === 1) {
    return sphereIntersectBody(finiteModules[0].boundRadiusWgsl!, false);
  }

  let rBoundExpr = `0.0`;
  for (const m of finiteModules) {
    rBoundExpr = `select(${rBoundExpr}, ${m.boundRadiusWgsl!}, uniformType == ${m.id})`;
  }
  return `let bsRBound = ${rBoundExpr};
    if (bsRBound > 0.0) {
${sphereIntersectBody(`bsRBound`, true)}
    }`;
}

function rayKValExprForModule(id: number, isDf64: boolean): string {
  if (id === 0 || id === 2) {
    return isDf64
      ? `log2(max(1e-6, mix(24.0, 96.0, effectiveSettle)))`
      : `log2(max(1e-6, mix(64.0, 256.0, effectiveSettle)))`;
  }
  if (id === 1) {
    return isDf64 ? `mix(4.5, 8.0, effectiveSettle)` : `mix(4.0, 16.0, effectiveSettle)`;
  }
  if (id === 3) {
    return `mix(2.0, 4.0, effectiveSettle)`;
  }
  if (id === 4) {
    return isDf64 ? `mix(12.0, 48.0, effectiveSettle)` : `mix(16.0, 96.0, effectiveSettle)`;
  }
  return `0.0`;
}

/**
 * Generates per-ray uniform precomputations (`rayKVal`, `preA..preD`) hoisted before
 * the raymarching loop so per-step DE calls avoid repeating uniform trig/`dfDiv`/`log2`.
 */
export function buildRayPrecompBlock(
  modules: readonly FractalShaderModule[],
  regime: ShaderRegime,
): string {
  const buildRegimeBody = (isDf64: boolean): string => {
    if (modules.length === 1) {
      const m = modules[0];
      const kStmt = `rayKVal = ${rayKValExprForModule(m.id, isDf64)};`;
      const preStmt = isDf64 ? (m.df64RayPrecompWgsl ?? ``) : (m.f32RayPrecompWgsl ?? ``);
      return preStmt ? `${kStmt}\n      ${preStmt}` : kStmt;
    }
    return modules
      .map((m, idx) => {
        const kStmt = `rayKVal = ${rayKValExprForModule(m.id, isDf64)};`;
        const preStmt = isDf64 ? (m.df64RayPrecompWgsl ?? ``) : (m.f32RayPrecompWgsl ?? ``);
        const body = preStmt ? `${kStmt}\n        ${preStmt}` : kStmt;
        return `${branchKeyword(idx)} (uniformType == ${m.id}) {\n        ${body}\n      }`;
      })
      .join(` `);
  };

  let body = ``;
  if (regime === 'f32') {
    body = buildRegimeBody(false);
  } else if (regime === 'df64') {
    body = buildRegimeBody(true);
  } else {
    body = `if (uniformPrecisionMode == 0) {
      ${buildRegimeBody(false)}
    } else {
      ${buildRegimeBody(true)}
    }`;
  }

  return `var rayKVal: f32 = 0.0;
    var preA = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    var preB = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    var preC = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    var preD = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    ${body}`;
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

const WGSL_FRACTAL_DATA_RAY_PARAMS = `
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
    zeroMask: u32,
    precisionMode: i32,
    zoomScale: f32,
    rayKVal: f32,
    preA: vec4<f32>,
    preB: vec4<f32>,
    preC: vec4<f32>,
    preD: vec4<f32>
`;

const WGSL_FRACTAL_DATA_RAY_ARGS = `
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
      zeroMask,
      precisionMode,
      zoomScale,
      rayKVal,
      preA,
      preB,
      preC,
      preD
`;

/**
 * Generates `fn getFractalDataF32Ray(...)` (used by `renderFractal*` with precomputed
 * per-ray constants) and optionally 15-arg `fn getFractalDataF32(...)` for unit tests.
 */
export function buildGetFractalDataF32(
  modules: readonly FractalShaderModule[],
  includeTestHelpers = true,
): string {
  if (modules.length === 1) {
    const rayFn = `
  fn getFractalDataF32Ray(${WGSL_FRACTAL_DATA_RAY_PARAMS}) -> vec2<f32> {
    let pt = originHi + dfBarrier3(originLo + deltaFrac, zeroMask);
    var data: vec2<f32> = ${modules[0].f32RayDispatchCallWgsl};

    ${WGSL_SLICER_CSG_F32}
    return data;
  }
`;
    if (!includeTestHelpers) return rayFn;
    return `${rayFn}
  fn getFractalDataF32(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    let kCone = mix(4.0, 16.0, effectiveSettle);
    let kConeSierp = mix(2.0, 4.0, effectiveSettle);
    let kConeMbox = mix(16.0, 96.0, effectiveSettle);
    let kEscape = mix(64.0, 256.0, effectiveSettle);
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let zoomScale = exp2(log2Zoom);
    let pt = originHi + dfBarrier3(originLo + deltaFrac, zeroMask);
    var data: vec2<f32> = ${modules[0].f32DispatchCallWgsl};

    ${WGSL_SLICER_CSG_F32}
    return data;
  }
`;
  }

  const rayBranches = modules
    .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      data = ${m.f32RayDispatchCallWgsl};\n    }`)
    .join(` `);

  const rayFn = `
  fn getFractalDataF32Ray(${WGSL_FRACTAL_DATA_RAY_PARAMS}) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    let pt = originHi + dfBarrier3(originLo + deltaFrac, zeroMask);
    ${rayBranches}

    ${WGSL_SLICER_CSG_F32}
    return data;
  }
`;
  if (!includeTestHelpers) return rayFn;

  const dispatchBranches = modules
    .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      data = ${m.f32DispatchCallWgsl};\n    }`)
    .join(` `);

  return `${rayFn}
  fn getFractalDataF32(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    let kCone = mix(4.0, 16.0, effectiveSettle);
    let kConeSierp = mix(2.0, 4.0, effectiveSettle);
    let kConeMbox = mix(16.0, 96.0, effectiveSettle);
    let kEscape = mix(64.0, 256.0, effectiveSettle);
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let zoomScale = exp2(log2Zoom);
    let pt = originHi + dfBarrier3(originLo + deltaFrac, zeroMask);
    ${dispatchBranches}

    ${WGSL_SLICER_CSG_F32}
    return data;
  }
`;
}

/**
 * Generates `fn getFractalDataDf64Ray(...)` (with 1-axis Menger `TF72` slicer avoiding
 * 3-axis `makePointDf`) and optionally 15-arg `fn getFractalDataDf64(...)` for unit tests.
 */
export function buildGetFractalDataDf64(
  modules: readonly FractalShaderModule[],
  includeTestHelpers = true,
): string {
  const tfModules = modules.filter((m) => m.usesTripleFloatOrigin);
  const dfModules = modules.filter((m) => !m.usesTripleFloatOrigin);

  if (tfModules.length === 0) {
    const rayEvalBody =
      dfModules.length === 1
        ? `var data: vec2<f32> = ${dfModules[0].df64RayDispatchCallWgsl};`
        : `var data: vec2<f32> = vec2<f32>(10.0, 0.0);\n    ` +
          dfModules
            .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      data = ${m.df64RayDispatchCallWgsl};\n    }`)
            .join(` `);

    const rayFn = `
  // --- Regime 1: Pure df64 / 72-bit tf Fractal Dispatcher & CSG Slicer ---

  fn getFractalDataDf64Ray(${WGSL_FRACTAL_DATA_RAY_PARAMS}) -> vec2<f32> {
    let ptDf = makePointDf(originHi, originLo, originSub, deltaFrac, zeroMask);
    ${rayEvalBody}

    ${WGSL_SLICER_CSG_DF64}

    return data;
  }
`;
    if (!includeTestHelpers) return rayFn;

    const dfEvalBody =
      dfModules.length === 1
        ? `var data: vec2<f32> = ${dfModules[0].df64DispatchCallWgsl};`
        : `var data: vec2<f32> = vec2<f32>(10.0, 0.0);\n    ` +
          dfModules
            .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      data = ${m.df64DispatchCallWgsl};\n    }`)
            .join(` `);
    return `${rayFn}
  fn getFractalDataDf64(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let zoomScale = exp2(log2Zoom);
    let kConeDf = mix(4.5, 8.0, effectiveSettle);
    let ptDf = makePointDf(originHi, originLo, originSub, deltaFrac, zeroMask);
    let kConeSierpDf = mix(2.0, 4.0, effectiveSettle);
    let kConeMbox = mix(12.0, 48.0, effectiveSettle);
    let kEscapeDf = mix(24.0, 96.0, effectiveSettle);
    ${dfEvalBody}

    ${WGSL_SLICER_CSG_DF64}

    return data;
  }
`;
  }

  if (dfModules.length === 0) {
    const rayTfBody =
      tfModules.length === 1
        ? `var data: vec2<f32> = ${tfModules[0].df64RayDispatchCallWgsl};
    if (abs(slicerEnabled) <= 0.5) {
      return data;
    }`
        : `var data: vec2<f32> = vec2<f32>(10.0, 0.0);\n    ` +
          tfModules
            .map(
              (m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {
      data = ${m.df64RayDispatchCallWgsl};
      if (abs(slicerEnabled) <= 0.5) {
        return data;
      }
    }`,
            )
            .join(` `);

    const rayFn = `
  // --- Regime 1: Pure df64 / 72-bit tf Fractal Dispatcher & CSG Slicer ---

  fn getFractalDataDf64Ray(${WGSL_FRACTAL_DATA_RAY_PARAMS}) -> vec2<f32> {
    ${rayTfBody}
    ${WGSL_SLICER_CSG_TF_1AXIS}

    return data;
  }
`;
    if (!includeTestHelpers) return rayFn;

    const tfEvalBody =
      tfModules.length === 1
        ? `var data: vec2<f32> = ${tfModules[0].df64DispatchCallWgsl};
    if (abs(slicerEnabled) <= 0.5) {
      return data;
    }`
        : `var data: vec2<f32> = vec2<f32>(10.0, 0.0);\n    ` +
          tfModules
            .map(
              (m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {
      data = ${m.df64DispatchCallWgsl};
      if (abs(slicerEnabled) <= 0.5) {
        return data;
      }
    }`,
            )
            .join(` `);
    return `${rayFn}
  fn getFractalDataDf64(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let zoomScale = exp2(log2Zoom);
    let kConeDf = mix(4.5, 8.0, effectiveSettle);
    ${tfEvalBody}
    ${WGSL_SLICER_CSG_TF_1AXIS}

    return data;
  }
`;
  }

  const rayTfPreBlock = tfModules
    .map(
      (m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {
      data = ${m.df64RayDispatchCallWgsl};
      ${WGSL_SLICER_CSG_TF_1AXIS}
      return data;
    }`,
    )
    .join(` `);

  const rayDfBranches = dfModules
    .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      data = ${m.df64RayDispatchCallWgsl};\n    }`)
    .join(` `);

  const rayFn = `
  // --- Regime 1: Pure df64 / 72-bit tf Fractal Dispatcher & CSG Slicer ---

  fn getFractalDataDf64Ray(${WGSL_FRACTAL_DATA_RAY_PARAMS}) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    ${rayTfPreBlock}
    let ptDf = makePointDf(originHi, originLo, originSub, deltaFrac, zeroMask);
    ${rayDfBranches}

    ${WGSL_SLICER_CSG_DF64}

    return data;
  }
`;
  if (!includeTestHelpers) return rayFn;

  const tfPreBlock = tfModules
    .map(
      (m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {
      data = ${m.df64DispatchCallWgsl};
      ${WGSL_SLICER_CSG_TF_1AXIS}
      return data;
    }`,
    )
    .join(` `);

  const dfBranches = dfModules
    .map((m, idx) => `${branchKeyword(idx)} (fractalType == ${m.id}) {\n      data = ${m.df64DispatchCallWgsl};\n    }`)
    .join(` `);

  return `${rayFn}
  fn getFractalDataDf64(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let zoomScale = exp2(log2Zoom);
    let kConeDf = mix(4.5, 8.0, effectiveSettle);
    ${tfPreBlock}
    let ptDf = makePointDf(originHi, originLo, originSub, deltaFrac, zeroMask);
    let kConeSierpDf = mix(2.0, 4.0, effectiveSettle);
    let kConeMbox = mix(12.0, 48.0, effectiveSettle);
    let kEscapeDf = mix(24.0, 96.0, effectiveSettle);
    ${dfBranches}

    ${WGSL_SLICER_CSG_DF64}

    return data;
  }
`;
}

/**
 * Master dual-regime WGSL dispatcher routing `precisionMode == 0` to `getFractalDataF32*`
 * and `precisionMode == 1` to `getFractalDataDf64*`.
 */
export const WGSL_GET_FRACTAL_DATA_DUAL = `
  // --- Master Dual-Regime Fractal Dispatcher & CSG Slicer ---

  fn getFractalDataRay(${WGSL_FRACTAL_DATA_RAY_PARAMS}) -> vec2<f32> {
    if (precisionMode == 0) {
      return getFractalDataF32Ray(${WGSL_FRACTAL_DATA_RAY_ARGS});
    }
    return getFractalDataDf64Ray(${WGSL_FRACTAL_DATA_RAY_ARGS});
  }

  fn getFractalData(${WGSL_FRACTAL_DATA_PARAMS}) -> vec2<f32> {
    if (precisionMode == 0) {
      return getFractalDataF32(${WGSL_FRACTAL_DATA_ARGS});
    }
    return getFractalDataDf64(${WGSL_FRACTAL_DATA_ARGS});
  }
`;
