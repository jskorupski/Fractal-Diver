/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  type Vec3Tuple,
  applyCameraUpdate,
} from '../camera/state';
import {
  FRACTAL_DEF_BY_KEY,
  FRACTAL_DEF_BY_SLUG,
  type FractalSlug,
  getFractalDefinition,
  isValidFractalId,
} from '../fractals/catalog';
import {
  DEFAULT_RENDER_CONFIG,
  type RenderConfig,
  type RenderConfigDiff,
  clampRenderConfig,
  diffRenderConfig,
  renderConfigEquals,
} from '../renderConfig/types';

export const MAX_WAYPOINTS = 24;
export const MAX_VIEW_HASH_LENGTH = 2048;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SUPERSCRIPT_DIGITS = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'] as const;
const LOG10_015 = Math.log10(0.15);
const INV_SCALE_PROGRESS_SPAN = 1.0 / (13.0 - LOG10_015);

export interface ViewParameters {
  qualityOffset: number;
  param1: number;
  param2: number;
  param3: number;
  baseColor?: string;
  accentColor?: string;
}

export interface ViewSlicer {
  enabled: boolean;
  offset: number;
  axis: number;
}

export type ViewNavMode = 'inspect' | 'fly';

export interface ViewWaypoint {
  fractalType: number;
  position: Vec3Tuple;
  focusDist: number;
  rotation: [number, number, number, number];
  parameters: ViewParameters;
  slicer: ViewSlicer;
  renderConfig?: RenderConfig;
  navMode?: ViewNavMode;
}

export interface DecodedViewHash {
  fractalType: number;
  fractalSlug: FractalSlug;
  renderConfig?: RenderConfig;
  navMode?: ViewNavMode;
  view: {
    position: Vec3Tuple;
    focusDist: number;
    zoom: number;
    offset: THREE.Vector3;
    rotation: THREE.Quaternion;
    parameters: ViewParameters;
    slicer: ViewSlicer;
    renderConfig?: RenderConfig;
    navMode?: ViewNavMode;
  };
}

export interface ScaleReadoutData {
  zoom: number;
  log10Zoom: number;
  zoomLabel: string;
  mantissa?: string;
  exponent?: number;
  progress: number;
}

function toSuperscript(n: number): string {
  if (Number.isInteger(n) && n >= -9 && n <= 9) {
    return n < 0 ? `⁻${SUPERSCRIPT_DIGITS[-n]}` : SUPERSCRIPT_DIGITS[n];
  }
  const s = String(n);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      out += SUPERSCRIPT_DIGITS[code - 48];
    } else if (code === 45) {
      out += '⁻';
    } else {
      out += s[i];
    }
  }
  return out;
}

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const clamped = Math.max(min, Math.min(max, val));
  return clamped === 0 ? 0 : clamped;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return (
    val !== null &&
    typeof val === 'object' &&
    !Array.isArray(val) &&
    Object.getPrototypeOf(val) === Object.prototype
  );
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Formats camera focusDist into a Powers-of-Ten magnification label and normalized `[0, 1]`
 * log-scale ruler progress.
 */
export function formatScaleReadout(focusDist: number): ScaleReadoutData {
  const safeFocus =
    typeof focusDist === 'number' && Number.isFinite(focusDist) && focusDist > 0
      ? Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, focusDist))
      : 5.0;
  const zoom = 5.0 / safeFocus;
  const log10Zoom = Math.log10(zoom);

  let zoomLabel: string;
  let mantissaStr: string | undefined;
  let exponent: number | undefined;
  if (zoom >= 0.01 && zoom < 1000) {
    if (zoom < 1) {
      zoomLabel = `${zoom.toFixed(2)}×`;
    } else if (zoom < 10) {
      zoomLabel = `${zoom.toFixed(1)}×`;
    } else {
      zoomLabel = `${Math.round(zoom)}×`;
    }
  } else {
    let exp = Math.floor(log10Zoom);
    const mantissa = zoom / Math.pow(10, exp);
    mantissaStr = mantissa.toFixed(1);
    if (mantissaStr === '10.0') {
      exp += 1;
      mantissaStr = '1.0';
    }
    exponent = exp;
    zoomLabel = `${mantissaStr} × 10${toSuperscript(exp)}×`;
  }

  const progress = Math.max(0, Math.min(1, (log10Zoom - LOG10_015) * INV_SCALE_PROGRESS_SPAN));

  return {
    zoom,
    log10Zoom,
    zoomLabel,
    ...(exponent !== undefined ? { mantissa: mantissaStr, exponent } : {}),
    progress,
  };
}

export function normalizeRotationTuple(
  r: THREE.Quaternion | readonly [number, number, number, number],
): [number, number, number, number] {
  const qx = Array.isArray(r) ? r[0] : (r as THREE.Quaternion).x;
  const qy = Array.isArray(r) ? r[1] : (r as THREE.Quaternion).y;
  const qz = Array.isArray(r) ? r[2] : (r as THREE.Quaternion).z;
  const qw = Array.isArray(r) ? r[3] : (r as THREE.Quaternion).w;
  const len = Math.hypot(qx, qy, qz, qw);
  if (!Number.isFinite(len) || len === 0) {
    return [0, 0, 0, 1];
  }
  return [qx / len, qy / len, qz / len, qw / len];
}

export function createWaypoint(
  fractalType: number,
  view: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion | readonly [number, number, number, number];
    parameters: ViewParameters;
    slicer: ViewSlicer;
    renderConfig?: RenderConfig;
    navMode?: ViewNavMode;
  },
): ViewWaypoint {
  return {
    fractalType: fractalType === 0 ? 0 : fractalType,
    position: [view.position[0], view.position[1], view.position[2]],
    focusDist: clampFinite(view.focusDist, MIN_FOCUS_DIST, MAX_FOCUS_DIST, 5.0),
    rotation: normalizeRotationTuple(view.rotation),
    parameters: { ...view.parameters, qualityOffset: view.parameters.qualityOffset ?? 0 },
    slicer: { ...view.slicer },
    ...(view.renderConfig ? { renderConfig: clampRenderConfig(view.renderConfig) } : {}),
    ...(view.navMode === 'fly' ? { navMode: 'fly' as const } : {}),
  };
}

function areDynamicParamsEqual(a: ViewParameters, b: ViewParameters): boolean {
  const recA = a as unknown as Record<string, unknown>;
  const recB = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(recA), ...Object.keys(recB)]);
  for (const key of keys) {
    if (key === 'baseColor' || key === 'accentColor') continue;
    const va = recA[key];
    const vb = recB[key];
    if (typeof va === 'number' || typeof vb === 'number') {
      const na = typeof va === 'number' && Number.isFinite(va) ? va : 0;
      const nb = typeof vb === 'number' && Number.isFinite(vb) ? vb : 0;
      if (Math.abs(na - nb) > 1e-4) return false;
    } else if (va !== vb) {
      return false;
    }
  }
  return (
    (a.baseColor ?? '').toLowerCase() === (b.baseColor ?? '').toLowerCase() &&
    (a.accentColor ?? '').toLowerCase() === (b.accentColor ?? '').toLowerCase()
  );
}

export function isWaypointDistinct(a: ViewWaypoint, b: ViewWaypoint): boolean {
  if (a.fractalType !== b.fractalType) return true;
  if ((a.navMode === 'fly') !== (b.navMode === 'fly')) return true;
  if (
    a.slicer.enabled !== b.slicer.enabled ||
    a.slicer.axis !== b.slicer.axis ||
    Math.abs(a.slicer.offset - b.slicer.offset) > 1e-4
  ) {
    return true;
  }
  if (!areDynamicParamsEqual(a.parameters, b.parameters)) {
    return true;
  }

  const rcA = a.renderConfig ?? DEFAULT_RENDER_CONFIG;
  const rcB = b.renderConfig ?? DEFAULT_RENDER_CONFIG;
  if (!renderConfigEquals(rcA, rcB)) {
    return true;
  }

  const dA = Math.max(MIN_FOCUS_DIST, a.focusDist);
  const dB = Math.max(MIN_FOCUS_DIST, b.focusDist);
  if (Math.abs(Math.log(dA / dB)) > 0.08) return true;

  const posDist = Math.hypot(
    a.position[0] - b.position[0],
    a.position[1] - b.position[1],
    a.position[2] - b.position[2],
  );
  if (posDist / Math.min(dA, dB) > 0.08) return true;

  const dot = Math.min(
    1,
    Math.abs(
      a.rotation[0] * b.rotation[0] +
        a.rotation[1] * b.rotation[1] +
        a.rotation[2] * b.rotation[2] +
        a.rotation[3] * b.rotation[3],
    ),
  );
  return 2 * Math.acos(dot) > 0.08;
}

export function pushWaypoint(
  stack: readonly ViewWaypoint[],
  candidate: ViewWaypoint,
): ViewWaypoint[] {
  if (stack.length > 0 && !isWaypointDistinct(candidate, stack[stack.length - 1])) {
    return stack as ViewWaypoint[];
  }
  const next = [...stack, candidate];
  return next.length > MAX_WAYPOINTS ? next.slice(next.length - MAX_WAYPOINTS) : next;
}

/**
 * Checks whether transitioning between two camera states requires animated glide/DPR reallocation
 * vs keeping static/locked state or skipping a no-op swapchain resize.
 */
export function cameraNeedsGlide(
  curCam: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion | readonly [number, number, number, number];
  },
  nextCam: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion | readonly [number, number, number, number];
  },
): boolean {
  const rawCurD = curCam.focusDist;
  const rawNextD = nextCam.focusDist;
  if (!Number.isFinite(rawCurD) || !Number.isFinite(rawNextD)) return false;
  const curD = Math.max(MIN_FOCUS_DIST, rawCurD);
  const nextD = Math.max(MIN_FOCUS_DIST, rawNextD);
  const logDiff = Math.abs(Math.log(curD / nextD));
  if (!Number.isFinite(logDiff)) return false;
  if (logDiff > 1.5e-4) return true;

  const pAx = curCam.position[0];
  const pAy = curCam.position[1];
  const pAz = curCam.position[2];
  const pBx = nextCam.position[0];
  const pBy = nextCam.position[1];
  const pBz = nextCam.position[2];
  if (
    !Number.isFinite(pAx) ||
    !Number.isFinite(pAy) ||
    !Number.isFinite(pAz) ||
    !Number.isFinite(pBx) ||
    !Number.isFinite(pBy) ||
    !Number.isFinite(pBz)
  ) {
    return false;
  }
  const posDist = Math.hypot(pAx - pBx, pAy - pBy, pAz - pBz);
  const posUlpFloor =
    Math.max(
      1.0,
      Math.abs(pAx),
      Math.abs(pAy),
      Math.abs(pAz),
      Math.abs(pBx),
      Math.abs(pBy),
      Math.abs(pBz),
    ) * 1e-14;
  const refScale = Math.max(MIN_FOCUS_DIST, Math.min(curD, nextD));
  if (!Number.isFinite(posDist)) return false;
  if (posDist > Math.max(refScale * 1.5e-4, posUlpFloor)) return true;

  const rA = normalizeRotationTuple(curCam.rotation);
  const rB = normalizeRotationTuple(nextCam.rotation);
  const dot = Math.min(
    1,
    Math.abs(rA[0] * rB[0] + rA[1] * rB[1] + rA[2] * rB[2] + rA[3] * rB[3]),
  );
  const rotDiff = 2 * Math.acos(dot);
  return Number.isFinite(rotDiff) && rotDiff > 1.5e-4;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded =
    b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

interface V2RenderBlock extends RenderConfigDiff {
  qOff?: number;
  baseColor?: string;
  accentColor?: string;
}

interface V2HashPayload {
  v: 2;
  f: FractalSlug;
  p: Vec3Tuple;
  d: number;
  q?: [number, number, number, number];
  params?: Record<string, number>;
  s?: [0 | 1, 0 | 1 | 2 | 3, number];
  r?: V2RenderBlock;
  m?: 1;
}

/**
 * Serializes float64 fractal camera, parameters, slicer, and sparse `RenderConfig` overrides
 * into a versioned V2 `#v=<base64url>` share link, omitting default fields cleanly.
 */
export function encodeViewHash(
  fractalType: number,
  view: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion | readonly [number, number, number, number];
    parameters: ViewParameters;
    slicer: ViewSlicer;
    renderConfig?: RenderConfig;
    navMode?: ViewNavMode;
  },
): string {
  const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
  const focusDist = clampFinite(
    view.focusDist,
    MIN_FOCUS_DIST,
    MAX_FOCUS_DIST,
    5.0 / def.defaults.zoom,
  );
  const rot = normalizeRotationTuple(view.rotation);
  const pos: Vec3Tuple = [
    clampFinite(view.position[0], -1e5, 1e5, 0),
    clampFinite(view.position[1], -1e5, 1e5, 0),
    clampFinite(view.position[2], -1e5, 1e5, 0),
  ];

  const payload: V2HashPayload = {
    v: 2,
    f: def.slug,
    p: pos,
    d: focusDist,
  };

  const defRot = new THREE.Quaternion()
    .setFromEuler(
      new THREE.Euler(
        def.defaults.rotationTuple[0],
        def.defaults.rotationTuple[1],
        def.defaults.rotationTuple[2],
      ),
    )
    .normalize();
  const qDot = Math.abs(
    rot[0] * defRot.x + rot[1] * defRot.y + rot[2] * defRot.z + rot[3] * defRot.w,
  );
  if (qDot < 1 - 1e-7) {
    payload.q = rot;
  }

  const nonDefaultParams: Record<string, number> = {};
  for (const spec of def.paramSpecs) {
    const defVal = def.defaults.parameters[spec.key];
    const clamped = clampFinite(view.parameters?.[spec.key], spec.min, spec.max, defVal);
    if (clamped !== defVal) {
      nonDefaultParams[spec.key] = clamped;
    }
  }
  if (Object.keys(nonDefaultParams).length > 0) {
    payload.params = nonDefaultParams;
  }

  const rawAxis = view.slicer?.axis;
  const safeSlicerEnabled = Boolean(view.slicer?.enabled);
  const safeSlicerAxis =
    rawAxis === 0 || rawAxis === 1 || rawAxis === 2 || rawAxis === 3
      ? ((rawAxis === 0 ? 0 : rawAxis) as 0 | 1 | 2 | 3)
      : (def.defaults.slicer.axis as 0 | 1 | 2 | 3);
  const safeSlicerOffset = clampFinite(
    view.slicer?.offset,
    -2,
    2,
    def.defaults.slicer.offset,
  );
  if (
    safeSlicerEnabled !== def.defaults.slicer.enabled ||
    safeSlicerAxis !== def.defaults.slicer.axis ||
    safeSlicerOffset !== def.defaults.slicer.offset
  ) {
    payload.s = [safeSlicerEnabled ? 1 : 0, safeSlicerAxis, safeSlicerOffset];
  }

  const rBlock: V2RenderBlock = {};
  const qOff = clampFinite(view.parameters?.qualityOffset ?? 0, -8, 8, 0);
  if (qOff !== 0) {
    rBlock.qOff = qOff;
  }
  const baseColor = HEX_COLOR_RE.test(view.parameters?.baseColor ?? '')
    ? view.parameters!.baseColor!.toLowerCase()
    : def.defaults.parameters.baseColor.toLowerCase();
  if (baseColor !== def.defaults.parameters.baseColor.toLowerCase()) {
    rBlock.baseColor = baseColor;
  }
  const accentColor = HEX_COLOR_RE.test(view.parameters?.accentColor ?? '')
    ? view.parameters!.accentColor!.toLowerCase()
    : def.defaults.parameters.accentColor.toLowerCase();
  if (accentColor !== def.defaults.parameters.accentColor.toLowerCase()) {
    rBlock.accentColor = accentColor;
  }
  if (view.renderConfig) {
    const rcDiff = diffRenderConfig(view.renderConfig);
    if (rcDiff.lighting) rBlock.lighting = rcDiff.lighting;
    if (rcDiff.material) rBlock.material = rcDiff.material;
    if (rcDiff.atmosphere) rBlock.atmosphere = rcDiff.atmosphere;
    if (rcDiff.flags) rBlock.flags = rcDiff.flags;
  }
  if (Object.keys(rBlock).length > 0) {
    payload.r = rBlock;
  }

  if (view.navMode === 'fly') {
    payload.m = 1;
  }

  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return `#v=${bytesToBase64Url(bytes)}`;
}

/**
 * Strictly parses V2 (`v: 2`) `#v=...` view hashes against finite float64 bounds, normalized
 * quaternions, hex colors, `RenderConfig` bounds, and registered fractal slugs/keys.
 * Silently drops any unversioned/v1/legacy/malformed payloads (`null`).
 */
export function decodeViewHash(rawHash: string): DecodedViewHash | null {
  if (typeof rawHash !== 'string' || rawHash.length === 0 || rawHash.length > MAX_VIEW_HASH_LENGTH) {
    return null;
  }
  const stripped = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  if (!stripped.startsWith('v=')) return null;
  const token = stripped.slice(2);
  if (!token || !BASE64URL_RE.test(token)) return null;

  let parsed: unknown;
  try {
    const json = new TextDecoder().decode(base64UrlToBytes(token));
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) {
    return null;
  }

  if (!hasOwn(parsed, 'v') || parsed.v !== 2) {
    return null;
  }

  if (!hasOwn(parsed, 'f') || typeof parsed.f !== 'string') {
    return null;
  }
  const rawF = parsed.f;
  const def = hasOwn(FRACTAL_DEF_BY_SLUG, rawF)
    ? FRACTAL_DEF_BY_SLUG[rawF as FractalSlug]
    : hasOwn(FRACTAL_DEF_BY_KEY, rawF)
      ? FRACTAL_DEF_BY_KEY[rawF]
      : null;
  if (!def) {
    return null;
  }
  const fractalType = def.id;

  if (!hasOwn(parsed, 'p') || !Array.isArray(parsed.p) || parsed.p.length !== 3) return null;
  const position: Vec3Tuple = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v = parsed.p[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e5) {
      return null;
    }
    position[i] = v === 0 ? 0 : v;
  }

  if (!hasOwn(parsed, 'd') || typeof parsed.d !== 'number' || !Number.isFinite(parsed.d) || parsed.d <= 0) {
    return null;
  }
  const focusDist = Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, parsed.d));

  let rotQuat = new THREE.Quaternion()
    .setFromEuler(
      new THREE.Euler(
        def.defaults.rotationTuple[0],
        def.defaults.rotationTuple[1],
        def.defaults.rotationTuple[2],
      ),
    )
    .normalize();
  if (hasOwn(parsed, 'q') && Array.isArray(parsed.q) && parsed.q.length === 4) {
    const qArr = parsed.q;
    if (
      qArr.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6)
    ) {
      const len = Math.hypot(qArr[0], qArr[1], qArr[2], qArr[3]);
      if (len > 1e-9) {
        rotQuat = new THREE.Quaternion(
          qArr[0] / len,
          qArr[1] / len,
          qArr[2] / len,
          qArr[3] / len,
        );
      }
    }
  }

  const rawParams = hasOwn(parsed, 'params') && isPlainObject(parsed.params) ? parsed.params : {};
  const resolvedParams = {
    param1: def.defaults.parameters.param1,
    param2: def.defaults.parameters.param2,
    param3: def.defaults.parameters.param3,
  };
  for (const spec of def.paramSpecs) {
    const rawVal = hasOwn(rawParams, spec.key) ? rawParams[spec.key] : undefined;
    resolvedParams[spec.key] = clampFinite(
      rawVal,
      spec.min,
      spec.max,
      def.defaults.parameters[spec.key],
    );
  }

  const rawR = hasOwn(parsed, 'r') && isPlainObject(parsed.r) ? parsed.r : null;
  const qualityOffset = rawR && hasOwn(rawR, 'qOff') ? clampFinite(rawR.qOff, -8, 8, 0) : 0;
  let baseColor = def.defaults.parameters.baseColor;
  let accentColor = def.defaults.parameters.accentColor;
  if (rawR) {
    if (hasOwn(rawR, 'baseColor') && typeof rawR.baseColor === 'string' && HEX_COLOR_RE.test(rawR.baseColor)) {
      baseColor = rawR.baseColor.toLowerCase();
    }
    if (hasOwn(rawR, 'accentColor') && typeof rawR.accentColor === 'string' && HEX_COLOR_RE.test(rawR.accentColor)) {
      accentColor = rawR.accentColor.toLowerCase();
    }
  }

  const parameters: ViewParameters = {
    qualityOffset,
    param1: resolvedParams.param1,
    param2: resolvedParams.param2,
    param3: resolvedParams.param3,
    baseColor,
    accentColor,
  };

  let renderConfig: RenderConfig | undefined;
  if (
    rawR &&
    (hasOwn(rawR, 'lighting') ||
      hasOwn(rawR, 'material') ||
      hasOwn(rawR, 'atmosphere') ||
      hasOwn(rawR, 'flags'))
  ) {
    renderConfig = clampRenderConfig({
      lighting: hasOwn(rawR, 'lighting') && isPlainObject(rawR.lighting) ? rawR.lighting : undefined,
      material: hasOwn(rawR, 'material') && isPlainObject(rawR.material) ? rawR.material : undefined,
      atmosphere:
        hasOwn(rawR, 'atmosphere') && isPlainObject(rawR.atmosphere) ? rawR.atmosphere : undefined,
      flags: hasOwn(rawR, 'flags') && isPlainObject(rawR.flags) ? rawR.flags : undefined,
    });
  }

  const sArr = hasOwn(parsed, 's') && Array.isArray(parsed.s) ? parsed.s : [];
  const rawAxis = sArr[1];
  const slicer: ViewSlicer = {
    enabled:
      sArr[0] === 1 || sArr[0] === true
        ? true
        : sArr[0] === 0 || sArr[0] === false
          ? false
          : def.defaults.slicer.enabled,
    axis:
      rawAxis === 0 || rawAxis === 1 || rawAxis === 2 || rawAxis === 3
        ? (rawAxis === 0 ? 0 : rawAxis)
        : def.defaults.slicer.axis,
    offset: clampFinite(sArr[2], -2, 2, def.defaults.slicer.offset),
  };

  const baseCam = { position, focusDist, rotation: rotQuat };
  const synced = applyCameraUpdate(baseCam, {
    position,
    focusDist,
    rotation: rotQuat,
  });

  const navMode: ViewNavMode | undefined = hasOwn(parsed, 'm') && parsed.m === 1 ? 'fly' : undefined;

  return {
    fractalType,
    fractalSlug: def.slug,
    ...(renderConfig ? { renderConfig } : {}),
    ...(navMode ? { navMode } : {}),
    view: {
      position: synced.position,
      focusDist: synced.focusDist,
      zoom: synced.zoom,
      offset: synced.offset,
      rotation: synced.rotation,
      parameters,
      slicer,
      ...(renderConfig ? { renderConfig } : {}),
      ...(navMode ? { navMode } : {}),
    },
  };
}
