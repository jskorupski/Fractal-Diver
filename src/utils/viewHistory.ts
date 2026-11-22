/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { FRACTAL_CONFIGS, clampFractalParams } from '../constants/fractals';
import {
  type Vec3Tuple,
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  applyCameraUpdate,
  cameraToLegacy,
} from './cpuFractalDE';

export const MAX_WAYPOINTS = 24;
export const MAX_VIEW_HASH_LENGTH = 2048;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SUPERSCRIPTS: Record<string, string> = {
  '-': '⁻',
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
};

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

export interface ViewWaypoint {
  fractalType: number;
  position: Vec3Tuple;
  focusDist: number;
  rotation: [number, number, number, number];
  parameters: ViewParameters;
  slicer: ViewSlicer;
}

export interface DecodedViewHash {
  fractalType: number;
  view: {
    position: Vec3Tuple;
    focusDist: number;
    zoom: number;
    offset: THREE.Vector3;
    rotation: THREE.Quaternion;
    parameters: ViewParameters;
    slicer: ViewSlicer;
  };
}

export interface ScaleReadoutData {
  zoom: number;
  log10Zoom: number;
  zoomLabel: string;
  scaleLabel: string;
  progress: number;
}

function toSuperscript(n: number): string {
  return String(n)
    .split('')
    .map((ch) => SUPERSCRIPTS[ch] ?? ch)
    .join('');
}

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

/**
 * Formats camera focusDist into a human-friendly Powers-of-Ten magnification label,
 * cosmic scale analogy, and normalized [0, 1] log-scale ruler progress.
 */
export function formatScaleReadout(focusDist: number): ScaleReadoutData {
  const safeFocus =
    typeof focusDist === 'number' && Number.isFinite(focusDist) && focusDist > 0
      ? Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, focusDist))
      : 5.0;
  const zoom = 5.0 / safeFocus;
  const log10Zoom = Math.log10(zoom);

  let zoomLabel: string;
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
    let mantissa = zoom / Math.pow(10, exp);
    if (Number(mantissa.toFixed(1)) >= 10) {
      exp += 1;
      mantissa = 1.0;
    }
    zoomLabel = `${mantissa.toFixed(1)} × 10${toSuperscript(exp)}×`;
  }

  let scaleLabel: string;
  if (log10Zoom < -0.4) scaleLabel = 'Grand Hall';
  else if (log10Zoom < 0.6) scaleLabel = 'Sculpture';
  else if (log10Zoom < 1.6) scaleLabel = 'Pebble';
  else if (log10Zoom < 2.6) scaleLabel = 'Sand Grain';
  else if (log10Zoom < 3.6) scaleLabel = 'Human Hair';
  else if (log10Zoom < 4.6) scaleLabel = 'Living Cell';
  else if (log10Zoom < 5.6) scaleLabel = 'Bacterium';
  else if (log10Zoom < 6.6) scaleLabel = 'Virus';
  else if (log10Zoom < 8.6) scaleLabel = 'DNA Helix';
  else if (log10Zoom < 10.6) scaleLabel = 'Atom';
  else if (log10Zoom < 12.5) scaleLabel = 'Atomic Orbitals';
  else scaleLabel = 'Atomic Nucleus';

  const minLog = Math.log10(0.15);
  const progress = Math.max(0, Math.min(1, (log10Zoom - minLog) / (13.0 - minLog)));

  return { zoom, log10Zoom, zoomLabel, scaleLabel, progress };
}

export function normalizeRotationTuple(
  r: THREE.Quaternion | readonly [number, number, number, number]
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
  }
): ViewWaypoint {
  return {
    fractalType: fractalType === 0 ? 0 : fractalType,
    position: [view.position[0], view.position[1], view.position[2]],
    focusDist: clampFinite(view.focusDist, MIN_FOCUS_DIST, MAX_FOCUS_DIST, 5.0),
    rotation: normalizeRotationTuple(view.rotation),
    parameters: { ...view.parameters, qualityOffset: view.parameters.qualityOffset ?? 0 },
    slicer: { ...view.slicer },
  };
}

export function isWaypointDistinct(a: ViewWaypoint, b: ViewWaypoint): boolean {
  if (a.fractalType !== b.fractalType) return true;
  if (
    a.slicer.enabled !== b.slicer.enabled ||
    a.slicer.axis !== b.slicer.axis ||
    Math.abs(a.slicer.offset - b.slicer.offset) > 1e-4
  ) {
    return true;
  }
  if (
    Math.abs(a.parameters.param1 - b.parameters.param1) > 1e-4 ||
    Math.abs(a.parameters.param2 - b.parameters.param2) > 1e-4 ||
    Math.abs(a.parameters.param3 - b.parameters.param3) > 1e-4 ||
    Math.abs(a.parameters.qualityOffset - b.parameters.qualityOffset) > 1e-4 ||
    a.parameters.baseColor !== b.parameters.baseColor ||
    a.parameters.accentColor !== b.parameters.accentColor
  ) {
    return true;
  }

  const dA = Math.max(MIN_FOCUS_DIST, a.focusDist);
  const dB = Math.max(MIN_FOCUS_DIST, b.focusDist);
  if (Math.abs(Math.log(dA / dB)) > 0.08) return true;

  const posDist = Math.hypot(
    a.position[0] - b.position[0],
    a.position[1] - b.position[1],
    a.position[2] - b.position[2]
  );
  if (posDist / Math.min(dA, dB) > 0.08) return true;

  const dot = Math.min(
    1,
    Math.abs(
      a.rotation[0] * b.rotation[0] +
        a.rotation[1] * b.rotation[1] +
        a.rotation[2] * b.rotation[2] +
        a.rotation[3] * b.rotation[3]
    )
  );
  return 2 * Math.acos(dot) > 0.08;
}

export function pushWaypoint(
  stack: readonly ViewWaypoint[],
  candidate: ViewWaypoint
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
  }
): boolean {
  const curD = Math.max(MIN_FOCUS_DIST, curCam.focusDist);
  const nextD = Math.max(MIN_FOCUS_DIST, nextCam.focusDist);
  if (Math.abs(Math.log(curD / nextD)) > 1.5e-4) return true;

  const posDist = Math.hypot(
    curCam.position[0] - nextCam.position[0],
    curCam.position[1] - nextCam.position[1],
    curCam.position[2] - nextCam.position[2]
  );
  if (posDist / Math.max(MIN_FOCUS_DIST, Math.min(curD, nextD)) > 1.5e-4) return true;

  const rA = normalizeRotationTuple(curCam.rotation);
  const rB = normalizeRotationTuple(nextCam.rotation);
  const dot = Math.min(
    1,
    Math.abs(rA[0] * rB[0] + rA[1] * rB[1] + rA[2] * rB[2] + rA[3] * rB[3])
  );
  return 2 * Math.acos(dot) > 1.5e-4;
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

/**
 * Serializes full float64 fractal camera, parameters, and slicer state into `#v=<base64url>`.
 */
export function encodeViewHash(
  fractalType: number,
  view: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion | readonly [number, number, number, number];
    parameters: ViewParameters;
    slicer: ViewSlicer;
  }
): string {
  const key = String(fractalType);
  const safeType =
    Number.isInteger(fractalType) && Object.prototype.hasOwnProperty.call(FRACTAL_CONFIGS, key)
      ? fractalType
      : 0;
  const cfg = FRACTAL_CONFIGS[String(safeType)];
  const focusDist = clampFinite(view.focusDist, MIN_FOCUS_DIST, MAX_FOCUS_DIST, 5.0 / cfg.zoom);
  const rot = normalizeRotationTuple(view.rotation);
  const pos: Vec3Tuple = [
    clampFinite(view.position[0], -1e5, 1e5, 0),
    clampFinite(view.position[1], -1e5, 1e5, 0),
    clampFinite(view.position[2], -1e5, 1e5, 0),
  ];

  const safeParams = clampFractalParams(safeType, view.parameters);
  const payload = {
    f: safeType,
    p: pos,
    d: focusDist,
    q: rot,
    m: [
      safeParams.param1,
      safeParams.param2,
      safeParams.param3,
      clampFinite(view.parameters.qualityOffset ?? 0, -8, 8, 0),
    ],
    c: [
      HEX_COLOR_RE.test(view.parameters.baseColor ?? '')
        ? view.parameters.baseColor
        : cfg.parameters.baseColor,
      HEX_COLOR_RE.test(view.parameters.accentColor ?? '')
        ? view.parameters.accentColor
        : cfg.parameters.accentColor,
    ],
    s: [view.slicer.enabled ? 1 : 0, view.slicer.axis, view.slicer.offset],
  };

  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return `#v=${bytesToBase64Url(bytes)}`;
}

/**
 * Parses and strictly validates `#v=...` view hashes against finite float64 bounds,
 * normalized quaternions, hex colors, and own fractal config keys (immune to NaN/prototype attacks).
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

  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    Object.getPrototypeOf(parsed) !== Object.prototype
  ) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  const hasOwn = (k: string) => Object.prototype.hasOwnProperty.call(obj, k);

  if (!hasOwn('f') || typeof obj.f !== 'number' || !Number.isInteger(obj.f)) return null;
  const normalizedF = obj.f === 0 ? 0 : obj.f;
  const fKey = String(normalizedF);
  if (!Object.prototype.hasOwnProperty.call(FRACTAL_CONFIGS, fKey)) return null;
  const fractalType = normalizedF;
  const cfg = FRACTAL_CONFIGS[fKey];

  if (!hasOwn('p') || !Array.isArray(obj.p) || obj.p.length !== 3) return null;
  const position: Vec3Tuple = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v = obj.p[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e5) {
      return null;
    }
    position[i] = v === 0 ? 0 : v;
  }

  if (!hasOwn('d') || typeof obj.d !== 'number' || !Number.isFinite(obj.d) || obj.d <= 0) {
    return null;
  }
  const focusDist = Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, obj.d));

  let rotQuat = new THREE.Quaternion().setFromEuler(cfg.rotation).normalize();
  if (hasOwn('q') && Array.isArray(obj.q) && obj.q.length === 4) {
    const qArr = obj.q;
    if (
      qArr.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6)
    ) {
      const len = Math.hypot(qArr[0], qArr[1], qArr[2], qArr[3]);
      if (len > 1e-9) {
        rotQuat = new THREE.Quaternion(
          qArr[0] / len,
          qArr[1] / len,
          qArr[2] / len,
          qArr[3] / len
        );
      }
    }
  }

  const mArr = hasOwn('m') && Array.isArray(obj.m) ? obj.m : [];
  const clampedParams = clampFractalParams(fractalType, {
    param1: mArr[0],
    param2: mArr[1],
    param3: mArr[2],
  });
  const parameters: ViewParameters = {
    qualityOffset: clampFinite(mArr[3], -8, 8, 0),
    param1: clampedParams.param1,
    param2: clampedParams.param2,
    param3: clampedParams.param3,
    baseColor: cfg.parameters.baseColor,
    accentColor: cfg.parameters.accentColor,
  };

  if (hasOwn('c') && Array.isArray(obj.c)) {
    if (typeof obj.c[0] === 'string' && HEX_COLOR_RE.test(obj.c[0])) {
      parameters.baseColor = obj.c[0];
    }
    if (typeof obj.c[1] === 'string' && HEX_COLOR_RE.test(obj.c[1])) {
      parameters.accentColor = obj.c[1];
    }
  }

  const sArr = hasOwn('s') && Array.isArray(obj.s) ? obj.s : [];
  const rawAxis = sArr[1];
  const slicer: ViewSlicer = {
    enabled:
      sArr[0] === 1 || sArr[0] === true
        ? true
        : sArr[0] === 0 || sArr[0] === false
          ? false
          : cfg.slicer.enabled,
    axis: rawAxis === 0 || rawAxis === 1 || rawAxis === 2 ? (rawAxis === 0 ? 0 : rawAxis) : cfg.slicer.axis,
    offset: clampFinite(sArr[2], -2, 2, cfg.slicer.offset),
  };

  const baseCam = { position, focusDist, rotation: rotQuat };
  const synced = applyCameraUpdate(baseCam, {
    position,
    focusDist,
    rotation: rotQuat,
  });
  const legacy = cameraToLegacy(synced);

  return {
    fractalType,
    view: {
      position: synced.position,
      focusDist: synced.focusDist,
      zoom: legacy.zoom,
      offset: legacy.offset,
      rotation: legacy.rotation,
      parameters,
      slicer,
    },
  };
}
