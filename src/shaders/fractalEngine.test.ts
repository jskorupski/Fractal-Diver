/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, it, expect, beforeAll } from 'vitest';
import { wgslCompactPlugin } from '../../vite.config';
import {
  assembleDf64Shader,
  assembleDualShader,
  assembleF32Shader,
  assembleFractalShader,
  resolveShaderModules,
} from './assemble';
import {
  getRenderFractalDf64,
  getRenderFractalDf64ForType,
  getRenderFractalF32ForType,
  renderFractal,
  renderFractalDf64,
  renderFractalF32,
} from './fractalEngine';
import { WGSL_SHARED_CONSTANTS } from './math/shared';
import { buildDf64Helpers } from './math/df64';
import { WGSL_TF72_HELPERS } from './math/tf72';
import { evalFractalDE64 } from '../utils/cpuFractalDE';
import { FRACTAL_CONFIGS } from '../constants/fractals';

/**
 * Lightweight WGSL-to-JS CPU transpiler and vector/matrix math runtime for unit-testing
 * pure mathematical WGSL shader functions directly from Three.js TSL `wgslFn` nodes.
 * Supports `struct`, `bitcast<T>`, `fma`, `trunc`, `floor`, `exp2`, multi-char `.xy/.xyz`
 * swizzles, and optional IEEE-754 `f32Mode` (`Math.fround`) simulation.
 */
class Vec extends Array<number> {
  get x() { return this[0]; } set x(v: number) { this[0] = v; }
  get y() { return this[1]; } set y(v: number) { this[1] = v; }
  get z() { return this[2]; } set z(v: number) { this[2] = v; }
  get w() { return this[3]; } set w(v: number) { this[3] = v; }
}

const SWIZZLE_MAP: Record<string, number> = {
  x: 0, y: 1, z: 2, w: 3,
  r: 0, g: 1, b: 2, a: 3,
};

function isSwizzleProp(prop: string | symbol): prop is string {
  if (typeof prop !== 'string' || prop.length < 2 || prop.length > 4) return false;
  for (let i = 0; i < prop.length; i++) {
    if (SWIZZLE_MAP[prop[i]] === undefined) return false;
  }
  return true;
}

function wrapVec(v: Vec): Vec {
  return new Proxy(v, {
    get(target, prop, receiver) {
      if (isSwizzleProp(prop)) {
        const out = new Vec(prop.length);
        for (let i = 0; i < prop.length; i++) {
          out[i] = target[SWIZZLE_MAP[prop[i]]];
        }
        return wrapVec(out);
      }
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value, receiver) {
      if (isSwizzleProp(prop)) {
        for (let i = 0; i < prop.length; i++) {
          target[SWIZZLE_MAP[prop[i]]] = Array.isArray(value) ? value[i] : value;
        }
        return true;
      }
      return Reflect.set(target, prop, value, receiver);
    },
  });
}

function compileWGSLModule(wgslSource: string, options: { f32Mode?: boolean } = {}) {
  const f32Mode = Boolean(options.f32Mode);
  const _f = f32Mode ? Math.fround : (v: number) => v;
  const _lit = (v: number) => _f(v);

  const _clone = (v: any): any => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      const copy = Vec.from(v) as Vec;
      if ((v as any).isMat3) (copy as any).isMat3 = true;
      return (v as any).isMat3 ? copy : wrapVec(copy);
    }
    const obj: Record<string, any> = {};
    for (const k of Object.keys(v)) {
      obj[k] = _clone(v[k]);
    }
    return obj;
  };

  const makeVec = (n: number, args: any[]): Vec => {
    const flat: number[] = [];
    for (const a of args) {
      if (Array.isArray(a)) flat.push(...a);
      else flat.push(_f(Number(a)));
    }
    if (flat.length === 1) return wrapVec(Vec.from({ length: n }, () => flat[0]) as Vec);
    return wrapVec(Vec.from(flat.slice(0, n)) as Vec);
  };
  const vec2 = (...a: any[]) => makeVec(2, a);
  const vec3 = (...a: any[]) => makeVec(3, a);
  const vec4 = (...a: any[]) => makeVec(4, a);
  const mat3x3 = (...a: any[]) => {
    const m: any = a.length === 1 && Array.isArray(a[0]) ? [...a[0]] : [...a];
    m.isMat3 = true;
    return m;
  };

  const mapOp = (a: any, b: any, fn: (x: number, y: number) => number): any => {
    if (typeof a === 'number' && typeof b === 'number') return fn(a, b);
    if (Array.isArray(a) && Array.isArray(b)) return wrapVec(Vec.from(a.map((v, i) => fn(v, b[i]))) as Vec);
    if (Array.isArray(a)) return wrapVec(Vec.from(a.map((v) => fn(v, b))) as Vec);
    return wrapVec(Vec.from(b.map((v: number) => fn(a, v))) as Vec);
  };
  const mapOp3 = (a: any, b: any, c: any, fn: (x: number, y: number, z: number) => number): any => {
    if (typeof a === 'number' && typeof b === 'number' && typeof c === 'number') return fn(a, b, c);
    const len = Array.isArray(a) ? a.length : (Array.isArray(b) ? b.length : c.length);
    const out = new Vec(len);
    for (let i = 0; i < len; i++) {
      out[i] = fn(Array.isArray(a) ? a[i] : a, Array.isArray(b) ? b[i] : b, Array.isArray(c) ? c[i] : c);
    }
    return wrapVec(out);
  };

  const _add = (a: any, b: any) => mapOp(a, b, (x, y) => _f(x + y));
  const _sub = (a: any, b: any) => mapOp(a, b, (x, y) => _f(x - y));
  const _div = (a: any, b: any) => mapOp(a, b, (x, y) => _f(x / y));
  const _mul = (a: any, b: any) => {
    if (a && a.isMat3 && Array.isArray(b)) {
      return vec3(
        _f(_f(_f(a[0] * b[0]) + _f(a[3] * b[1])) + _f(a[6] * b[2])),
        _f(_f(_f(a[1] * b[0]) + _f(a[4] * b[1])) + _f(a[7] * b[2])),
        _f(_f(_f(a[2] * b[0]) + _f(a[5] * b[1])) + _f(a[8] * b[2]))
      );
    }
    return mapOp(a, b, (x, y) => _f(x * y));
  };
  const _neg = (a: any) => (Array.isArray(a) ? wrapVec(Vec.from(a.map((v) => _f(-v))) as Vec) : _f(-a));
  const map1 = (a: any, fn: (x: number) => number) =>
    Array.isArray(a) ? wrapVec(Vec.from(a.map(fn)) as Vec) : fn(a);

  const _bcBuf = new ArrayBuffer(4);
  const _bcView = new DataView(_bcBuf);
  const _bitcast_u32 = (x: number) => {
    _bcView.setFloat32(0, Number(x), true);
    return _bcView.getUint32(0, true);
  };
  const _bitcast_i32 = (x: number) => {
    _bcView.setFloat32(0, Number(x), true);
    return _bcView.getInt32(0, true);
  };
  const _bitcast_f32 = (x: number) => {
    _bcView.setUint32(0, Number(x) >>> 0, true);
    return _f(_bcView.getFloat32(0, true));
  };

  const f32 = (x: any) => map1(x, (v) => _f(Number(v)));
  const i32 = (x: any) => map1(x, (v) => Math.trunc(Number(v)));
  const u32 = (x: any) => map1(x, (v) => Number(v) >>> 0);
  const sin = (x: any) => map1(x, (v) => _f(Math.sin(v)));
  const cos = (x: any) => map1(x, (v) => _f(Math.cos(v)));
  const acos = (x: any) => map1(x, (v) => _f(Math.acos(v)));
  const atan2 = (y: any, x: any) => mapOp(y, x, (vy, vx) => _f(Math.atan2(vy, vx)));
  const pow = (x: any, y: any) => mapOp(x, y, (vx, vy) => _f(Math.pow(vx, vy)));
  const log = (x: any) => map1(x, (v) => _f(Math.log(v)));
  const log2 = (x: any) => map1(x, (v) => _f(Math.log2(v)));
  const exp = (x: any) => map1(x, (v) => _f(Math.exp(v)));
  const exp2 = (x: any) => map1(x, (v) => _f(Math.pow(2, v)));
  const sqrt = (x: any) => map1(x, (v) => _f(Math.sqrt(v)));
  const inverseSqrt = (x: any) => map1(x, (v) => _f(1 / Math.sqrt(v)));
  const abs = (x: any) => map1(x, (v) => _f(Math.abs(v)));
  const round = (x: any) => map1(x, (v) => _f(Math.round(v)));
  const floor = (x: any) => map1(x, (v) => _f(Math.floor(v)));
  const trunc = (x: any) => map1(x, (v) => _f(Math.trunc(v)));
  const fract = (x: any) => map1(x, (v) => _f(v - Math.floor(v)));
  const fma = (a: any, b: any, c: any) => mapOp3(a, b, c, (x, y, z) => _f(x * y + z));
  const min = (a: any, b: any) => mapOp(a, b, Math.min);
  const max = (a: any, b: any) => mapOp(a, b, Math.max);
  const clamp = (x: any, lo: any, hi: any) => min(max(x, lo), hi);
  const mix = (a: any, b: any, t: any) => _add(a, _mul(_sub(b, a), t));
  const smoothstep = (e0: any, e1: any, x: any) => {
    const t = clamp(_div(_sub(x, e0), _sub(e1, e0)), _f(0.0), _f(1.0));
    return _mul(t, _mul(t, _sub(_f(3.0), _mul(_f(2.0), t))));
  };
  const dot = (a: number[], b: number[]) => {
    let s = _f(0);
    for (let i = 0; i < a.length; i++) s = _f(s + _f(a[i] * b[i]));
    return s;
  };
  const cross = (a: number[], b: number[]) =>
    vec3(
      _f(_f(a[1] * b[2]) - _f(a[2] * b[1])),
      _f(_f(a[2] * b[0]) - _f(a[0] * b[2])),
      _f(_f(a[0] * b[1]) - _f(a[1] * b[0]))
    );
  const length = (a: number[]) => _f(Math.sqrt(dot(a, a)));
  const normalize = (a: number[]) => {
    const l = length(a);
    return wrapVec(Vec.from(a.map((v) => _f(v / l))) as Vec);
  };
  const select = (fVal: any, tVal: any, cond: boolean) => (cond ? tVal : fVal);

  // Pratt parser for WGSL expressions -> JS helper calls
  const transpileExpr = (exprStr: string): string => {
    const tokens: { type: string; val: string }[] = [];
    let i = 0;
    while (i < exprStr.length) {
      const s = exprStr.slice(i);
      let m: RegExpMatchArray | null;
      if ((m = s.match(/^\s+/))) { i += m[0].length; continue; }
      if ((m = s.match(/^bitcast\s*<\s*(f32|i32|u32)\s*>/))) {
        tokens.push({ type: 'ident', val: `_bitcast_${m[1]}` });
        i += m[0].length;
        continue;
      }
      if ((m = s.match(/^(?:vec[234]|mat3x3)\s*<\s*(?:f32|i32|u32)\s*>/))) {
        tokens.push({ type: 'ident', val: m[0].replace(/\s*<\s*(?:f32|i32|u32)\s*>/, '') });
        i += m[0].length;
        continue;
      }
      if ((m = s.match(/^(vec[234]|mat3x3)f\b/))) {
        tokens.push({ type: 'ident', val: m[1] });
        i += m[0].length;
        continue;
      }
      if ((m = s.match(/^(0x[0-9a-fA-F]+)([ui])?/))) {
        tokens.push({ type: 'num', val: m[2] === 'u' ? `(${m[1]} >>> 0)` : m[1] });
        i += m[0].length;
        continue;
      }
      if ((m = s.match(/^((?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?)([fiu])?/i))) {
        const raw = m[1];
        const suf = (m[2] || '').toLowerCase();
        const isFloat = suf === 'f' || raw.includes('.') || /e/i.test(raw);
        const val = suf === 'u' ? `(${raw} >>> 0)` : (isFloat ? `_lit(${raw})` : raw);
        tokens.push({ type: 'num', val });
        i += m[0].length;
        continue;
      }
      if ((m = s.match(/^[a-zA-Z_][a-zA-Z0-9_]*/))) {
        tokens.push({ type: 'ident', val: m[0] });
        i += m[0].length;
        continue;
      }
      if ((m = s.match(/^(?:==|!=|<=|>=|&&|\|\||<<|>>)/))) {
        tokens.push({ type: 'op', val: m[0] });
        i += m[0].length;
        continue;
      }
      if ((m = s.match(/^[+\-*/%^|&<>(),.!]/))) {
        tokens.push({ type: m[0], val: m[0] });
        i += 1;
        continue;
      }
      throw new Error(`Unexpected token in WGSL expression: ${s.slice(0, 20)}`);
    }

    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const prec: Record<string, number> = {
      '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
      '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7,
      '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
    };

    const parsePrimary = (): string => {
      const t = next();
      let node: string;
      if (t.type === '-') node = `_neg(${parseBP(11)})`;
      else if (t.type === '!') node = `(!${parseBP(11)})`;
      else if (t.type === '+') node = parseBP(11);
      else if (t.type === '(') { node = `(${parseBP(0)})`; next(); }
      else node = t.val;

      while (peek() && (peek().type === '(' || peek().type === '.')) {
        const p = next();
        if (p.type === '(') {
          const args: string[] = [];
          if (peek() && peek().type !== ')') {
            while (true) {
              args.push(parseBP(0));
              if (peek() && peek().type === ',') next();
              else break;
            }
          }
          next();
          node = `${node}(${args.join(', ')})`;
        } else if (p.type === '.') {
          node = `${node}.${next().val}`;
        }
      }
      return node;
    };

    const parseBP = (minBP: number): string => {
      let left = parsePrimary();
      while (peek()) {
        const op = peek().val;
        const bp = prec[op];
        if (!bp || bp <= minBP) break;
        next();
        const right = parseBP(bp);
        if (op === '+') left = `_add(${left}, ${right})`;
        else if (op === '-') left = `_sub(${left}, ${right})`;
        else if (op === '*') left = `_mul(${left}, ${right})`;
        else if (op === '/') left = `_div(${left}, ${right})`;
        else if (op === '^') left = `((${left} ^ ${right}) >>> 0)`;
        else if (op === '&') left = `((${left} & ${right}) >>> 0)`;
        else if (op === '|') left = `((${left} | ${right}) >>> 0)`;
        else if (op === '<<') left = `((${left} << ${right}) >>> 0)`;
        else if (op === '>>') left = `((${left} >>> ${right}) >>> 0)`;
        else left = `(${left} ${op} ${right})`;
      }
      return left;
    };

    return parseBP(0);
  };

  let code = wgslSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  const structDefs: string[] = [];
  const structNames: string[] = [];
  code = code.replace(/struct\s+([a-zA-Z0-9_]+)\s*\{([\s\S]*?)\}/g, (_, sName, body) => {
    structNames.push(sName);
    const fields = body
      .split(/[,\n]/)
      .map((f: string) => f.trim().split(':')[0].trim())
      .filter(Boolean);
    const params = fields.join(', ');
    const entries = fields.map((f: string) => `${f}: _clone(${f})`).join(', ');
    structDefs.push(`const ${sName} = (${params}) => ({ ${entries} });`);
    return '';
  });

  const fnNames: string[] = [];
  code = code.replace(/fn\s+([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\)\s*->\s*[a-zA-Z0-9_<>]+\s*\{/g, (_, name, args) => {
    fnNames.push(name);
    const paramNames = args.split(',').map((a: string) => a.trim().split(':')[0].trim()).filter(Boolean);
    return `function ${name}(${paramNames.join(', ')}) {`;
  });

  code = code.replace(
    /for\s*\(\s*var\s+([a-zA-Z0-9_]+)(?:\s*:\s*[a-zA-Z0-9_<>]+)?\s*=\s*([^;]+);\s*([^;]+);\s*([a-zA-Z0-9_]+)\s*(\+=|-=|=)\s*([^)]+)\)/g,
    (_, v, init, cond, v2, stepOp, step) => {
      const tStep = transpileExpr(step);
      const stepExpr = stepOp === '+='
        ? `${v2} = _add(${v2}, ${tStep})`
        : (stepOp === '-=' ? `${v2} = _sub(${v2}, ${tStep})` : `${v2} = ${tStep}`);
      return `for (let ${v} = ${transpileExpr(init)}; ${transpileExpr(cond)}; ${stepExpr})`;
    }
  );

  let out = '';
  let idx = 0;
  while (idx < code.length) {
    const ifMatch = code.slice(idx).match(/^(?:\belse\s+)?\bif\s*\(/);
    if (ifMatch) {
      out += ifMatch[0];
      idx += ifMatch[0].length;
      let depth = 1;
      const start = idx;
      while (idx < code.length && depth > 0) {
        if (code[idx] === '(') depth++;
        else if (code[idx] === ')') depth--;
        idx++;
      }
      out += `${transpileExpr(code.slice(start, idx - 1))})`;
      continue;
    }
    out += code[idx++];
  }

  code = out.replace(/(?:^|(?<=[{};]))\s*(?!for\b|if\b|else\b|function\b)([^;{}]+);/g, (full, stmt) => {
    const s = stmt.trim();
    if (!s || s === 'break' || s === 'continue') return full;
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^(?:let|var|const)\s+([a-zA-Z0-9_]+)(?:\s*:\s*[a-zA-Z0-9_<>]+)?\s*=\s*([\s\S]+)$/))) {
      return `\nlet ${m[1]} = _clone(${transpileExpr(m[2])});`;
    }
    if ((m = s.match(/^return\s+([\s\S]+)$/))) {
      return `\nreturn ${transpileExpr(m[1])};`;
    }
    if ((m = s.match(/^([a-zA-Z0-9_.]+)\s*(\+=|-=|\*=|\/=|=(?!=))\s*([\s\S]+)$/))) {
      const [, lhs, op, rhs] = m;
      const tRhs = transpileExpr(rhs);
      if (op === '=') return `\n${lhs} = _clone(${tRhs});`;
      const fnMap: Record<string, string> = { '+=': '_add', '-=': '_sub', '*=': '_mul', '/=': '_div' };
      return `\n${lhs} = ${fnMap[op]}(${lhs}, ${tRhs});`;
    }
    return full;
  });

  const exported = [...fnNames, ...structNames, 'vec2', 'vec3', 'vec4', 'mat3x3'].join(', ');
  const fullBody = `${structDefs.join('\n')}\n${code}\nreturn { ${exported} };`;

  return new Function(
    'vec2', 'vec3', 'vec4', 'mat3x3', '_add', '_sub', '_mul', '_div', '_neg', '_clone', '_lit',
    '_bitcast_u32', '_bitcast_i32', '_bitcast_f32',
    'f32', 'i32', 'u32', 'sin', 'cos', 'acos', 'atan2', 'pow', 'log', 'log2', 'exp', 'exp2',
    'sqrt', 'inverseSqrt', 'abs', 'round', 'floor', 'trunc', 'fract', 'fma',
    'min', 'max', 'clamp', 'mix', 'smoothstep', 'dot', 'cross', 'length', 'normalize', 'select',
    fullBody
  )(
    vec2, vec3, vec4, mat3x3, _add, _sub, _mul, _div, _neg, _clone, _lit,
    _bitcast_u32, _bitcast_i32, _bitcast_f32,
    f32, i32, u32, sin, cos, acos, atan2, pow, log, log2, exp, exp2,
    sqrt, inverseSqrt, abs, round, floor, trunc, fract, fma,
    min, max, clamp, mix, smoothstep, dot, cross, length, normalize, select
  );
}

function split3Limbs(v: number): [number, number, number] {
  const hi = Math.fround(v);
  const lo = Math.fround(v - hi);
  const sub = Math.fround(v - hi - lo);
  return [hi, lo, sub];
}

function splitOrigin3(pos: [number, number, number], vec3: (...a: any[]) => Vec) {
  const [hx, lx, sx] = split3Limbs(pos[0]);
  const [hy, ly, sy] = split3Limbs(pos[1]);
  const [hz, lz, sz] = split3Limbs(pos[2]);
  return {
    hi: vec3(hx, hy, hz),
    lo: vec3(lx, ly, lz),
    sub: vec3(sx, sy, sz),
  };
}

function defaultRcArgs(v3: (...a: any[]) => Vec, v4: (...a: any[]) => Vec) {
  return [
    v4(0.48507125, 0.72760688, -0.48507125, 0.65),
    v4(0.22, 0.13, 32.0, 0.12),
    v4(1.35, 0.15, 0.06, 0.0),
    v4(0.25, 5.5, 0.88, 1.0),
    v3(0, 0, 0),
    v3(0, 0, 0),
    3,
  ];
}

function getWgslCode(node: unknown): string {
  const raw = node as { code?: string; functionNode?: { code?: string } } | null | undefined;
  return raw?.code ?? raw?.functionNode?.code ?? '';
}

function replaceRequired(source: string, search: string, replacement: string, label: string): string {
  const next = source.replace(search, replacement);
  if (next === source) {
    throw new Error(`Expected WGSL instrumentation pattern to match for ${label}: ${search.slice(0, 80)}`);
  }
  return next;
}

function replaceAllRequired(source: string, search: string, replacement: string, label: string): string {
  const next = source.replaceAll(search, replacement);
  if (next === source) {
    throw new Error(`Expected WGSL instrumentation pattern to match for ${label}: ${search.slice(0, 80)}`);
  }
  return next;
}

/**
 * Brace-balanced extractor returning static segments inside backtick template literals
 * while skipping quoted strings, comments, and nested `${...}` expressions.
 */
function extractStaticTemplateSegments(source: string): string[] {
  const segments: string[] = [];
  const len = source.length;
  let i = 0;

  const skipQuoted = (quote: string) => {
    i += 1;
    while (i < len) {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i] === quote) { i += 1; break; }
      i += 1;
    }
  };
  const skipLineComment = () => {
    while (i < len && source[i] !== '\n') i += 1;
  };
  const skipBlockComment = () => {
    i += 2;
    while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
    if (i < len) i += 2;
  };
  const consumeTemplate = () => {
    i += 1;
    let segStart = i;
    while (i < len) {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i] === '`') {
        segments.push(source.slice(segStart, i));
        i += 1;
        return;
      }
      if (source[i] === '$' && source[i + 1] === '{') {
        segments.push(source.slice(segStart, i));
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          const ch = source[i];
          if (ch === "'" || ch === '"') skipQuoted(ch);
          else if (ch === '/' && source[i + 1] === '/') skipLineComment();
          else if (ch === '/' && source[i + 1] === '*') skipBlockComment();
          else if (ch === '`') consumeTemplate();
          else {
            if (ch === '{') depth += 1;
            else if (ch === '}') depth -= 1;
            i += 1;
          }
        }
        segStart = i;
        continue;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = source[i];
    if (ch === "'" || ch === '"') skipQuoted(ch);
    else if (ch === '/' && source[i + 1] === '/') skipLineComment();
    else if (ch === '/' && source[i + 1] === '*') skipBlockComment();
    else if (ch === '`') consumeTemplate();
    else i += 1;
  }
  return segments;
}

describe('Fractal Engine WGSL Shader Unit Tests', () => {
  let wgslCode: string;
  let wgslF32Code: string;
  let wgslDf64Code: string;
  let wgslDf64FmaCode: string;
  let rawDualWgsl: string;
  let shader: ReturnType<typeof compileWGSLModule>;
  let shaderF32: ReturnType<typeof compileWGSLModule>;
  let shaderSlimF32: ReturnType<typeof compileWGSLModule>;
  let shaderSlimDf64: ReturnType<typeof compileWGSLModule>;
  let shaderDf64Fma: ReturnType<typeof compileWGSLModule>;
  const compiledCache = new Map<string, ReturnType<typeof compileWGSLModule>>();
  const getCompiled = (key: string, code: string, f32Mode = true) => {
    let mod = compiledCache.get(key);
    if (!mod) {
      mod = compileWGSLModule(code, { f32Mode });
      compiledCache.set(key, mod);
    }
    return mod;
  };
  const getSpecF32Mod = (id: number) =>
    getCompiled(`spec-f32-${id}`, getWgslCode(getRenderFractalF32ForType(id)), true);
  const getSpecDf64Mod = (id: number, useFma: boolean) =>
    getCompiled(`spec-df64-${id}-${useFma ? 'fma' : 'split'}`, getWgslCode(getRenderFractalDf64ForType(id, useFma)), true);

  beforeAll(() => {
    wgslCode = getWgslCode(renderFractal);
    wgslF32Code = getWgslCode(renderFractalF32);
    wgslDf64Code = getWgslCode(renderFractalDf64);
    wgslDf64FmaCode = getWgslCode(getRenderFractalDf64(true));
    rawDualWgsl = assembleFractalShader({ regime: 'dual' });
    expect(wgslCode).toBeTruthy();
    expect(wgslF32Code).toBeTruthy();
    expect(wgslDf64Code).toBeTruthy();
    expect(wgslDf64FmaCode).toBeTruthy();
    shader = compileWGSLModule(wgslCode, { f32Mode: false });
    shaderF32 = compileWGSLModule(wgslCode, { f32Mode: true });
    shaderSlimF32 = compileWGSLModule(wgslF32Code, { f32Mode: true });
    shaderSlimDf64 = compileWGSLModule(wgslDf64Code, { f32Mode: true });
    shaderDf64Fma = compileWGSLModule(wgslDf64FmaCode, { f32Mode: true });
  });

  it('exports a valid TSL wgslFn node with renderFractal first and exact 35-parameter signature', () => {
    expect(renderFractal).toBeDefined();
    expect(typeof renderFractal).toBe('function');
    const trimmed = wgslCode.trim();
    expect(trimmed.startsWith('fn renderFractal(')).toBe(true);
    const declMatch = trimmed.match(/^fn renderFractal\(([\s\S]*?)\)\s*->\s*vec4<f32>/);
    expect(declMatch).not.toBeNull();
    const params = declMatch![1].split(',').map((s) => s.trim().split(':')[0].trim());
    expect(params).toEqual([
      'vUv',
      'uniformResolution',
      'uniformType',
      'uniformOriginHi',
      'uniformOriginLo',
      'uniformOriginSub',
      'uniformWorldScale',
      'uniformLog2Zoom',
      'uniformRotation',
      'uniformZeroGuard',
      'uniformPrecisionMode',
      'uniformJitter',
      'uniformSampleIndex',
      'uniformInteracting',
      'uniformInteractionType',
      'uniformAdaptiveIterations',
      'uniformAdaptiveSettledIterations',
      'uniformSettleTime',
      'uniformInteractiveSteps',
      'uniformSettledSteps',
      'uniformInteractiveEpsilon',
      'uniformSettledEpsilon',
      'uniformSlicerEnabled',
      'uniformSlicerOffset',
      'uniformSlicerAxis',
      'uniformParameters',
      'uniformBaseColor',
      'uniformAccentColor',
      'uniformLightMain',
      'uniformLightFill',
      'uniformColorOpts',
      'uniformAtmosphere',
      'uniformFogColor',
      'uniformSkyColor',
      'uniformRenderFlags',
    ]);
  });

  describe('df64 and 72-bit tf Arithmetic Accuracy in IEEE-754 f32Mode', () => {
    it('preserves ~47 bits across dfTwoSum, dfTwoProd, dfFract, dfSinCos, dfAtan2, dfExp, and dfLog', () => {
      const { vec2, dfTwoSum, dfTwoProd, dfAdd, dfMul, dfDiv, dfSqrt, dfInvSqrt, dfFract, dfSinCos, dfAtan2, dfExp, dfLog } = shaderF32;

      const s = dfTwoSum(Math.fround(1.0), Math.fround(1.234e-11), 0.0);
      expect(s.x).toBe(1.0);
      expect(s.y).toBeCloseTo(1.234e-11, 16);

      const a = Math.fround(Math.PI);
      const b = Math.fround(Math.E);
      const p = dfTwoProd(a, b, 0.0);
      expect(p.x + p.y).toBeCloseTo(a * b, 13);

      // dfFract handles negative residual lo without precision wipeout and wraps [0, 1) boundaries cleanly
      const negLo = dfFract(vec2(Math.fround(0.5), Math.fround(-5e-12)), 0.0);
      expect(negLo.x + negLo.y).toBeCloseTo(0.5 - 5e-12, 13);

      const nearOne = dfFract(vec2(Math.fround(1.0), Math.fround(-1e-13)), 0.0);
      expect(nearOne.x + nearOne.y).toBeCloseTo(1.0 - 1e-13, 13);

      const overOne = dfFract(vec2(Math.fround(1.0), Math.fround(1e-13)), 0.0);
      expect(overOne.x + overOne.y).toBeCloseTo(1e-13, 15);

      // dfSinCos, dfAtan2, dfExp, dfLog accuracy & critical guards
      const ang = 1.23456789012345;
      const [ahi, alo] = split3Limbs(ang);
      const sc = dfSinCos(vec2(ahi, alo), 0.0);
      expect(Math.abs((sc.x + sc.y) - Math.sin(ang))).toBeLessThan(1e-12);
      expect(Math.abs((sc.z + sc.w) - Math.cos(ang))).toBeLessThan(1e-12);

      const at = dfAtan2(vec2(sc.x, sc.y), vec2(sc.z, sc.w), 0.0);
      expect(Math.abs((at.x + at.y) - ang)).toBeLessThan(1e-12);

      const atZero = dfAtan2(vec2(0, 0), vec2(0, 0), 0.0);
      expect(atZero.x).toBe(0);
      expect(atZero.y).toBe(0);

      const ex = dfExp(vec2(ahi, alo), 0.0);
      expect(Math.abs((ex.x + ex.y) - Math.exp(ang))).toBeLessThan(1e-12);

      const lg = dfLog(ex, 0.0);
      expect(Math.abs((lg.x + lg.y) - ang)).toBeLessThan(1e-12);

      expect(dfLog(vec2(-1, 0), 0.0).x).toBe(-100);
      expect(dfExp(vec2(-105, 0), 0.0).x).toBe(0);

      const q = dfDiv(dfAdd(vec2(ahi, alo), vec2(1, 0), 0.0), dfSqrt(dfMul(vec2(ahi, alo), vec2(ahi, alo), 0.0), 0.0), 0.0);
      expect(Math.abs((q.x + q.y) - (ang + 1) / ang)).toBeLessThan(1e-12);

      // dfInvSqrt precision across magnitudes + zero guard
      const inv2 = dfInvSqrt(vec2(2.0, 0.0), 0.0);
      expect(Math.abs((inv2.x + inv2.y) - Math.SQRT1_2)).toBeLessThan(1e-13);
      expect(dfInvSqrt(vec2(0, 0), 0.0)).toEqual([0, 0]);

      // All 8 octants of pi/4-reduced dfSinCos + worst-case ln(2)/2 dfExp remain < 1e-12
      for (const testAng of [-4.123, -1.95, -0.35, 0.35, 0.85, 2.05, 3.65, 5.45, 11.78]) {
        const [th, tl] = split3Limbs(testAng);
        const s8 = dfSinCos(vec2(th, tl), 0.0);
        expect(Math.abs((s8.x + s8.y) - Math.sin(testAng))).toBeLessThan(1e-12);
        expect(Math.abs((s8.z + s8.w) - Math.cos(testAng))).toBeLessThan(1e-12);
      }
      for (const testExp of [0.34, -0.34, 0.69314718, -2.5]) {
        const [eh, el] = split3Limbs(testExp);
        const ev = dfExp(vec2(eh, el), 0.0);
        expect(Math.abs((ev.x + ev.y) - Math.exp(testExp))).toBeLessThan(1e-12);
      }
    });

    it('preserves Menger 72-bit modular phase at s = 3.48^28 (10^12x magnification)', () => {
      const { tf, tfAddF32, tfMulF32, tfMengerFoldCoord } = shaderF32;
      const xTrue = 0.3712345678901234;
      const delta = 1.25e-13;
      const [hx, lx, sx] = split3Limbs(xTrue);
      const pTf = tfAddF32(tf(hx, lx, sx), Math.fround(delta), 0.0);

      const scale = Math.fround(3.48);
      let sTf = tf(1, 0, 0);
      for (let i = 0; i < 28; i++) {
        sTf = tfMulF32(sTf, scale, 0.0);
      }

      // Compute exact arbitrary-precision BigInt reference because 53-bit f64 loses all fractional bits by 3.48^28
      const toExact = (v: number) => {
        const buf = new ArrayBuffer(8);
        const dv = new DataView(buf);
        dv.setFloat64(0, v, false);
        const hi = dv.getUint32(0, false);
        const lo = dv.getUint32(4, false);
        const sign = (hi >>> 31) ? -1n : 1n;
        const expBits = (hi >>> 20) & 0x7ff;
        const mant = (expBits === 0 ? 0n : (1n << 52n)) | (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
        return { num: sign * mant, shift: expBits - 1023 - 52 };
      };
      const sEx = toExact(scale);
      const xEx = toExact(xTrue);
      const dEx = toExact(Math.fround(delta));
      const minShift = Math.min(xEx.shift, dEx.shift);
      const sumNum = (xEx.num << BigInt(xEx.shift - minShift)) + (dEx.num << BigInt(dEx.shift - minShift));
      const prodNum = sumNum * (sEx.num ** 28n);
      const prodShift = minShift + 28 * sEx.shift;
      const denomShift = BigInt(-prodShift + 1);
      const modMask = 1n << denomShift;
      const uNum = (((prodNum + (1n << BigInt(-prodShift))) % modMask) + modMask) % modMask;
      const uExact = Number(uNum / (1n << (denomShift - 53n))) / Math.pow(2, 53);

      const expectedFold = scale * Math.abs(uExact * 2.0 - 1.0) - 1.0;
      const actualFold = tfMengerFoldCoord(pTf, sTf, scale, 0.5, 0.0);
      expect(Math.abs(actualFold - expectedFold)).toBeLessThan(1e-5);
    });

    it('keeps tfMengerFoldCoord continuous across s.x = 4.0e6 and preserves 72-bit p.z precision at s.x ~ 1e14 in f32Mode', () => {
      const { tf, tfMengerFoldCoord } = shaderF32;
      const scale = Math.fround(3.48);

      // Crossover continuity at s.x = 4.0e6 using small hx = 1e-6 so 1-unit delta shifts u by 1e-6
      const pCross = tf(Math.fround(2e-6), 0, 0);
      const sBelow = tf(Math.fround(3_999_999.0), 0, 0);
      const sAbove = tf(Math.fround(4_000_000.0), 0, 0);
      const foldBelow = tfMengerFoldCoord(pCross, sBelow, scale, 0.5, 0.0);
      const foldAbove = tfMengerFoldCoord(pCross, sAbove, scale, 0.5, 0.0);
      expect(Math.abs(foldBelow - foldAbove)).toBeLessThan(1e-4);

      // Verify both fast (< 4e6) and deep (>= 4e6) branches agree closely with exact arithmetic for general coordinates
      const [hx, lx, sx] = split3Limbs(0.3712345678901234);
      const pGeneral = tf(hx, lx, sx);
      const exactFold = (sxVal: number) => {
        const uRaw = 0.5 + (hx + lx + sx) * 0.5 * sxVal;
        const u = uRaw - Math.floor(uRaw);
        return scale * Math.abs(u * 2.0 - 1.0) - 1.0;
      };
      expect(Math.abs(tfMengerFoldCoord(pGeneral, tf(Math.fround(3.99e6), 0, 0), scale, 0.5, 0.0) - exactFold(Math.fround(3.99e6)))).toBeLessThan(1e-4);
      expect(Math.abs(tfMengerFoldCoord(pGeneral, tf(Math.fround(4.01e6), 0, 0), scale, 0.5, 0.0) - exactFold(Math.fround(4.01e6)))).toBeLessThan(1e-4);

      // 72-bit sub-limb (p.z) sensitivity at s.x ~ 1e14 (f32 precision in p.z drives 0.125 shift in u)
      const sDeep14 = tf(Math.fround(1e14), 0, 0);
      const pBase = tf(Math.fround(0.37), Math.fround(1e-8), Math.fround(0.0));
      const pSubShift = tf(Math.fround(0.37), Math.fround(1e-8), Math.fround(2.5e-15));
      const foldBase = tfMengerFoldCoord(pBase, sDeep14, scale, 0.5, 0.0);
      const foldShift = tfMengerFoldCoord(pSubShift, sDeep14, scale, 0.5, 0.0);
      expect(Math.abs(foldShift - foldBase)).toBeGreaterThan(0.1);
    });
  });

  describe('Per-Fractal Distance Estimators (Fast f32 & Deep df64/tf)', () => {
    it('evaluates Mandelbulb exterior clamp, interior safeR floor, origin guard, and fractional power in f32Mode', () => {
      const { vec3, df3, getMandelbulbF32, getMandelbulbDf64 } = shaderF32;
      const ext = getMandelbulbF32(vec3(0, 0, -2.0), 8.0, 0.0, 0.0, 12.0, 0.0, 0.0, 256.0);
      expect(ext.x).toBeGreaterThan(0.2);
      expect(ext.y).toBeGreaterThanOrEqual(0);
      expect(ext.y).toBeLessThanOrEqual(1);

      const origin = getMandelbulbF32(vec3(0, 0, 0), 8.0, 0.0, 0.0, 12.0, 0.0, 0.0, 256.0);
      expect(Number.isFinite(origin.x)).toBe(true);
      expect(Number.isFinite(origin.y)).toBe(true);

      const interior = getMandelbulbF32(vec3(0, 0, -0.5), 8.0, 0.0, 0.0, 16.0, 0.0, 0.0, 256.0);
      expect(interior.x).toBeLessThan(-0.02);

      // Zoomed-out exterior bounding sphere clamp (zoom = 0.35, z = -13.14 -> fractal radius = 13.14)
      const log2ZoomOut = Math.log2(0.35);
      const far = getMandelbulbF32(vec3(0, 0, -13.14), 8.0, 0.0, 0.0, 12.0, log2ZoomOut, 0.0, 256.0);
      expect(far.x).toBeLessThanOrEqual((13.14 - 2.05) * 0.35 + 1e-4);
      expect(far.x).toBeGreaterThan(10.0 * 0.35);

      // Integer and fractional df64 Mandelbulb finite and accurate
      const dfInt = getMandelbulbDf64(df3(vec3(0, 0, -1.2), vec3(0, 0, 0)), 8.0, 0.0, 0.0, 14.0, 0.0, 0.0, 256.0, 0.0);
      const dfFrac = getMandelbulbDf64(df3(vec3(0, 0, -1.2), vec3(0, 0, 0)), 6.5, 0.0, 0.0, 14.0, 0.0, 0.0, 256.0, 0.0);
      const dfOrigin = getMandelbulbDf64(df3(vec3(0, 0, 0), vec3(0, 0, 0)), 6.5, 0.0, 0.0, 14.0, 0.0, 0.0, 256.0, 0.0);
      expect(Number.isFinite(dfInt.x) && dfInt.x > 0).toBe(true);
      expect(Number.isFinite(dfFrac.x) && dfFrac.x > 0).toBe(true);
      expect(Number.isFinite(dfOrigin.x) && dfOrigin.x < 0).toBe(true);
    });

    it('evaluates Menger Sponge exterior, cross-channel cavity, solid wall, and scale=12 overflow guard', () => {
      const { vec3, getMengerSpongeF32, getMengerSpongeTf } = shaderF32;
      const outside = getMengerSpongeF32(vec3(0, 0, -2.5), 3.0, 1.0, 0.0, 4.0, 0.0, 0.0, 16.0);
      expect(outside.x).toBeCloseTo(1.5, 4);

      const channelHole = getMengerSpongeF32(vec3(1 / 3, 1 / 3, 0), 3.0, 1.0, 0.0, 1.0, 0.0, 0.0, 16.0);
      expect(channelHole.x).toBeCloseTo(1 / 3, 4);

      const solidCorner = getMengerSpongeF32(vec3(0.8, 0.8, 0.8), 3.0, 1.0, 0.0, 1.0, 0.0, 0.0, 16.0);
      expect(solidCorner.x).toBeLessThan(0);

      // Tunnel centerline (0, 0, 0.5) at scale = 3.48 must stay strictly positive (no ghost u = 0 crosshair) in both f32 and tf
      const tunnelF32 = getMengerSpongeF32(vec3(0, 0, 0.5), 3.48, 1.0, 0.0, 14.0, 0.0, 0.0, 16.0);
      expect(tunnelF32.x).toBeGreaterThan(0.1);
      const tunnelTf = getMengerSpongeTf(
        vec3(0, 0, 0.5), vec3(0, 0, 0), vec3(0, 0, 0), vec3(0, 0, 0),
        3.48, 1.0, 0.0, 14.0, 0.0, 0.0, 16.0, 0.0
      );
      expect(tunnelTf.x).toBeGreaterThan(0.1);
      const pillarF32 = getMengerSpongeF32(vec3(0.85, 0.85, 0.85), 3.48, 1.0, 0.0, 2.0, 0.0, 0.0, 16.0);
      expect(pillarF32.x).toBeLessThan(0);
      const pillarTf = getMengerSpongeTf(
        vec3(0.85, 0.85, 0.85), vec3(0, 0, 0), vec3(0, 0, 0), vec3(0, 0, 0),
        3.48, 1.0, 0.0, 2.0, 0.0, 0.0, 16.0, 0.0
      );
      expect(pillarTf.x).toBeLessThan(0);
      const classicFaceF32 = getMengerSpongeF32(vec3(0.0, 1.0, -1.0), 3.0, 1.0, 0.0, 14.0, 0.0, 0.0, 16.0);
      expect(classicFaceF32.x).toBeLessThanOrEqual(0);
      const classicFaceTf = getMengerSpongeTf(
        vec3(0.0, 1.0, -1.0), vec3(0, 0, 0), vec3(0, 0, 0), vec3(0, 0, 0),
        3.0, 1.0, 0.0, 14.0, 0.0, 0.0, 16.0, 0.0
      );
      expect(classicFaceTf.x).toBeLessThanOrEqual(0);

      // Menger scale=12 at 36 iterations must not overflow to NaN/Inf
      const mengerExtreme = getMengerSpongeTf(
        vec3(0.5, 0.5, 0.5), vec3(0, 0, 0), vec3(0, 0, 0), vec3(0, 0, 0),
        12.0, 1.0, 0.0, 36.0, Math.log2(1e10), 0.0, 16.0, 0.0
      );
      expect(Number.isFinite(mengerExtreme.x)).toBe(true);
      expect(Number.isFinite(mengerExtreme.y)).toBe(true);
    });

    it('bounds Julia Set exterior and (0,0,0) critical point spike, and handles Mandelbox/Apollonian/Sierpinski without overflow', () => {
      const { vec3, df3, getJuliaF32, getJuliaDf64, getSierpinskiDf64, getMandelboxDf64, getApollonianDf64 } = shaderF32;

      const farJulia = getJuliaF32(vec3(0, 0, -15.0), vec3(-0.4, 0.6, 0.1), 16.0, 0.0, 0.0, 256.0);
      expect(farJulia.x).toBeLessThanOrEqual(15.0 - 1.8 + 1e-4);

      const critJulia = getJuliaDf64(df3(vec3(0, 0, 0), vec3(0, 0, 0)), vec3(0, 0, 0), 40.0, Math.log2(1e9), 0.0, 256.0, 0.0);
      expect(Number.isFinite(critJulia.x)).toBe(true);
      expect(critJulia.x).toBeGreaterThanOrEqual(-2.0 * 1e9 - 1e4);
      expect(critJulia.x).toBeLessThan(-0.01);

      const sierp = getSierpinskiDf64(df3(vec3(0.5, 0.5, 0.5), vec3(0, 0, 0)), 1.75, 0.0, 1.0, 62.0, Math.log2(1e12), 0.0, 16.0, 0.0);
      expect(Number.isFinite(sierp.x)).toBe(true);
      expect(sierp.y).toBeGreaterThanOrEqual(0);
      expect(sierp.y).toBeLessThanOrEqual(1);

      // Mandelbox extreme slider parameters (minR=0.01, fixedR=3.0) at iter=80 & 1e12x
      const mboxExtreme = getMandelboxDf64(df3(vec3(0.5, 0.3, -0.4), vec3(0, 0, 0)), 2.0, 0.01, 3.0, 80.0, Math.log2(1e12), 0.0, 16.0, 0.0);
      expect(Number.isFinite(mboxExtreme.x)).toBe(true);

      // Apollonian far periodic + near-singularity (0, 0, 0) center (r2=1e-30 guard & pre-rescale)
      const apolFar = getApollonianDf64(df3(vec3(12.3, 0.25, -14.7), vec3(0, 0, 0)), 1.5, 0.0, 0.0, 24.0, Math.log2(1e10), 0.0, 16.0, 0.0);
      expect(Number.isFinite(apolFar.x)).toBe(true);

      const apolSing = getApollonianDf64(df3(vec3(1e-14, 0, 0), vec3(0, 0, 0)), 1.5, 0.0, 0.0, 20.0, Math.log2(1e10), 0.0, 16.0, 0.0);
      expect(Number.isFinite(apolSing.x)).toBe(true);
    });
  });

  describe('getFractalData Dispatcher, Deep df64 vs Float64 Parity, CSG Slicer, & Smooth LOD', () => {
    it('matches f64 reference across all 6 fractals and CSG slicer up to 1e12x under f32Mode', () => {
      const { vec3, vec4, getFractalData } = shader;
      const { vec3: vec3f, vec4: vec4f, getFractalData: getFractalDataF32 } = shaderF32;

      const cases = [
        { type: 0, pos: [0.312345678901, -0.412345678901, -0.923456789012] as [number, number, number], params: [0, 8.0, 0, 0] as [number, number, number, number], iter: 12.0 },
        { type: 1, pos: [0.612345678901, 0.234567890123, -0.412345678901] as [number, number, number], params: [0, 3.48, 1.0, 0] as [number, number, number, number], iter: 28.0 },
        { type: 2, pos: [0.212345678901, -0.312345678901, 0.123456789012] as [number, number, number], params: [0, 0.1, -0.8, 0.156] as [number, number, number, number], iter: 40.0 },
        { type: 3, pos: [0.412345678901, 0.312345678901, 0.212345678901] as [number, number, number], params: [0, 1.75, 0, 1.0] as [number, number, number, number], iter: 36.0 },
        { type: 4, pos: [0.512345678901, 0.212345678901, -0.612345678901] as [number, number, number], params: [0, 2.0, 0.135, 1.0] as [number, number, number, number], iter: 36.0 },
        { type: 5, pos: [12.312345678901, 0.25123456789, -14.712345678901] as [number, number, number], params: [0, 1.0, 0, 0] as [number, number, number, number], iter: 20.0 },
      ];

      for (const c of cases) {
        for (const zoom of [1.0, 1e6, 1e12]) {
          const log2Zoom = Math.log2(zoom);
          const dFrac = [1.5 / zoom, -2.25 / zoom, 0.75 / zoom] as [number, number, number];
          const truePos: [number, number, number] = [c.pos[0] + dFrac[0], c.pos[1] + dFrac[1], c.pos[2] + dFrac[2]];

          // f64 reference evaluated at truePos with zero deltaFrac
          const oRef = splitOrigin3(truePos, vec3);
          const ref = getFractalData(
            oRef.hi, oRef.lo, oRef.sub, vec3(0, 0, 0),
            c.type, vec4(...c.params), c.iter, 0.0, 1.0, 0.0, 0.0, 2, log2Zoom, 0.0, 1
          );

          // f32Mode evaluated via (originHi, originLo, originSub) + deltaFrac
          const oF32 = splitOrigin3(c.pos, vec3f);
          const got = getFractalDataF32(
            oF32.hi, oF32.lo, oF32.sub, vec3f(dFrac[0], dFrac[1], dFrac[2]),
            c.type, vec4f(...c.params), c.iter, 0.0, 1.0, 0.0, 0.0, 2, log2Zoom, 0.0, 1
          );

          expect(Number.isFinite(got.x)).toBe(true);
          expect(Math.abs(got.x - ref.x)).toBeLessThan(Math.max(1e-2, Math.abs(ref.x) * 2e-2));
        }
      }

      // Exact 3-way parity (f32, df64/tf, CPU float64) with curated non-default param1/2/3 across all 6 fractals
      const nonDefaultCases: Array<{
        type: number;
        pos: [number, number, number];
        params: [number, number, number, number];
        iter: number;
        zoom: number;
      }> = [
        { type: 0, pos: [0.32, -0.28, -0.78], params: [0, 8.0, 0.65, -0.35], iter: 10.0, zoom: 1.0 },
        { type: 0, pos: [0.25, -0.22, -0.85], params: [0, 6.5, -0.75, 1.0], iter: 10.0, zoom: 1e6 },
        { type: 0, pos: [-0.21, 0.19, -0.62], params: [0, 8.0, 1.25, -1.0], iter: 10.0, zoom: 1.0 },
        { type: 1, pos: [0.41, -0.27, -0.63], params: [0, 3.85, 0.55, 0.22], iter: 12.0, zoom: 1.0 },
        { type: 1, pos: [0.41, -0.27, -0.63], params: [0, 3.85, 0.55, 0.22], iter: 12.0, zoom: 1e10 },
        { type: 2, pos: [0.24, -0.18, 0.15], params: [0, -0.18, -0.52, 0.28], iter: 24.0, zoom: 1.0 },
        { type: 2, pos: [0.24, -0.18, 0.15], params: [0, -0.18, -0.52, 0.28], iter: 24.0, zoom: 1e6 },
        { type: 3, pos: [0.35, -0.25, 0.45], params: [0, 1.85, -0.6, 1.18], iter: 18.0, zoom: 1.0 },
        { type: 3, pos: [0.35, -0.25, 0.45], params: [0, 1.85, -0.6, 1.18], iter: 18.0, zoom: 1e6 },
        { type: 4, pos: [0.45, 0.22, -0.52], params: [0, 2.35, 0.3, 1.25], iter: 24.0, zoom: 1.0 },
        { type: 4, pos: [0.45, 0.22, -0.52], params: [0, 2.35, 0.3, 1.25], iter: 24.0, zoom: 1e6 },
        { type: 5, pos: [0.35, 0.42, -0.31], params: [0, 1.35, 0.18, -0.28], iter: 12.0, zoom: 1.0 },
        { type: 5, pos: [0.35, 0.42, -0.31], params: [0, 1.35, 0.18, -0.28], iter: 12.0, zoom: 1e6 },
      ];
      for (const nd of nonDefaultCases) {
        const log2Zoom = Math.log2(nd.zoom);
        const oF32 = splitOrigin3(nd.pos, vec3f);
        const f32Out = getFractalDataF32(
          oF32.hi, oF32.lo, oF32.sub, vec3f(0, 0, 0),
          nd.type, vec4f(...nd.params), nd.iter, 0.0, 1.0, 0.0, 0.0, 2, log2Zoom, 0.0, 0
        );
        const df64Out = getFractalDataF32(
          oF32.hi, oF32.lo, oF32.sub, vec3f(0, 0, 0),
          nd.type, vec4f(...nd.params), nd.iter, 0.0, 1.0, 0.0, 0.0, 2, log2Zoom, 0.0, 1
        );
        const oRef = splitOrigin3(nd.pos, vec3);
        const refOut = getFractalData(
          oRef.hi, oRef.lo, oRef.sub, vec3(0, 0, 0),
          nd.type, vec4(...nd.params), nd.iter, 0.0, 1.0, 0.0, 0.0, 2, log2Zoom, 0.0, 1
        );
        const cpuDeWorld = evalFractalDE64(
          nd.type,
          nd.pos,
          { qualityOffset: 0, param1: nd.params[1], param2: nd.params[2], param3: nd.params[3] },
          nd.iter
        ) * nd.zoom;

        expect(Number.isFinite(f32Out.x)).toBe(true);
        expect(Number.isFinite(df64Out.x)).toBe(true);
        expect(Math.abs(df64Out.x - refOut.x)).toBeLessThan(Math.max(1e-2, Math.abs(refOut.x) * 2e-2));
        expect(Math.abs(df64Out.x - cpuDeWorld)).toBeLessThan(Math.max(1e-2, Math.abs(cpuDeWorld) * 2e-2));
        if (nd.zoom === 1.0) {
          expect(Math.abs(f32Out.x - cpuDeWorld)).toBeLessThan(1e-4);
        }
      }

      // CSG slicer precision at zoom = 1e10
      const slicerZoom = 1e10;
      const zOff = 0.25 + 3.45e-11;
      const oSlicer = splitOrigin3([0.1, -0.1, zOff], vec3f);
      const sliced = getFractalDataF32(
        oSlicer.hi, oSlicer.lo, oSlicer.sub, vec3f(0, 0, 0),
        0, vec4f(0, 8.0, 0, 0), 10.0, 0.0, 1.0, 1.0, 0.25, 2, Math.log2(slicerZoom), 0.0, 1
      );
      expect(sliced.x).toBeGreaterThanOrEqual(-0.345 - 1e-3);
      expect(sliced.x).toBeLessThan(1e5);
    });

    it('interpolates fractional iterations smoothly with zero LOD popping jumps', () => {
      const { vec3: vec3f, vec4: vec4f, getFractalData } = shaderF32;
      const o = splitOrigin3([0.25, -0.35, -0.82], vec3f);
      let prevD = getFractalData(
        o.hi, o.lo, o.sub, vec3f(0, 0, 0),
        2, vec4f(0, 0.1, -0.8, 0.156), 10.0, 0.0, 1.0, 0.0, 0.0, 2, 0.0, 0.0, 1
      ).x;
      let maxJump = 0;
      for (let step = 1; step <= 20; step++) {
        const it = 10.0 + step * 0.05;
        const curD = getFractalData(
          o.hi, o.lo, o.sub, vec3f(0, 0, 0),
          2, vec4f(0, 0.1, -0.8, 0.156), it, 0.0, 1.0, 0.0, 0.0, 2, 0.0, 0.0, 1
        ).x;
        maxJump = Math.max(maxJump, Math.abs(curD - prevD));
        prevD = curD;
      }
      expect(maxJump).toBeLessThan(0.015);
    });
  });

  describe('renderFractal End-to-End Raymarching, Over-Relaxation, & Deep Zoom', () => {
    const renderPixel = (opts: {
      uv?: [number, number];
      type?: number;
      zoom?: number;
      camPos?: [number, number, number];
      precisionMode?: number;
      settleTime?: number;
      slicerEnabled?: number;
      slicerOffset?: number;
      slicerAxis?: number;
      params?: [number, number, number, number];
      iters?: [number, number];
      steps?: [number, number];
      jitter?: [number, number];
      sampleIndex?: number;
      interacting?: number;
      useF32?: boolean;
      lightMain?: [number, number, number, number];
      lightFill?: [number, number, number, number];
      colorOpts?: [number, number, number, number];
      atmosphere?: [number, number, number, number];
      fogColor?: [number, number, number];
      skyColor?: [number, number, number];
      renderFlags?: number;
    }) => {
      const s = opts.useF32 ? shaderF32 : shader;
      const { vec2, vec3, vec4, mat3x3, renderFractal: runShader } = s;
      const idMat = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
      const zoom = opts.zoom ?? 1.0;
      const worldScale = 1.0 / zoom;
      const camPos: [number, number, number] = opts.camPos ?? [0, 0, -5.0 * worldScale];
      const o = splitOrigin3(camPos, vec3);
      const precisionMode = opts.precisionMode ?? (zoom > 2048 ? 1 : 0);

      return runShader(
        vec2(...(opts.uv ?? [0.5, 0.5])),
        vec2(800, 600),
        opts.type ?? 0,
        o.hi,
        o.lo,
        o.sub,
        worldScale,
        Math.log2(zoom),
        idMat,
        0.0,
        precisionMode,
        vec2(...(opts.jitter ?? [0, 0])),
        opts.sampleIndex ?? 0,
        opts.interacting ?? 0.0,
        0,
        opts.iters?.[0] ?? 8.0,
        opts.iters?.[1] ?? 12.0,
        opts.settleTime ?? 1.0,
        opts.steps?.[0] ?? 80.0,
        opts.steps?.[1] ?? 250.0,
        0.001,
        0.0002,
        opts.slicerEnabled ?? 0.0,
        opts.slicerOffset ?? 0.0,
        opts.slicerAxis ?? 2,
        vec4(...(opts.params ?? [0, 8.0, 0.5, 1.0])),
        vec3(0.7, 0.3, 0.9),
        vec3(1.0, 0.8, 0.4),
        vec4(...(opts.lightMain ?? [0.48507125, 0.72760688, -0.48507125, 0.65])),
        vec4(...(opts.lightFill ?? [0.22, 0.13, 32.0, 0.12])),
        vec4(...(opts.colorOpts ?? [1.35, 0.15, 0.06, 0.0])),
        vec4(...(opts.atmosphere ?? [0.25, 5.5, 0.88, 1.0])),
        vec3(...(opts.fogColor ?? [0, 0, 0])),
        vec3(...(opts.skyColor ?? [0, 0, 0])),
        opts.renderFlags ?? 3
      );
    };

    it('renders valid lit RGBA pixels at zoomed-out (0.35x), default (1.0x), and deep no-clip dive (15x) in f32Mode', () => {
      for (const zoom of [0.35, 1.0, 15.0]) {
        const rgba = renderPixel({ type: 0, zoom, params: [0, 8.0, 0, 0], useF32: true });
        expect(rgba.w).toBe(1.0);
        const luminance = rgba.x + rgba.y + rgba.z;
        expect(luminance).toBeGreaterThan(0.05);
        expect(rgba.x).toBeGreaterThanOrEqual(0.0);
        expect(rgba.y).toBeGreaterThanOrEqual(0.0);
        expect(rgba.z).toBeGreaterThanOrEqual(0.0);
        expect(rgba.x).toBeLessThanOrEqual(4.0);
        expect(rgba.y).toBeLessThanOrEqual(4.0);
        expect(rgba.z).toBeLessThanOrEqual(4.0);
      }

      const sky = renderPixel({ uv: [0.02, 0.02], type: 0, zoom: 0.5, params: [0, 8.0, 0, 0], useF32: true });
      expect(sky).toEqual([0, 0, 0, 1]);
    });

    it('renders off-center Apollonian Gasket rays without spherical cutoff artifacts', () => {
      const rgba = renderPixel({ uv: [0.25, 0.5], type: 5, zoom: 0.7, params: [0, 1.45, 0, 0], useF32: true });
      expect(rgba.w).toBe(1.0);
      expect(rgba.x + rgba.y + rgba.z).toBeGreaterThan(0.01);
    });

    it('renders sharp non-black surfaces with scale-invariant fog at 1e10x–1e12x deep zoom in f32Mode', () => {
      // Menger Sponge solid face at [0.0, 1.0, -1.0] (scale=3.0 @ 1e10) and [-0.7315421429653923, 0.36328085691575723, -0.9434240754588102] (scale=3.48 @ 1e6/1e12)
      const zoom10 = 1e10;
      const mengerCam10: [number, number, number] = [0.0, 1.0, -1.0 - 5.0 / zoom10];
      const mengerHit = renderPixel({
        type: 1,
        zoom: zoom10,
        camPos: mengerCam10,
        params: [0, 3.0, 1.0, 0],
        iters: [8, 14],
        useF32: true,
      });
      expect(mengerHit.w).toBe(1.0);
      expect(mengerHit.x + mengerHit.y + mengerHit.z).toBeGreaterThan(0.05);

      // Menger default scale=3.48 at 1e6x and 1e12x
      for (const zM of [1e6, 1e12]) {
        const menger348 = renderPixel({
          type: 1,
          zoom: zM,
          camPos: [-0.7315421429653923, 0.36328085691575723, -0.9434240754588102 - 5.0 / zM],
          params: [0, 3.48, 1.0, 0],
          iters: [8, 14],
          useF32: true,
        });
        expect(menger348.w).toBe(1.0);
        expect(menger348.x + menger348.y + menger348.z).toBeGreaterThan(0.05);
      }

      // Mandelbulb surface near [0.1, 0.1, -0.9854886466366202] at zoom = 1e10 and 1e12 with distinct normals across UVs
      for (const zDeep of [1e10, 1e12]) {
        const mbCam: [number, number, number] = [0.1, 0.1, -0.9854886466366202 - 5.0 / zDeep];
        const mbHit = renderPixel({
          uv: [0.5, 0.5],
          type: 0,
          zoom: zDeep,
          camPos: mbCam,
          params: [0, 8.0, 0, 0],
          iters: [8, 10],
          useF32: true,
        });
        const mbOff = renderPixel({
          uv: [0.35, 0.55],
          type: 0,
          zoom: zDeep,
          camPos: mbCam,
          params: [0, 8.0, 0, 0],
          iters: [8, 10],
          useF32: true,
        });
        expect(mbHit.w).toBe(1.0);
        expect(mbHit.x + mbHit.y + mbHit.z).toBeGreaterThan(0.05);
        expect(mbOff.x + mbOff.y + mbOff.z).toBeGreaterThan(0.05);
        expect(Math.abs((mbHit.x + mbHit.y + mbHit.z) - (mbOff.x + mbOff.y + mbOff.z))).toBeGreaterThan(0.005);
      }

      // Julia Set, Mandelbox, Apollonian, and Sierpinski at 1e10x
      const deepTargets: Array<{ type: number; anchor: [number, number, number]; params: [number, number, number, number]; iters: [number, number] }> = [
        { type: 2, anchor: [0.25, 0.15, -0.5393705870205715], params: [0, 0.1, -0.8, 0.156], iters: [32, 48] },
        { type: 3, anchor: [1.0, 1.0, 1.0], params: [0, 1.75, 0, 1.0], iters: [12, 20] },
        { type: 4, anchor: [0.5, 0.3, -3.9623925440362546], params: [0, 2.0, 0.135, 1.0], iters: [24, 36] },
        { type: 5, anchor: [0.1, 0.23, -0.22825424421460339], params: [0, 1.0, 0, 0], iters: [8, 14] },
      ];
      for (const dt of deepTargets) {
        const px = renderPixel({
          type: dt.type,
          zoom: zoom10,
          camPos: [dt.anchor[0], dt.anchor[1], dt.anchor[2] - 5.0 / zoom10],
          params: dt.params,
          iters: dt.iters,
          useF32: true,
        });
        expect(px.w).toBe(1.0);
        expect(px.x + px.y + px.z).toBeGreaterThan(0.01);
        expect(px.every((c: number, idx: number) => Number.isFinite(c) && c >= 0 && (idx === 3 ? c <= 1 : c <= 4))).toBe(true);
      }
    }, 15000);

    it('prevents Sierpinski dot(z, z) Inf/NaN overflow on exterior sky rays at scale=5.0 (1x) and scale=1.75 (1e8x-1e12x)', () => {
      const { vec3, df3, getSierpinskiF32, getSierpinskiDf64 } = shaderF32;

      // Direct DE calls on far exterior points with high iteration counts (up to 160)
      for (const [scale, zoom] of [
        [5.0, 1.0],
        [1.75, 1e8],
        [1.75, 1e12],
      ] as const) {
        const pt = vec3(12.0, -9.5, -14.0);
        const dF32 = getSierpinskiF32(pt, scale, 0.0, 1.0, 120.0, Math.log2(zoom), 0.0, 16.0);
        expect(Number.isFinite(dF32.x)).toBe(true);
        expect(Number.isFinite(dF32.y)).toBe(true);
        expect(dF32.x).toBeGreaterThan(0);

        const dDf64 = getSierpinskiDf64(
          df3(pt, vec3(0, 0, 0)),
          scale,
          0.0,
          1.0,
          120.0,
          Math.log2(zoom),
          0.0,
          16.0,
          0.0,
        );
        expect(Number.isFinite(dDf64.x)).toBe(true);
        expect(Number.isFinite(dDf64.y)).toBe(true);
        expect(dDf64.x).toBeGreaterThan(0);
      }

      // End-to-end sky rays across f32Mode (both renderFractal precisionMode=0/1 and renderFractalF32)
      const skyScenarios: Array<{
        zoom: number;
        scale: number;
        camPos?: [number, number, number];
        precisionMode: number;
      }> = [
        { zoom: 1.0, scale: 5.0, precisionMode: 0 },
        { zoom: 1e8, scale: 1.75, camPos: [1.0, 1.0, 1.0 - 5.0 / 1e8], precisionMode: 1 },
        { zoom: 1e12, scale: 1.75, camPos: [1.0, 1.0, 1.0 - 5.0 / 1e12], precisionMode: 1 },
      ];
      for (const sc of skyScenarios) {
        const rgba = renderPixel({
          uv: [0.05, 0.05],
          type: 3,
          zoom: sc.zoom,
          camPos: sc.camPos,
          precisionMode: sc.precisionMode,
          params: [0, sc.scale, 0, 1.0],
          iters: [24, 48],
          useF32: true,
        });
        expect(rgba.every((c: number, idx: number) => Number.isFinite(c) && c >= 0 && (idx === 3 ? c <= 1 : c <= 4))).toBe(true);
        expect(rgba.w).toBe(1.0);
      }
    }, 15000);

    it('keeps Sierpinski conservative early-escape DE accurate and gates DF64 iter cap on effectiveSettle', async () => {
      const { evalSierpinski64 } = await import('../fractals/cpu/sierpinski');
      const { SIERPINSKI_SHADER } = await import('./fractals/sierpinski');
      const { FRACTAL_SHADER_MODULES } = await import('./fractals/index');
      expect(SIERPINSKI_SHADER.df64IterCapWgsl).toContain('effectiveSettle');
      expect(wgslDf64Code).toContain('effectiveSettle');
      for (const mod of FRACTAL_SHADER_MODULES) {
        expect(mod.df64IterCapWgsl).toContain('effectiveSettle');
        expect(mod.df64IterCapWgsl).toContain('uniformLog2Zoom');
      }

      const { vec3, df3, getSierpinskiF32, getSierpinskiDf64 } = shaderF32;
      const samplePts: Array<[number, number, number]> = [
        [2.4, -1.8, 1.9],
        [0.95, 0.92, 0.98],
        [5.0, 5.0, 5.0],
        [-3.2, 2.7, -1.5],
      ];
      for (const scale of [1.25, 1.75, 2.15]) {
        for (const twist of [0.0, 0.45]) {
          for (const apexStretch of [0.6, 1.0, 1.35]) {
            for (const [px, py, pz] of samplePts) {
              const ref = evalSierpinski64(px, py, pz, scale, twist, apexStretch, 18, 0.5);
              for (const kCone of [2.0, 4.0]) {
                const pt = vec3(px, py, pz);
                const f32Res = getSierpinskiF32(pt, scale, twist, apexStretch, 18.5, 0.0, 0.001, kCone);
                const df64Res = getSierpinskiDf64(
                  df3(pt, vec3(0, 0, 0)),
                  scale,
                  twist,
                  apexStretch,
                  18.5,
                  0.0,
                  0.001,
                  kCone,
                  0.0,
                );
                for (const res of [f32Res, df64Res]) {
                  expect(Number.isFinite(res.x)).toBe(true);
                  expect(Number.isFinite(res.y)).toBe(true);
                  expect(res.x).toBeGreaterThanOrEqual(0);
                  // Conservative early-escape may underestimate slightly far away, never overestimate past float32 rounding.
                  expect(res.x).toBeLessThanOrEqual(ref + 1e-4);
                }
              }
              // Exact DE parity holds when coneWorld == 0.0 (no early bailout or cone LOD).
              const exactPt = vec3(0.999, 0.999, 0.999);
              const exactRef = evalSierpinski64(0.999, 0.999, 0.999, scale, twist, apexStretch, 18, 0.5);
              const exactF32 = getSierpinskiF32(exactPt, scale, twist, apexStretch, 18.5, 0.0, 0.0, 5.0);
              const exactDf64 = getSierpinskiDf64(df3(exactPt, vec3(0, 0, 0)), scale, twist, apexStretch, 18.5, 0.0, 0.0, 5.0, 0.0);
              expect(Math.abs(exactF32.x - exactRef)).toBeLessThan(1e-4);
              expect(Math.abs(exactDf64.x - exactRef)).toBeLessThan(1e-4);
            }
          }
        }
      }

      // Interactive DF64 Sierpinski renders cleanly without blackouts or NaN.
      const { vec2, vec3: vec3d, vec4, mat3x3, renderFractalDf64 } = shaderSlimDf64;
      const o = splitOrigin3([1.0, 1.0, 1.0 - 5.0 / 1e8], vec3d);
      const pxDf = renderFractalDf64(
        vec2(0.5, 0.5),
        vec2(800, 600),
        3,
        o.hi,
        o.lo,
        o.sub,
        1e-8,
        Math.log2(1e8),
        mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1),
        0.0,
        1,
        vec2(0, 0),
        0,
        1.0,
        1,
        14.0,
        20.0,
        0.0,
        80.0,
        400.0,
        0.0005,
        0.0001,
        0.0,
        0.0,
        2,
        vec4(1.5, 1.75, 0.0, 1.0),
        vec3d(0.25, 0.82, 0.71),
        vec3d(0.01, 0.14, 0.11),
        ...defaultRcArgs(vec3d, vec4),
      );
      expect(pxDf.w).toBe(1.0);
      expect(pxDf.every((c: number) => Number.isFinite(c) && c >= 0 && c <= 4)).toBe(true);
    }, 15000);

    it('compiles renderFractalF32 with direct f32FloorFrac and matches renderFractal(precisionMode=0) within 1e-5 across all 6 fractals and slicers', () => {
      expect(wgslF32Code.trim().startsWith('fn renderFractalF32(')).toBe(true);
      expect(wgslF32Code).not.toContain('df64FloorFrac');

      const { vec2, vec3, vec4, mat3x3, renderFractal: runFull } = shaderF32;
      const {
        vec2: vec2s,
        vec3: vec3s,
        vec4: vec4s,
        mat3x3: mat3x3s,
        renderFractalF32: runSlim,
      } = shaderSlimF32;

      const cases: Array<{
        type: number;
        zoom: number;
        params: [number, number, number, number];
        slicerEnabled: number;
        uv: [number, number];
      }> = [
        { type: 0, zoom: 1.2, params: [0, 8.0, 0, 0], slicerEnabled: 0.0, uv: [0.5, 0.5] },
        { type: 1, zoom: 1.0, params: [0, 3.48, 1.0, 0], slicerEnabled: 1.0, uv: [0.48, 0.52] },
        { type: 2, zoom: 1.2, params: [0, 0.1, -0.8, 0.156], slicerEnabled: 1.0, uv: [0.5, 0.5] },
        { type: 3, zoom: 1.0, params: [0, 1.75, 0, 1.0], slicerEnabled: 0.0, uv: [0.5, 0.5] },
        { type: 4, zoom: 0.15, params: [0, 2.0, 0.135, 1.0], slicerEnabled: 1.0, uv: [0.45, 0.55] },
        { type: 5, zoom: 1.5, params: [0, 1.0, 0, 0], slicerEnabled: 1.0, uv: [0.5, 0.5] },
      ];

      for (const c of cases) {
        const camPos: [number, number, number] = [0, 0, -5.0 / c.zoom];
        const oFull = splitOrigin3(camPos, vec3);
        const oSlim = splitOrigin3(camPos, vec3s);
        const idFull = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
        const idSlim = mat3x3s(1, 0, 0, 0, 1, 0, 0, 0, 1);

        const args = (v2: typeof vec2, v3: typeof vec3, v4: typeof vec4, m3: typeof idFull, o: typeof oFull) => [
          v2(...c.uv),
          v2(800, 600),
          c.type,
          o.hi,
          o.lo,
          o.sub,
          1.0 / c.zoom,
          Math.log2(c.zoom),
          m3,
          0.0,
          0,
          v2(0, 0),
          0,
          0.0,
          0,
          8.0,
          14.0,
          1.0,
          80.0,
          250.0,
          0.0005,
          0.0001,
          c.slicerEnabled,
          0.0,
          2,
          v4(...c.params),
          v3(0.7, 0.3, 0.9),
          v3(1.0, 0.8, 0.4),
          ...defaultRcArgs(v3, v4),
        ];

        const fullPx = runFull(...args(vec2, vec3, vec4, idFull, oFull));
        const slimPx = runSlim(...args(vec2s, vec3s, vec4s, idSlim, oSlim));
        for (let ch = 0; ch < 4; ch++) {
          expect(Number.isFinite(slimPx[ch])).toBe(true);
          expect(Math.abs(slimPx[ch] - fullPx[ch])).toBeLessThan(1e-5);
        }
      }
    }, 15000);

    it('compiles renderFractalDf64 with single call site and zero f32 kernels, matching renderFractal(precisionMode=1) within 1e-5 across all 6 fractals', () => {
      expect(wgslDf64Code.trim().startsWith('fn renderFractalDf64(')).toBe(true);
      expect(wgslDf64Code).not.toContain('getMandelbulbF32');
      expect(wgslDf64Code).not.toContain('getFractalDataF32');
      expect((wgslDf64Code.match(/(?<!fn\s+)getFractalDataDf64Ray\s*\(/g) ?? []).length).toBe(1);
      expect((wgslF32Code.match(/(?<!fn\s+)getFractalDataF32Ray\s*\(/g) ?? []).length).toBe(1);

      const { vec2, vec3, vec4, mat3x3, renderFractal: runFull } = shaderF32;
      const {
        vec2: vec2d,
        vec3: vec3d,
        vec4: vec4d,
        mat3x3: mat3x3d,
        df3: df3d,
        getApollonianDf64: getApolDf64,
        renderFractalDf64: runDf64,
      } = shaderSlimDf64;

      const cases: Array<{
        type: number;
        camPos: [number, number, number];
        zoom: number;
        params: [number, number, number, number];
        slicerEnabled: number;
      }> = [
        { type: 0, camPos: [0.1, 0.1, -0.9854886466366202 - 5.0 / 1e6], zoom: 1e6, params: [0, 8.0, 0, 0], slicerEnabled: 0.0 },
        { type: 1, camPos: [-0.7315421429653923, 0.36328085691575723, -0.9434240754588102 - 5.0 / 1e6], zoom: 1e6, params: [0, 3.48, 1.0, 0], slicerEnabled: 0.0 },
        { type: 2, camPos: [0.25, 0.15, -0.5393705870205715 - 5.0 / 1e6], zoom: 1e6, params: [0, 0.1, -0.8, 0.156], slicerEnabled: 1.0 },
        { type: 3, camPos: [1.0, 1.0, 1.0 - 5.0 / 1e6], zoom: 1e6, params: [0, 1.75, 0, 1.0], slicerEnabled: 0.0 },
        { type: 4, camPos: [0.5, 0.3, -3.9623925440362546 - 5.0 / 1e6], zoom: 1e6, params: [0, 2.0, 0.135, 1.0], slicerEnabled: 0.0 },
        { type: 5, camPos: [0.1, 0.23, -0.22825424421460339 - 5.0 / 1e6], zoom: 1e6, params: [0, 1.0, 0, 0], slicerEnabled: 1.0 },
      ];

      for (const c of cases) {
        const oFull = splitOrigin3(c.camPos, vec3);
        const oDf64 = splitOrigin3(c.camPos, vec3d);
        const idFull = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
        const idDf64 = mat3x3d(1, 0, 0, 0, 1, 0, 0, 0, 1);

        const args = (v2: typeof vec2, v3: typeof vec3, v4: typeof vec4, m3: typeof idFull, o: typeof oFull) => [
          v2(0.48, 0.52),
          v2(800, 600),
          c.type,
          o.hi,
          o.lo,
          o.sub,
          1.0 / c.zoom,
          Math.log2(c.zoom),
          m3,
          0.0,
          1,
          v2(0, 0),
          0,
          0.0,
          0,
          12.0,
          24.0,
          1.0,
          80.0,
          200.0,
          0.0005,
          0.0001,
          c.slicerEnabled,
          0.0,
          2,
          v4(...c.params),
          v3(0.7, 0.3, 0.9),
          v3(1.0, 0.8, 0.4),
          ...defaultRcArgs(v3, v4),
        ];

        const fullPx = runFull(...args(vec2, vec3, vec4, idFull, oFull));
        const slimDfPx = runDf64(...args(vec2d, vec3d, vec4d, idDf64, oDf64));
        for (let ch = 0; ch < 4; ch++) {
          expect(Number.isFinite(slimDfPx[ch])).toBe(true);
          expect(Math.abs(slimDfPx[ch] - fullPx[ch])).toBeLessThan(1e-5);
        }
      }

      // Open Apollonian cavities at 1e6x (slicerEnabled = 0) must not false-hit via premature cone exit
      const evalCavity = (cavityPos: [number, number, number]) => {
        const oCavity = splitOrigin3(cavityPos, vec3d);
        const idDf64 = mat3x3d(1, 0, 0, 0, 1, 0, 0, 0, 1);
        return runDf64(
          vec2d(0.48, 0.52),
          vec2d(800, 600),
          5,
          oCavity.hi,
          oCavity.lo,
          oCavity.sub,
          1.0 / 1e6,
          Math.log2(1e6),
          idDf64,
          0.0,
          1,
          vec2d(0, 0),
          0,
          0.0,
          0,
          12.0,
          24.0,
          1.0,
          80.0,
          200.0,
          0.0005,
          0.0001,
          0.0,
          0.0,
          2,
          vec4d(0, 1.0, 0, 0),
          vec3d(0.7, 0.3, 0.9),
          vec3d(1.0, 0.8, 0.4),
          ...defaultRcArgs(vec3d, vec4d)
        );
      };
      for (const cavityPos of [
        [0.5, 0.5, 0.5] as [number, number, number],
        [0.35, 0.35, 0.35] as [number, number, number],
        [0.25, 0.6, 0.25] as [number, number, number],
      ]) {
        const px = evalCavity(cavityPos);
        expect(px[3]).toBe(1.0);
        // Without minLip=0.45 punch-through, [0.35, 0.35, 0.35] resolves a deep background lattice wall (~7.66e6) attenuated by fog to ~1e-5
        expect(Math.max(px[0], px[1], px[2])).toBeLessThan(1e-4);
        const ptCavity = df3d(vec3d(...cavityPos), vec3d(0, 0, 0));
        const deNoCone = getApolDf64(ptCavity, 1.0, 0.0, 0.0, 24.0, Math.log2(1e6), 0.0, 8.0, 0.0);
        const deWithCone = getApolDf64(ptCavity, 1.0, 0.0, 0.0, 24.0, Math.log2(1e6), 50.0, 8.0, 0.0);
        expect(deWithCone.x).toBeGreaterThan(5e4);
        expect(deWithCone.x).toBe(deNoCone.x);
      }
    }, 15000);

    it('supports hollow-shell interior diving, Halton jitter, and stochastic 1-tap IGN AO samples', () => {
      // Hollow-shell dive inside Mandelbulb at camPos = [0, 0, -0.5]
      const interiorHit = renderPixel({
        type: 0,
        zoom: 20.0,
        camPos: [0, 0, -0.5],
        params: [0, 8.0, 0, 0],
        iters: [8, 10],
        useF32: true,
      });
      expect(interiorHit.w).toBe(1.0);
      expect(interiorHit.x + interiorHit.y + interiorHit.z).toBeGreaterThan(0.05);

      // Halton jitter + 1-tap stochastic IGN AO across sample indices
      for (const idx of [0, 1, 5]) {
        const px = renderPixel({
          uv: [0.48, 0.52],
          type: 0,
          zoom: 1.2,
          jitter: idx === 0 ? [0, 0] : [0.25, -0.1667],
          sampleIndex: idx,
          params: [0, 8.0, 0, 0],
          useF32: true,
        });
        expect(px.w).toBe(1.0);
        expect(px.x + px.y + px.z).toBeGreaterThan(0.05);
        expect(px.every((c: number, idx: number) => Number.isFinite(c) && c >= 0 && (idx === 3 ? c <= 1 : c <= 4))).toBe(true);
      }
    });

    it('evaluates polar-safe getMandelbulbF32 at south pole (z = -1.1086) for integer and fractional powers without acos collapse', () => {
      const { vec3, getMandelbulbF32, getMandelbulbDf64, df3 } = shaderF32;
      const zPole = Math.fround(-1.1086);

      // Exact polar axis rho = 0 remains finite
      const atZero = getMandelbulbF32(vec3(0, 0, zPole), 8.0, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0);
      expect(Number.isFinite(atZero.x)).toBe(true);

      for (const power of [8.0, 7.3]) {
        const f32Dists: number[] = [];
        for (const rho of [1e-5, 5e-5, 2e-4, 5e-4]) {
          const rx = Math.fround(rho);
          const f32Res = getMandelbulbF32(vec3(rx, 0, zPole), power, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0);
          const df64Res = getMandelbulbDf64(
            df3(vec3(rx, 0, zPole), vec3(0, 0, 0)),
            power,
            0.0,
            0.0,
            10.0,
            0.0,
            0.0,
            0.0,
            0.0
          );
          expect(Number.isFinite(f32Res.x)).toBe(true);
          expect(Math.abs(f32Res.x - df64Res.x)).toBeLessThan(1e-5);
          f32Dists.push(f32Res.x);
        }
        // Without acos(z/r) pole clamping, DE varies smoothly between rho = 1e-5 and rho = 5e-4
        expect(Math.abs(f32Dists[0] - f32Dists[3])).toBeGreaterThan(1e-7);
      }
    });

    it('applies deterministic < 0.38 near-lens clip without stochastic sample stippling and renders df64 interactive Mandelbulb silhouettes cleanly', () => {
      const luma = (px: { x: number; y: number; z: number }) => px.x + px.y + px.z;

      // At totalDist ~ 0.64 (> 0.38), unsliced geometry is deterministic across samples 0..3 when AO settles separately (zero particle-cloud flicker)
      const steadySamples = [0, 1, 2, 3].map((s) =>
        luma(
          renderPixel({
            uv: [0.491, 0.511],
            type: 0,
            zoom: 2.0,
            camPos: [0, 0, -1.4],
            sampleIndex: s,
            settleTime: 0.0,
            jitter: [0, 0],
            params: [0, 8.0, 0, 0],
            iters: [8, 10],
            slicerEnabled: 0,
            useF32: true,
          })
        )
      );
      expect(Math.min(...steadySamples)).toBeGreaterThan(0.05);
      expect(Math.max(...steadySamples) - Math.min(...steadySamples)).toBeLessThan(1e-5);

      // Inside < 0.38 near-clip window (camPos = [0,0,-1.18] at zoom=2.0 -> front crust at dist ~ 0.16): unsliced passes through, sliced stays opaque
      const unslicedNear = renderPixel({
        uv: [0.5, 0.5],
        type: 0,
        zoom: 2.0,
        camPos: [0, 0, -1.18],
        sampleIndex: 0,
        jitter: [0, 0],
        params: [0, 8.0, 0, 0],
        iters: [8, 10],
        slicerEnabled: 0,
        useF32: true,
      });
      const slicedNear = renderPixel({
        uv: [0.5, 0.5],
        type: 0,
        zoom: 2.0,
        camPos: [0, 0, -1.18],
        sampleIndex: 0,
        jitter: [0, 0],
        params: [0, 8.0, 0, 0],
        iters: [8, 10],
        slicerEnabled: 1,
        useF32: true,
      });
      expect(luma(slicedNear)).toBeGreaterThan(0.05);
      expect(luma(unslicedNear)).not.toBeCloseTo(luma(slicedNear), 2);

      // Tiny step budget where near-clip skips leave stepCount == 0 returns finite background cleanly
      const exhausted = renderPixel({
        uv: [0.5, 0.5],
        type: 0,
        zoom: 2.0,
        camPos: [0, 0, -1.25],
        sampleIndex: 0,
        jitter: [0, 0],
        params: [0, 8.0, 0, 0],
        iters: [8, 10],
        steps: [2, 2],
        slicerEnabled: 0,
        useF32: true,
      });
      expect(exhausted.w).toBe(1.0);
      expect(exhausted.every((c: number, idx: number) => Number.isFinite(c) && c >= 0 && (idx === 3 ? c <= 1 : c <= 4))).toBe(true);

      // Interactive df64 Mandelbulb spire at zoom=5000 (interacting=1, settleTime=0) resolves crisp surfaces with expanded 96-step budget
      const df64Interactive = renderPixel({
        uv: [0.5, 0.5],
        type: 0,
        zoom: 5000,
        camPos: [0.0001, 0.00005, -1.1091],
        precisionMode: 1,
        interacting: 1,
        settleTime: 0,
        params: [0, 8.0, 0, 0],
        iters: [8, 10],
        steps: [120, 320],
        slicerEnabled: 0,
        useF32: true,
      });
      expect(df64Interactive.w).toBe(1.0);
      expect(luma(df64Interactive)).toBeGreaterThan(0.05);

      // Zero resolution 0x0 guard and extreme parameter hardening across f32 & df64 entrypoints
      const { vec2: v2z, vec3: v3z, vec4: v4z, mat3x3: m3z, renderFractalF32: runF32 } = shaderSlimF32;
      const oZ = splitOrigin3([0, 0, -5], v3z);
      const zeroRes = runF32(
        v2z(0.5, 0.5),
        v2z(0, 0),
        0,
        oZ.hi,
        oZ.lo,
        oZ.sub,
        1.0,
        0.0,
        m3z(1, 0, 0, 0, 1, 0, 0, 0, 1),
        0.0,
        0,
        v2z(0, 0),
        0,
        0.0,
        0,
        8.0,
        10.0,
        1.0,
        64.0,
        128.0,
        0.001,
        0.0002,
        0.0,
        0.0,
        2,
        v4z(0, 500.0, 0.5, 0.1),
        v3z(0.5, 0.5, 0.5),
        v3z(1, 1, 1),
        ...defaultRcArgs(v3z, v4z)
      );
      expect(zeroRes.every((c: number) => Number.isFinite(c))).toBe(true);

      const {
        vec2: v2d,
        vec3: v3d,
        vec4: v4d,
        mat3x3: m3d,
        renderFractalDf64: runDf64,
      } = shaderSlimDf64;
      for (const [type, prm] of [
        [0, [0, 500.0, 0, 0] as [number, number, number, number]],
        [4, [0, -2.0, 0.8, 0.2] as [number, number, number, number]],
        [5, [0, 0.0, 0, 0] as [number, number, number, number]],
      ] as const) {
        const oD = splitOrigin3([0.1, 0.1, -3.0], v3d);
        const pxD = runDf64(
          v2d(0.5, 0.5),
          v2d(400, 300),
          type,
          oD.hi,
          oD.lo,
          oD.sub,
          1.0 / 4096,
          12.0,
          m3d(1, 0, 0, 0, 1, 0, 0, 0, 1),
          0.0,
          1,
          v2d(0, 0),
          0,
          0.0,
          0,
          8.0,
          10.0,
          1.0,
          64.0,
          128.0,
          0.001,
          0.0002,
          0.0,
          0.0,
          2,
          v4d(...prm),
          v3d(0.5, 0.5, 0.5),
          v3d(1, 1, 1),
          ...defaultRcArgs(v3d, v4d)
        );
        expect(pxD.every((c: number, idx: number) => Number.isFinite(c) && c >= 0 && (idx === 3 ? c <= 1 : c <= 4))).toBe(true);
      }
    });

    it('resolves Sierpinski interactive df64 & 1e12x settled, deep sliced Apollonian fog, interactive 1e10x Mandelbox, low-power Mandelbulb no-tunneling, unified near-origin Mandelbulb deriv, and Julia pLen>2 lower clamp', () => {
      const luma = (px: { x: number; y: number; z: number }) => px.x + px.y + px.z;

      // 1. Sierpinski df64 interactive (z=3000) and settled 1e12x hit cleanly without coneRatio/df64MinConeWorld blackout
      const sierpInt3k = renderPixel({
        uv: [0.5, 0.5],
        type: 3,
        zoom: 3000,
        camPos: [1.0, 1.0, 1.0 - 5.0 / 3000],
        precisionMode: 1,
        interacting: 1,
        settleTime: 0,
        params: [0, 1.75, 0, 1.0],
        iters: [12, 20],
        steps: [60, 400],
        useF32: true,
      });
      expect(luma(sierpInt3k)).toBeGreaterThan(0.05);

      const sierpInt1e9 = renderPixel({
        uv: [0.5, 0.5],
        type: 3,
        zoom: 1e9,
        camPos: [1.0, 1.0, 1.0 - 5.0 / 1e9],
        precisionMode: 1,
        interacting: 1,
        settleTime: 0,
        params: [0, 1.75, 0, 1.0],
        iters: [12, 20],
        steps: [60, 400],
        useF32: true,
      });
      expect(luma(sierpInt1e9)).toBeGreaterThan(0.05);

      const sierpSet1e12 = renderPixel({
        uv: [0.5, 0.5],
        type: 3,
        zoom: 1e12,
        camPos: [1.0, 1.0, 1.0 - 5.0 / 1e12],
        precisionMode: 1,
        interacting: 0,
        settleTime: 1,
        params: [0, 1.75, 0, 1.0],
        iters: [12, 20],
        steps: [60, 400],
        useF32: true,
      });
      expect(luma(sierpSet1e12)).toBeGreaterThan(0.05);

      // 2. Sliced Apollonian at 1e10x and 1e12x remains lit (fog scales continuously past log2Zoom=20)
      for (const zApol of [1e10, 1e12]) {
        const apolSliced = renderPixel({
          uv: [0.5, 0.5],
          type: 5,
          zoom: zApol,
          camPos: [0.1, 0.23, -0.22825424421460339 - 5.0 / zApol],
          precisionMode: 1,
          settleTime: 1,
          slicerEnabled: 1,
          params: [0, 1.0, 0, 0],
          iters: [8, 14],
          steps: [60, 300],
          useF32: true,
        });
        expect(luma(apolSliced)).toBeGreaterThan(0.05);
      }

      // 3. Interactive df64 Mandelbox at 1e10x resolves cleanly (maxIterCap scales with uniformLog2Zoom)
      const mboxInt1e10 = renderPixel({
        uv: [0.5, 0.5],
        type: 4,
        zoom: 1e10,
        camPos: [0.5, 0.3, -3.9623925440362546 - 5.0 / 1e10],
        precisionMode: 1,
        interacting: 1,
        settleTime: 0,
        params: [0, 2.0, 0.135, 1.0],
        iters: [24, 36],
        steps: [100, 600],
        useF32: true,
      });
      expect(luma(mboxInt1e10)).toBeGreaterThan(0.05);

      // 3b. Interactive df64 Julia at 1.6e8x resolves 262-iter spiral valleys on Z=0 slice without solid blobbing
      const juliaValleyX = -0.18003887176513672;
      const juliaValleyY = -0.3049606323242187;
      const { vec3: v3J, vec4: v4J, getFractalData: getDataDual } = shaderF32;
      const oVal = splitOrigin3([juliaValleyX, juliaValleyY, 0.0], v3J);
      const jOld200 = getDataDual(
        oVal.hi,
        oVal.lo,
        oVal.sub,
        v3J(0, 0, 0),
        2,
        v4J(0, 0.1, -0.8, 0.156),
        200.0,
        0.0,
        0.0,
        0.0,
        0.0,
        2,
        Math.log2(1.6e8),
        0.0,
        1
      );
      const jNewInt = getDataDual(
        oVal.hi,
        oVal.lo,
        oVal.sub,
        v3J(0, 0, 0),
        2,
        v4J(0, 0.1, -0.8, 0.156),
        Math.min(560.0, Math.max(280.0, 192.0 + Math.log2(1.6e8) * 10.0)),
        0.0,
        0.0,
        0.0,
        0.0,
        2,
        Math.log2(1.6e8),
        0.0,
        1
      );
      // Old 200-iter cap falsely marks this valley solid (<= 0); zoom-scaled 1.6e8x interactive cap escapes (> 0).
      expect(jOld200.x).toBeLessThanOrEqual(0.0);
      expect(jNewInt.x).toBeGreaterThan(0.0);

      const juliaValleyInt = renderPixel({
        uv: [0.5, 0.5],
        type: 2,
        zoom: 1.6e8,
        camPos: [juliaValleyX, juliaValleyY, -5.0 / 1.6e8],
        precisionMode: 1,
        interacting: 1,
        settleTime: 0,
        slicerEnabled: 1,
        slicerAxis: 2,
        slicerOffset: 0,
        params: [0, 0.1, -0.8, 0.156],
        iters: [144, 152],
        steps: [96, 320],
        useF32: true,
      });
      expect(luma(juliaValleyInt)).toBeGreaterThan(0.05);

      // 3c. Reproduces shared-URL (2.58e5x) and 3.3e7x spiral-valley interactive Tier-4 collapse & verifies fix
      const urlFocusDist = 0.00001938187364176913;
      const urlZoom = 5.0 / urlFocusDist;
      const urlLog2Zoom = Math.log2(urlZoom);
      const urlPos: [number, number, number] = [
        0.00991389860370882,
        -0.24787693713191994,
        -0.00001188001280718249,
      ];
      const oUrlCenter = splitOrigin3([urlPos[0], urlPos[1], 0.0], v3J);
      const jUrlOldT4 = getDataDual(
        oUrlCenter.hi, oUrlCenter.lo, oUrlCenter.sub, v3J(0, 0, 0),
        2, v4J(0, 0.1, -0.8, 0.156), 64.0 + 18.69 * 10.0,
        0.0, 0.0, 0.0, 0.0, 2, urlLog2Zoom, 0.0, 1
      );
      const jUrlOldCap = getDataDual(
        oUrlCenter.hi, oUrlCenter.lo, oUrlCenter.sub, v3J(0, 0, 0),
        2, v4J(0, 0.1, -0.8, 0.156), Math.min(500.0, Math.max(200.0, 96.0 + urlLog2Zoom * 10.0)),
        0.0, 0.0, 0.0, 0.0, 2, urlLog2Zoom, 0.0, 1
      );
      const urlNewCap = Math.min(560.0, Math.max(280.0, 192.0 + urlLog2Zoom * 10.0));
      const jUrlNewT4 = getDataDual(
        oUrlCenter.hi, oUrlCenter.lo, oUrlCenter.sub, v3J(0, 0, 0),
        2, v4J(0, 0.1, -0.8, 0.156), Math.min(urlNewCap, 144.0 + 18.69 * 10.0),
        0.0, 0.0, 0.0, 0.0, 2, urlLog2Zoom, 0.0, 1
      );
      expect(jUrlOldT4.x).toBeLessThanOrEqual(0.0);
      expect(jUrlOldCap.x).toBeLessThanOrEqual(0.0);
      expect(jUrlNewT4.x).toBeGreaterThan(0.0);

      const peak33Zoom = 3.3e7;
      const peak33Log2 = Math.log2(peak33Zoom);
      const oPeak33 = splitOrigin3([0.009915067166324475, -0.24788019581353177, 0.0], v3J);
      const jPeak33OldT4 = getDataDual(
        oPeak33.hi, oPeak33.lo, oPeak33.sub, v3J(0, 0, 0),
        2, v4J(0, 0.1, -0.8, 0.156), 64.0 + peak33Log2 * 10.0,
        0.0, 0.0, 0.0, 0.0, 2, peak33Log2, 0.0, 1
      );
      const jPeak33OldCap = getDataDual(
        oPeak33.hi, oPeak33.lo, oPeak33.sub, v3J(0, 0, 0),
        2, v4J(0, 0.1, -0.8, 0.156), Math.min(500.0, Math.max(200.0, 96.0 + peak33Log2 * 10.0)),
        0.0, 0.0, 0.0, 0.0, 2, peak33Log2, 0.0, 1
      );
      const peak33NewCap = Math.min(560.0, Math.max(280.0, 192.0 + peak33Log2 * 10.0));
      const jPeak33NewT4 = getDataDual(
        oPeak33.hi, oPeak33.lo, oPeak33.sub, v3J(0, 0, 0),
        2, v4J(0, 0.1, -0.8, 0.156), Math.min(peak33NewCap, 144.0 + peak33Log2 * 10.0),
        0.0, 0.0, 0.0, 0.0, 2, peak33Log2, 0.0, 1
      );
      expect(jPeak33OldT4.x).toBeLessThanOrEqual(0.0);
      expect(jPeak33OldCap.x).toBeLessThanOrEqual(0.0);
      expect(jPeak33NewT4.x).toBeGreaterThan(0.0);

      // Exact shared URL rendered under worst-case interactive Tier-4 (144 iters / 56 steps / 0.0006 eps) retains genuine 3D shading variation
      const { vec2: v2Url, vec3: v3Url, vec4: v4Url, mat3x3: m3Url, renderFractalDf64: runUrlDf64 } = shaderSlimDf64;
      const oUrlCam = splitOrigin3(urlPos, v3Url);
      const qx = 0.0026645438248193002;
      const qy = 0.010299690039161332;
      const qz = -0.0000274455287349367;
      const qw = 0.9999434063176004;
      const rotUrl = m3Url(
        1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy),
        2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx),
        2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)
      );
      const urlSampleLumas = ([[0.35, 0.45], [0.5, 0.5], [0.65, 0.55], [0.42, 0.62]] as const).map(([ux, uy]) =>
        luma(
          runUrlDf64(
            v2Url(ux, uy),
            v2Url(412, 915),
            2,
            oUrlCam.hi,
            oUrlCam.lo,
            oUrlCam.sub,
            urlFocusDist / 5.0,
            urlLog2Zoom,
            rotUrl,
            0.0,
            1,
            v2Url(0, 0),
            0,
            1.0,
            1,
            144.0,
            152.0,
            0.0,
            56.0,
            320.0,
            0.0006,
            0.00005,
            1.0,
            0.0,
            2,
            v4Url(1.5, 0.1, -0.8, 0.156),
            v3Url(0.76, 0.48, 0.88),
            v3Url(0.11, 0.05, 0.13),
            ...defaultRcArgs(v3Url, v4Url)
          )
        )
      );
      expect(Math.max(...urlSampleLumas) - Math.min(...urlSampleLumas)).toBeGreaterThan(0.05);

      // 4. Low-power Mandelbulb (p=1.5, morph=1.0) does not tunnel through outer shell from zoom=0.6
      const mbLowPow = renderPixel({
        uv: [0.5, 0.5],
        type: 0,
        zoom: 0.6,
        camPos: [0, 0, -5.0 / 0.6],
        precisionMode: 0,
        settleTime: 1,
        params: [0, 1.5, 0, 1.0],
        iters: [8, 10],
        steps: [120, 800],
        useF32: true,
      });
      expect(luma(mbLowPow)).toBeGreaterThan(0.05);

      // 5. Unified Mandelbulb near-origin (< 1e-18) derivative parity between f32 & df64 at r=1e-12
      const { vec3: v3f, df3: df3f, getMandelbulbF32, getMandelbulbDf64, hubbardDouadyDist } = shaderF32;
      const mbNearF32 = getMandelbulbF32(v3f(1e-12, 0, 0), 1.5, 0, 0.25, 2.0, 0.0, 0.0, 256.0);
      const oNear = splitOrigin3([1e-12, 0, 0], v3f);
      const mbNearDf64 = getMandelbulbDf64(df3f(oNear.hi, oNear.lo), 1.5, 0, 0.25, 2.0, 0.0, 0.0, 256.0, 0.0);
      expect(Math.abs(mbNearF32.x - mbNearDf64.x)).toBeLessThan(1e-4);

      // 6. hubbardDouadyDist clamps Julia negative distances at -2.0 * zoomScale even when pLen > 2.0
      expect(hubbardDouadyDist(0.25, 0.0, 1e-10, 0.0, 3.0, 0.0, 0.5, 0.2, 2.0, 1.8, 0)).toBeGreaterThanOrEqual(-2.0 - 1e-5);

      // 7. Single-pass linear HDR emission: key-lit white surface exceeds old 0.84 double-ACES ceiling while staying <= 4.0
      const { vec2: v2h, vec3: v3h, vec4: v4h, mat3x3: m3h, renderFractalF32: runHdr } = shaderSlimF32;
      const oHdr = splitOrigin3([0, 0, -5.0 / 4.5], v3h);
      const hdrPx = runHdr(
        v2h(0.35, 0.55),
        v2h(800, 600),
        4,
        oHdr.hi,
        oHdr.lo,
        oHdr.sub,
        1.0 / 4.5,
        Math.log2(4.5),
        m3h(1, 0, 0, 0, 1, 0, 0, 0, 1),
        0.0,
        0,
        v2h(0, 0),
        0,
        0.0,
        0,
        24.0,
        36.0,
        1.0,
        100.0,
        600.0,
        0.0005,
        0.0001,
        0.0,
        0.0,
        2,
        v4h(0, 2.0, 0.135, 1.0),
        v3h(1.0, 1.0, 1.0),
        v3h(1.0, 1.0, 1.0),
        ...defaultRcArgs(v3h, v4h)
      );
      expect(Math.max(hdrPx.x, hdrPx.y, hdrPx.z)).toBeGreaterThan(0.85);
      expect(Math.max(hdrPx.x, hdrPx.y, hdrPx.z)).toBeLessThanOrEqual(4.0);
      expect(hdrPx.w).toBe(1.0);
    }, 15000);

    it('uses portable bitwise-split dfTwoProd/dfTwoSqr with zero fma() reliance and keeps Mandelbulb -Z spire smooth across 4.1e7x f32 ULP boundaries', () => {
      // W3C WGSL allows fma(a, b, -p) to double-round to 0.0 on mobile Vulkan GPUs (Adreno/Mali).
      // Verify df64 kernels contain zero fma() calls and remain bit-exact via & 0xfffff000u splitting.
      expect(wgslCode).not.toMatch(/\bfma\s*\(/);
      expect(wgslDf64Code).not.toMatch(/\bfma\s*\(/);

      const { dfTwoProd, dfTwoSqr, df3: df3f, vec3: v3f, getMandelbulbDf64 } = shaderF32;
      const samples = [
        Math.fround(1.0 + Math.pow(2, -23)),
        Math.fround(2.0 - Math.pow(2, -23)),
        Math.fround(-1.104089513673785),
        Math.fround(3.48),
        Math.fround(1e15),
        Math.fround(-1e-12),
      ];
      for (const a of samples) {
        const sq = dfTwoSqr(a, 0.0);
        expect(sq.x + sq.y).toBe(a * a);
        for (const b of samples) {
          if (!Number.isFinite(Math.fround(a * b))) continue;
          const pr = dfTwoProd(a, b, 0.0);
          expect(pr.x + pr.y).toBe(a * b);
        }
      }

      // Sweep across an f32 ULP boundary (2^-23 ~ 1.192e-7) at the Mandelbulb -Z spire tip at 4.1e7x
      const zTip = -1.104089513673785;
      const zoom = 4.1e7;
      const log2Zoom = Math.log2(zoom);
      for (const dz of [-1.2e-7, -6.0e-8, -2.0e-8, -5.0e-9]) {
        const pt: [number, number, number] = [2.5e-8, -1.5e-8, zTip + dz];
        const o = splitOrigin3(pt, v3f);
        const dfRes = getMandelbulbDf64(df3f(o.hi, o.lo), 8.0, 0.0, 0.0, 23.0, log2Zoom, 0.0, 96.0, 0.0);
        const cpuRef = evalFractalDE64(0, pt, { param1: 8.0, param2: 0.0, param3: 0.0 }, 23.0) * zoom;
        expect(Number.isFinite(dfRes.x)).toBe(true);
        expect(Math.abs(dfRes.x - cpuRef)).toBeLessThan(Math.max(1e-4, Math.abs(cpuRef) * 1e-4));
      }

      // Opt-in hardware-FMA DF64 kernel uses fma() directly in dfTwoProd/dfTwoSqr, caches the node,
      // and preserves exact product residuals + Mandelbulb 4.1e7x spire parity in f32Mode.
      expect(getRenderFractalDf64(false)).toBe(renderFractalDf64);
      const df64FmaNode = getRenderFractalDf64(true);
      expect(getRenderFractalDf64(true)).toBe(df64FmaNode);
      expect(wgslDf64FmaCode).toMatch(/\bfma\s*\(/);
      expect(wgslDf64FmaCode).not.toContain('dfSplit(');
      const modFma = shaderDf64Fma;
      for (const a of samples) {
        const sq = modFma.dfTwoSqr(a, 0.0);
        expect(sq.x + sq.y).toBe(a * a);
        for (const b of samples) {
          if (!Number.isFinite(Math.fround(a * b))) continue;
          const pr = modFma.dfTwoProd(a, b, 0.0);
          expect(pr.x + pr.y).toBe(a * b);
        }
      }
      const oSpireFma = splitOrigin3([2.5e-8, -1.5e-8, zTip - 2.0e-8], modFma.vec3);
      const dfFmaRes = modFma.getMandelbulbDf64(
        modFma.df3(oSpireFma.hi, oSpireFma.lo),
        8.0,
        0.0,
        0.0,
        23.0,
        log2Zoom,
        0.0,
        96.0,
        0.0,
      );
      const cpuSpireRef =
        evalFractalDE64(0, [2.5e-8, -1.5e-8, zTip - 2.0e-8], { param1: 8.0, param2: 0.0, param3: 0.0 }, 23.0) * zoom;
      expect(Math.abs(dfFmaRes.x - cpuSpireRef)).toBeLessThan(Math.max(1e-4, Math.abs(cpuSpireRef) * 1e-4));
    });

    it('keeps Julia degraded interactive swirl open and modulates step-exhaustion halo with effectiveSettle', () => {
      const { vec2, vec3, vec4, mat3x3, getFractalData, renderFractal: runShader } = shaderF32;
      const juliaCfg = FRACTAL_CONFIGS['2'];
      const juliaParams = vec4(
        0,
        juliaCfg.parameters.param1,
        juliaCfg.parameters.param2,
        juliaCfg.parameters.param3
      );

      // 1. Even at minInteractiveIterations (88) and maxInteractiveEpsilon (0.00045), Julia swirl cross-section remains <15% solid
      const zoom = 6.0;
      const log2Zoom = Math.log2(zoom);
      const iterFloat = juliaCfg.minInteractiveIterations + log2Zoom * 10.0;
      const coneWorld = juliaCfg.maxInteractiveEpsilon * 5.0;
      const gridN = 25;
      let solidCount = 0;
      for (let iy = 0; iy < gridN; iy++) {
        for (let ix = 0; ix < gridN; ix++) {
          const x = -0.35 + (0.7 * ix) / (gridN - 1);
          const y = -0.35 + (0.7 * iy) / (gridN - 1);
          const data = getFractalData(
            vec3(x, y, 0.001),
            vec3(0, 0, 0),
            vec3(0, 0, 0),
            vec3(0, 0, 0),
            2,
            juliaParams,
            iterFloat,
            coneWorld,
            0.0,
            0.0,
            0.0,
            2,
            log2Zoom,
            0.0,
            0
          );
          if (data.x <= 0.0) solidCount++;
        }
      }
      expect(solidCount / (gridN * gridN)).toBeLessThan(0.15);

      // 2. Step-starved ray falling between 5x and 12x threshold rejects interactive exhaustion plug while preserving settled 12x closure
      const idMat = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
      const pxInter = runShader(
        vec2(0.5, 0.5),
        vec2(800, 600),
        0,
        vec3(0, 0, -5.0),
        vec3(0, 0, 0),
        vec3(0, 0, 0),
        1.0,
        0.0,
        idMat,
        0.0,
        0,
        vec2(0, 0),
        0,
        1.0,
        0,
        8.0,
        8.0,
        0.0,
        6,
        6,
        0.001,
        0.001,
        0.0,
        0.0,
        2,
        vec4(0, 8.0, 0.0, 0.0),
        vec3(0.8, 0.6, 0.5),
        vec3(0.7, 0.4, 0.2),
        ...defaultRcArgs(vec3, vec4)
      );
      const pxSettled = runShader(
        vec2(0.5, 0.5),
        vec2(800, 600),
        0,
        vec3(0, 0, -5.0),
        vec3(0, 0, 0),
        vec3(0, 0, 0),
        1.0,
        0.0,
        idMat,
        0.0,
        0,
        vec2(0, 0),
        0,
        0.0,
        0,
        8.0,
        8.0,
        1.0,
        6,
        6,
        0.001,
        0.001,
        0.0,
        0.0,
        2,
        vec4(0, 8.0, 0.0, 0.0),
        vec3(0.8, 0.6, 0.5),
        vec3(0.7, 0.4, 0.2),
        ...defaultRcArgs(vec3, vec4)
      );
      expect(pxInter.x + pxInter.y + pxInter.z).toBe(0);
      expect(pxSettled.x + pxSettled.y + pxSettled.z).toBeGreaterThan(0.05);
    });

    it('renders unclipped Mandelbox at 0.04x, sharp df64 Julia spirals with radius>2 kEscape gate, Apollonian period-2 parity, and Slicer Plane Ray-Skip', () => {
      const {
        vec2,
        vec3,
        vec4,
        df3,
        mat3x3,
        getMandelboxF32,
        getMandelboxDf64,
        getJuliaF32,
        getJuliaDf64,
        getApollonianF32,
        getApollonianDf64,
        renderFractal: runFull,
      } = shaderF32;
      const {
        vec2: vec2f,
        vec3: vec3f,
        vec4: vec4f,
        mat3x3: mat3x3f,
        renderFractalF32: runF32,
      } = shaderSlimF32;
      const {
        vec2: vec2d,
        vec3: vec3d,
        vec4: vec4d,
        mat3x3: mat3x3d,
        renderFractalDf64: runDf64,
      } = shaderSlimDf64;

      // 1. Mandelbox 0.04x (|p|=125..150 > 100) and extreme far |p|=20000: zero overshoot
      const farBoxF32 = getMandelboxF32(vec3(0, 0, -125.0), 2.0, 0.135, 1.0, 36.0, 0.0, 0.0, 96.0);
      const farBoxDf = getMandelboxDf64(df3(vec3(0, 0, -125.0), vec3(0, 0, 0)), 2.0, 0.135, 1.0, 36.0, 0.0, 0.0, 48.0, 0.0);
      expect(farBoxF32.x).toBeCloseTo(105.0, 0);
      expect(farBoxDf.x).toBeCloseTo(105.0, 0);
      const ultraFarF32 = getMandelboxF32(vec3(0, 0, -20000.0), 2.0, 0.135, 1.0, 36.0, 0.0, 0.0, 96.0);
      const ultraFarDf = getMandelboxDf64(df3(vec3(0, 0, -20000.0), vec3(0, 0, 0)), 2.0, 0.135, 1.0, 36.0, 0.0, 0.0, 48.0, 0.0);
      expect(ultraFarF32.x).toBeCloseTo(19980.0, 0);
      expect(ultraFarDf.x).toBeCloseTo(19980.0, 0);

      // Render Mandelbox at 0.04x with default rotation (0.2, 0.4, 0): both left and right cube halves render
      const cx = Math.cos(0.2), sx = Math.sin(0.2), cy = Math.cos(0.4), sy = Math.sin(0.4);
      const boxRot = mat3x3(cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy);
      const zoomBox = 0.04;
      const wsBox = 1.0 / zoomBox;
      const oBox = splitOrigin3([-sy * 5.0 * wsBox, sx * cy * 5.0 * wsBox, -cx * cy * 5.0 * wsBox], vec3);
      let leftLit = 0;
      let rightLit = 0;
      for (let ix = 0; ix < 11; ix++) {
        const u = 0.34 + (ix / 10) * 0.32;
        const px = runFull(
          vec2(u, 0.5),
          vec2(800, 600),
          4,
          oBox.hi,
          oBox.lo,
          oBox.sub,
          wsBox,
          Math.log2(zoomBox),
          boxRot,
          0.0,
          0,
          vec2(0, 0),
          0,
          0.0,
          0,
          24,
          36,
          1.0,
          100,
          600,
          0.0005,
          0.0001,
          0.0,
          0.0,
          2,
          vec4(0, 2.0, 0.135, 1.0),
          vec3(0.89, 0.82, 0.9),
          vec3(0.85, 0.53, 0.78),
          ...defaultRcArgs(vec3, vec4)
        );
        if (px.x + px.y + px.z > 0.02) {
          if (ix < 5) leftLit++;
          if (ix > 5) rightLit++;
        }
      }
      expect(leftLit).toBeGreaterThanOrEqual(2);
      expect(rightLit).toBeGreaterThanOrEqual(2);

      // 2. Julia close-up (5000x): df64 matches CPU evalFractalDE64 and f32 within 1e-4, with kEscape gated on radius > 2
      const juliaPt: [number, number, number] = [-1.01, -0.09, 0.0];
      const l2J5k = Math.log2(5000);
      const jDf = getJuliaDf64(df3(vec3(...juliaPt), vec3(0, 0, 0)), vec3(-0.8, 0.156, 0.1), 130.0, l2J5k, 0.0001 * 5.0, 96.0, 0.0);
      const jF32 = getJuliaF32(vec3(...juliaPt), vec3(-0.8, 0.156, 0.1), 130.0, l2J5k, 0.0001 * 5.0, 256.0);
      const jCpu = evalFractalDE64(2, juliaPt, { param1: 0.1, param2: -0.8, param3: 0.156 }, 130.0) * 5000;
      expect(Math.abs(jDf.x - jCpu)).toBeLessThan(Math.max(1e-4, Math.abs(jCpu) * 1e-4));
      expect(Math.abs(jF32.x - jCpu)).toBeLessThan(Math.max(1e-3, Math.abs(jCpu) * 1e-3));
      // Orbit stuck inside |z|<=2 (0,0,0) with tiny zoom & huge coneWorld must NOT trigger kEscape early exit
      const jInner = getJuliaDf64(df3(vec3(0.01, 0.02, 0.0), vec3(0, 0, 0)), vec3(0.0, 0.0, 0.0), 40.0, 0.0, 100.0, 0.1, 0.0);
      expect(jInner.x).toBeLessThan(0.0);

      // 3. Apollonian df64 (period-2 exact exit + power-of-2 shifts + df3DotSelf) matches CPU f64 across scales & fractional iter
      const l2Apol = Math.log2(55000);
      for (const [pt, sc, tw, sh, it] of [
        [[0.123, 0.234, 0.0], 1.0, 0.0, 0.0, 26.0],
        [[0.123, 0.234, 0.0], 1.35, 0.0, 0.0, 26.4],
        [[0.716, -1.021, 0.523], 1.35, 0.0, 0.0, 18.0],
        [[0.123, 0.234, 0.05], 1.0, 0.4, 0.3, 22.0],
      ] as Array<[[number, number, number], number, number, number, number]>) {
        const refD = evalFractalDE64(5, pt, { param1: sc, param2: tw, param3: sh }, it) * 55000;
        const wgDf = getApollonianDf64(df3(vec3(...pt), vec3(0, 0, 0)), sc, tw, sh, it, l2Apol, 0.0, 8.0, 0.0);
        const wgF32 = getApollonianF32(vec3(...pt), sc, tw, sh, it, l2Apol, 0.0, 16.0);
        expect(Math.abs(wgDf.x - refD)).toBeLessThan(Math.max(1e-4, Math.abs(refD) * 1e-4));
        expect(Math.abs(wgF32.x - refD)).toBeLessThan(Math.max(1e-2, Math.abs(refD) * 1e-2));
      }

      // 4. Slicer Plane Ray-Skip works identically across renderFractal, renderFractalF32, and renderFractalDf64 (1x and 1e12x)
      const idMat = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
      const idMatF = mat3x3f(1, 0, 0, 0, 1, 0, 0, 0, 1);
      const idMatD = mat3x3d(1, 0, 0, 0, 1, 0, 0, 0, 1);
      // Camera behind slicer looking away (z = -1, dir.z = -1, slicer z = 0) -> immediate black sky [0,0,0,1]
      const lookAwayMat = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, -1);
      const awayPx = runFull(
        vec2(0.5, 0.5), vec2(800, 600), 2,
        vec3(0, 0, -1.0), vec3(0, 0, 0), vec3(0, 0, 0),
        1.0, 0.0, lookAwayMat, 0.0, 0, vec2(0, 0), 0, 0.0, 0,
        48, 64, 1.0, 96, 600, 0.0004, 0.0001,
        1.0, 0.0, 2, vec4(0, 0.1, -0.8, 0.156), vec3(0.76, 0.48, 0.88), vec3(0.11, 0.05, 0.13),
        ...defaultRcArgs(vec3, vec4)
      );
      expect(awayPx.x + awayPx.y + awayPx.z).toBe(0);

      // Approaching slice plane from behind in f32 (zoom=1.2) and deep 1e12x df64 (Mandelbulb sliced at z=0)
      const oJ = splitOrigin3([0, 0, -5.0 / 1.2], vec3f);
      const sliceF32Px = runF32(
        vec2f(0.5, 0.5), vec2f(800, 600), 2,
        oJ.hi, oJ.lo, oJ.sub,
        1 / 1.2, Math.log2(1.2), idMatF, 0.0, 0, vec2f(0, 0), 0, 0.0, 0,
        48, 64, 1.0, 96, 600, 0.0004, 0.0001,
        1.0, 0.0, 2, vec4f(0, 0.1, -0.8, 0.156), vec3f(0.76, 0.48, 0.88), vec3f(0.11, 0.05, 0.13),
        ...defaultRcArgs(vec3f, vec4f)
      );
      expect(sliceF32Px.x + sliceF32Px.y + sliceF32Px.z).toBeGreaterThan(0.05);

      const zoomDeep = 1e12;
      const oApDeep = splitOrigin3([0.1, 0.23, -5.0 / zoomDeep], vec3d);
      const sliceDf64Px = runDf64(
        vec2d(0.5, 0.5), vec2d(800, 600), 5,
        oApDeep.hi, oApDeep.lo, oApDeep.sub,
        1 / zoomDeep, Math.log2(zoomDeep), idMatD, 0.0, 1, vec2d(0, 0), 0, 0.0, 0,
        8, 14, 1.0, 96, 160, 0.0005, 0.0003,
        1.0, 0.0, 2, vec4d(0, 1.0, 0.0, 0.0), vec3d(0.78, 0.7, 0.64), vec3d(0.98, 0.6, 0.35),
        ...defaultRcArgs(vec3d, vec4d)
      );
      expect(Number.isFinite(sliceDf64Px.x)).toBe(true);
      expect(sliceDf64Px.x + sliceDf64Px.y + sliceDf64Px.z).toBeGreaterThan(0.05);
      // Compare against dual renderFractal at same deep sliced setup
      const sliceDualPx = runFull(
        vec2(0.5, 0.5), vec2(800, 600), 5,
        vec3(...oApDeep.hi), vec3(...oApDeep.lo), vec3(...oApDeep.sub),
        1 / zoomDeep, Math.log2(zoomDeep), idMat, 0.0, 1, vec2(0, 0), 0, 0.0, 0,
        8, 14, 1.0, 96, 160, 0.0005, 0.0003,
        1.0, 0.0, 2, vec4(0, 1.0, 0.0, 0.0), vec3(0.78, 0.7, 0.64), vec3(0.98, 0.6, 0.35),
        ...defaultRcArgs(vec3, vec4)
      );
      expect(Math.abs(sliceDualPx.x - sliceDf64Px.x)).toBeLessThan(1e-5);

      // 5. Camera-aligned View Peel (`slicerAxis == 3`) renders crisp cross-section identically across f32, df64, and dual regimes
      const oBulb = splitOrigin3([0, 0, -5.0 / 1.2], vec3f);
      const peelF32Px = runF32(
        vec2f(0.5, 0.5), vec2f(800, 600), 0,
        oBulb.hi, oBulb.lo, oBulb.sub,
        1 / 1.2, Math.log2(1.2), idMatF, 0.0, 0, vec2f(0, 0), 0, 0.0, 0,
        8, 10, 1.0, 120, 400, 0.0005, 0.0001,
        1.0, 0.0, 3, vec4f(0, 8.0, 0.0, 0.0), vec3f(0.8, 0.63, 0.49), vec3f(0.7, 0.45, 0.16),
        ...defaultRcArgs(vec3f, vec4f)
      );
      expect(Number.isFinite(peelF32Px.x)).toBe(true);
      expect(peelF32Px.x + peelF32Px.y + peelF32Px.z).toBeGreaterThan(0.05);

      const peelDf64Px = runDf64(
        vec2d(0.5, 0.5), vec2d(800, 600), 5,
        oApDeep.hi, oApDeep.lo, oApDeep.sub,
        1 / zoomDeep, Math.log2(zoomDeep), idMatD, 0.0, 1, vec2d(0, 0), 0, 0.0, 0,
        8, 14, 1.0, 96, 160, 0.0005, 0.0003,
        1.0, 0.0, 3, vec4d(0, 1.0, 0.0, 0.0), vec3d(0.78, 0.7, 0.64), vec3d(0.98, 0.6, 0.35),
        ...defaultRcArgs(vec3d, vec4d)
      );
      const peelDualPx = runFull(
        vec2(0.5, 0.5), vec2(800, 600), 5,
        vec3(...oApDeep.hi), vec3(...oApDeep.lo), vec3(...oApDeep.sub),
        1 / zoomDeep, Math.log2(zoomDeep), idMat, 0.0, 1, vec2(0, 0), 0, 0.0, 0,
        8, 14, 1.0, 96, 160, 0.0005, 0.0003,
        1.0, 0.0, 3, vec4(0, 1.0, 0.0, 0.0), vec3(0.78, 0.7, 0.64), vec3(0.98, 0.6, 0.35),
        ...defaultRcArgs(vec3, vec4)
      );
      expect(Number.isFinite(peelDf64Px.x)).toBe(true);
      expect(peelDf64Px.x + peelDf64Px.y + peelDf64Px.z).toBeGreaterThan(0.05);
      expect(Math.abs(peelDualPx.x - peelDf64Px.x)).toBeLessThan(1e-5);

      // 6. Wide-angle Fly focalLength (0.70 / 0.90) and close-peel offset (-2.0) render cleanly across f32 & df64
      for (const fl of [0.7, 0.9, 1.5]) {
        const wideBulb = runF32(
          vec2f(0.45, 0.55), vec2f(800, 600), 0,
          oBulb.hi, oBulb.lo, oBulb.sub,
          1 / 1.2, Math.log2(1.2), idMatF, 0.0, 0, vec2f(0, 0), 0, 1.0, 2,
          8, 10, 0.0, 80, 400, 0.0005, 0.0001,
          1.0, -2.0, 3, vec4f(fl, 8.0, 0.0, 0.0), vec3f(0.8, 0.63, 0.49), vec3f(0.7, 0.45, 0.16),
          ...defaultRcArgs(vec3f, vec4f)
        );
        expect(wideBulb.every((c: number, idx: number) => Number.isFinite(c) && c >= 0 && (idx === 3 ? c <= 1 : c <= 4))).toBe(true);
        expect(wideBulb.x + wideBulb.y + wideBulb.z).toBeGreaterThan(0.05);
      }

      // 7. Sunk makePointDf in getFractalDataDf64 preserves unsliced, View Peel, and world-sliced Menger tf parity
      const mengerCamDeep: [number, number, number] = [
        -0.7315421429653923,
        0.36328085691575723,
        -0.9434240754588102 - 5.0 / 1e8,
      ];
      const oMenger = splitOrigin3(mengerCamDeep, vec3d);
      for (const [sEn, sAx] of [[0.0, 2], [1.0, 3], [1.0, 2]] as const) {
        const pxM = runDf64(
          vec2d(0.5, 0.5), vec2d(800, 600), 1,
          oMenger.hi, oMenger.lo, oMenger.sub,
          1 / 1e8, Math.log2(1e8), idMatD, 0.0, 1, vec2d(0, 0), 0, 0.0, 0,
          8, 14, 1.0, 80, 240, 0.0005, 0.0001,
          sEn, -0.943424, sAx, vec4d(0, 3.48, 1.0, 0.0), vec3d(0.35, 0.56, 0.57), vec3d(0.1, 0.48, 0.74),
          ...defaultRcArgs(vec3d, vec4d)
        );
        expect(pxM.every((c: number) => Number.isFinite(c))).toBe(true);
        expect(pxM.w).toBe(1.0);
      }
    });

    it('compacts all modular src/shaders/** files via wgslCompactPlugin with zero unresolved WGSL identifiers across all 4 assembled shaders', () => {
      const shadersRoot = path.resolve(__dirname);
      const enginePath = path.resolve(shadersRoot, 'fractalEngine.ts');

      const walkShaderTsFiles = (dir: string, out: string[] = []): string[] => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walkShaderTsFiles(full, out);
          } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
            out.push(full);
          }
        }
        return out.sort();
      };

      const shaderFiles = walkShaderTsFiles(shadersRoot);
      expect(shaderFiles.length).toBeGreaterThanOrEqual(16);

      // Guardrail: wgslCompactPlugin only rewrites backtick template literals (`...`), never single/double-quoted
      // strings, and strips only full-line `//` comments. Forbid WGSL statements inside quoted strings and
      // forbid trailing inline `//` comments inside backtick WGSL templates across all non-test src/shaders/**/*.ts.
      const allowedQuoted = new Set([
        'three/tsl',
        'dual',
        'f32',
        'df64',
        'renderFractal',
        'renderFractalF32',
        'renderFractalDf64',
        'renderFractalDf64Fma',
        'conservative',
        'exact',
        '.',
        '\\n',
        '\\r?\\n',
        ' ',
        ' && ',
        ' || ',
        '\\n    ',
        '\\n      ',
      ]);
      const isAllowedQuoted = (lit: string): boolean => {
        if (lit.length === 0 || allowedQuoted.has(lit)) return true;
        if (lit.startsWith('./') || lit.startsWith('../')) return true;
        return false;
      };

      for (const filePath of shaderFiles) {
        const rawSource = fs.readFileSync(filePath, 'utf8');
        const rel = path.relative(shadersRoot, filePath);
        const strippedComments = rawSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        const quotedLiterals = [...strippedComments.matchAll(/(['"])(?:\\.|(?!\1)[^\\\n])*\1/g)].map(
          (m) => m[0].slice(1, -1),
        );
        const unexpectedQuoted = quotedLiterals.filter((lit) => !isAllowedQuoted(lit));
        expect(
          unexpectedQuoted,
          `Non-allowlisted quoted string(s) in ${rel} (${unexpectedQuoted.join(', ')}) — keep all WGSL fragments in backtick literals so wgslCompactPlugin renames declarations and references identically`,
        ).toEqual([]);

        // Check static WGSL template segments (brace-balanced across nested `${...}`) for forbidden trailing inline `//` comments
        for (const seg of extractStaticTemplateSegments(rawSource)) {
          for (const line of seg.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('//')) continue;
            expect(
              trimmed.includes('//'),
              `Trailing inline // comment in ${rel}: "${trimmed}" — wgslCompactPlugin only strips full-line // comments`,
            ).toBe(false);
          }
        }
      }

      const plugin = wgslCompactPlugin(shadersRoot);
      const transformFn = (
        typeof plugin.transform === 'function'
          ? plugin.transform
          : (plugin.transform as { handler: (code: string, id: string) => unknown }).handler
      ) as (this: unknown, code: string, id: string) => { code: string } | null;

      const capturedWgsl: string[] = [];
      const moduleCache = new Map<string, Record<string, unknown>>();
      const loadTransformedModule = (absPath: string): Record<string, unknown> => {
        const cached = moduleCache.get(absPath);
        if (cached) return cached;

        const rawSource = fs.readFileSync(absPath, 'utf8');
        const transformed = transformFn.call({} as never, rawSource, absPath);
        const tsSource = transformed?.code ?? rawSource;
        const jsOut = ts.transpileModule(tsSource, {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
          },
        }).outputText;

        const modExports: Record<string, unknown> = {};
        moduleCache.set(absPath, modExports);
        const localRequire = (specifier: string) => {
          if (specifier === 'three/tsl') {
            return {
              wgslFn: (src: string) => {
                capturedWgsl.push(src);
                return { functionNode: { code: src } };
              },
            };
          }
          if (specifier.startsWith('.')) {
            const candidate = path.resolve(path.dirname(absPath), specifier);
            const target =
              fs.existsSync(candidate) && fs.statSync(candidate).isFile()
                ? candidate
                : fs.existsSync(`${candidate}.ts`)
                  ? `${candidate}.ts`
                  : path.join(candidate, 'index.ts');
            return loadTransformedModule(target);
          }
          throw new Error(`Unexpected require in compacted ${absPath}: ${specifier}`);
        };
        new Function('exports', 'require', jsOut)(modExports, localRequire);
        return modExports;
      };

      const engineExports = loadTransformedModule(enginePath);
      expect(capturedWgsl.length).toBe(3);
      (engineExports.getRenderFractalDf64 as (useFma: boolean) => unknown)(true);
      expect(capturedWgsl.length).toBe(4);

      const WGSL_KEYWORDS_AND_BUILTINS = new Set([
        'fn', 'let', 'var', 'const', 'struct', 'if', 'else', 'for', 'return', 'break', 'continue',
        'true', 'false', 'f32', 'i32', 'u32', 'bool', 'vec2', 'vec3', 'vec4', 'mat3x3',
        'vec2f', 'vec3f', 'vec4f', 'mat3x3f', 'bitcast', 'select', 'clamp', 'mix', 'max', 'min',
        'dot', 'cross', 'length', 'normalize', 'abs', 'sin', 'cos', 'acos', 'atan2', 'sqrt',
        'inverseSqrt', 'pow', 'log', 'log2', 'exp', 'exp2', 'floor', 'trunc', 'round', 'fract',
        'smoothstep', 'fma',
      ]);

      // Static scope/identifier audit on every compacted WGSL module: catches unrenamed/undeclared
      // symbols (like single-quoted df64FloorFrac or maxIterCap) even in cold branches!
      const assertNoUnresolvedWgslIdentifiers = (src: string, label: string) => {
        const cleaned = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        const moduleDecls = new Set<string>();
        for (const m of cleaned.matchAll(/\b(?:fn|struct|const)\s+([a-zA-Z_]\w*)/g)) {
          moduleDecls.add(m[1]);
        }

        const fnHeaderRe = /\bfn\s+([a-zA-Z_]\w*)\s*\(([\s\S]*?)\)\s*->\s*[a-zA-Z0-9_<>]+\s*\{/g;
        let match: RegExpExecArray | null;
        while ((match = fnHeaderRe.exec(cleaned)) !== null) {
          const fnName = match[1];
          const params = match[2]
            .split(',')
            .map((p) => p.trim().split(':')[0].trim())
            .filter(Boolean);
          const bodyStart = match.index + match[0].length;
          let depth = 1;
          let idx = bodyStart;
          while (idx < cleaned.length && depth > 0) {
            if (cleaned[idx] === '{') depth++;
            else if (cleaned[idx] === '}') depth--;
            idx++;
          }
          const body = cleaned.slice(bodyStart, idx - 1);

          // Track lexical block scopes so identifiers declared in one `{}` branch cannot leak to a sibling branch
          const scopeStack: Set<string>[] = [new Set<string>(params)];
          const isDeclared = (ident: string) => {
            if (WGSL_KEYWORDS_AND_BUILTINS.has(ident) || moduleDecls.has(ident)) return true;
            for (let s = scopeStack.length - 1; s >= 0; s--) {
              if (scopeStack[s].has(ident)) return true;
            }
            return false;
          };
          const unresolved: string[] = [];
          const tokenRe = /\{|\}|\b(?:let|var|const)\s+([a-zA-Z_]\w*)|\b0x[0-9a-fA-F]+[ui]?\b|(?:\b\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?[fiu]?|(?<![.\w])([a-zA-Z_]\w*)/gi;
          // Track pending `for (var ...` header declaration so it stays scoped to the loop body
          let pendingForLocal: string | null = null;
          let m: RegExpExecArray | null;
          while ((m = tokenRe.exec(body)) !== null) {
            const tok = m[0];
            if (tok === '{') {
              const nextScope = new Set<string>();
              if (pendingForLocal) {
                nextScope.add(pendingForLocal);
                pendingForLocal = null;
              }
              scopeStack.push(nextScope);
              continue;
            }
            if (tok === '}') {
              if (scopeStack.length > 1) scopeStack.pop();
              continue;
            }
            if (m[1]) {
              const before = body.slice(Math.max(0, m.index - 10), m.index);
              if (/\bfor\s*\(\s*$/.test(before)) {
                pendingForLocal = m[1];
              } else {
                scopeStack[scopeStack.length - 1].add(m[1]);
              }
              continue;
            }
            const ident = m[2];
            if (ident && ident !== pendingForLocal && !isDeclared(ident)) {
              unresolved.push(ident);
            }
          }
          expect(
            unresolved,
            `Unresolved WGSL identifiers in compacted ${label}::${fnName}: ${unresolved.join(', ')}`
          ).toEqual([]);
        }
      };

      const [compactDual, compactF32, compactDf64, compactDf64Fma] = capturedWgsl;
      expect(compactDual).not.toContain('df64FloorFrac');
      expect(compactDual).not.toContain('maxIterCap');
      expect(compactDual).not.toContain('localLip');
      expect(compactDual).not.toContain('bestRatio');
      expect(compactDf64).not.toContain('df64FloorFrac');
      expect(compactDf64).not.toContain('maxIterCap');
      expect(compactDf64Fma).toMatch(/\bfma\s*\(/);

      assertNoUnresolvedWgslIdentifiers(compactDual, 'renderFractal');
      assertNoUnresolvedWgslIdentifiers(compactF32, 'renderFractalF32');
      assertNoUnresolvedWgslIdentifiers(compactDf64, 'renderFractalDf64');
      assertNoUnresolvedWgslIdentifiers(compactDf64Fma, 'renderFractalDf64Fma');

      // Also capture, validate, and execute all 18 fractal-specialized compacted shaders (0..5 x F32/SPLIT/FMA)
      const beforeSpecCount = capturedWgsl.length;
      const compactedSpecF32: string[] = [];
      const compactedSpecSplit: string[] = [];
      const compactedSpecFma: string[] = [];
      for (let fid = 0; fid <= 5; fid++) {
        (engineExports.getRenderFractalF32ForType as (t: number) => unknown)(fid);
        compactedSpecF32.push(capturedWgsl[capturedWgsl.length - 1]);
        (engineExports.getRenderFractalDf64ForType as (t: number, fma: boolean) => unknown)(fid, false);
        compactedSpecSplit.push(capturedWgsl[capturedWgsl.length - 1]);
        (engineExports.getRenderFractalDf64ForType as (t: number, fma: boolean) => unknown)(fid, true);
        compactedSpecFma.push(capturedWgsl[capturedWgsl.length - 1]);
      }
      expect(capturedWgsl.length - beforeSpecCount).toBe(18);
      for (let fid = 0; fid <= 5; fid++) {
        expect(compactedSpecF32[fid].trim().startsWith(`fn renderFractalF32_${fid}(`)).toBe(true);
        expect(compactedSpecSplit[fid].trim().startsWith(`fn renderFractalDf64_${fid}(`)).toBe(true);
        expect(compactedSpecFma[fid].trim().startsWith(`fn renderFractalDf64Fma_${fid}(`)).toBe(true);
        expect(compactedSpecSplit[fid]).not.toMatch(/\bfma\s*\(/);
        expect(compactedSpecFma[fid]).toMatch(/\bfma\s*\(/);
        assertNoUnresolvedWgslIdentifiers(compactedSpecF32[fid], `renderFractalF32_${fid}`);
        assertNoUnresolvedWgslIdentifiers(compactedSpecSplit[fid], `renderFractalDf64_${fid}`);
        assertNoUnresolvedWgslIdentifiers(compactedSpecFma[fid], `renderFractalDf64Fma_${fid}`);
        if (fid === 1 || fid === 3 || fid === 5) {
          expect(compactedSpecF32[fid]).not.toContain('0.999');
          expect(compactedSpecSplit[fid]).not.toContain('0.999');
          expect(compactedSpecFma[fid]).not.toContain('0.999');
        }
        if (fid === 5) {
          expect(compactedSpecF32[fid]).not.toContain('1.05');
          expect(compactedSpecSplit[fid]).not.toContain('1.05');
          expect(compactedSpecFma[fid]).not.toContain('1.05');
        }

        const specModF32 = compileWGSLModule(compactedSpecF32[fid], { f32Mode: true });
        const cfg = FRACTAL_CONFIGS[fid.toString()];
        const camZ = fid === 4 ? -7.0 : fid === 5 ? -2.2 : -5.0 / cfg.zoom;
        const oSpec = splitOrigin3([0, 0, camZ], specModF32.vec3);
        const pxSpec = specModF32[`renderFractalF32_${fid}`](
          specModF32.vec2(0.5, 0.5), specModF32.vec2(800, 600), fid,
          oSpec.hi, oSpec.lo, oSpec.sub,
          1 / cfg.zoom, Math.log2(cfg.zoom), specModF32.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 0,
          specModF32.vec2(0, 0), 0, 0.0, 0, cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 1.0,
          cfg.interactiveSteps, cfg.settledSteps, cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
          0.0, 0.0, 2, specModF32.vec4(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
          specModF32.vec3(0.8, 0.6, 0.5), specModF32.vec3(0.7, 0.4, 0.2),
          ...defaultRcArgs(specModF32.vec3, specModF32.vec4)
        );
        expect(pxSpec.w).toBe(1.0);
        expect(pxSpec.every((c: number) => Number.isFinite(c) && c >= 0 && c <= 4)).toBe(true);

        // Execute both DF64 specialized compacted shaders (SPLIT & FMA) and verify finite parity
        const specModSplit = compileWGSLModule(compactedSpecSplit[fid], { f32Mode: true });
        const specModFma = compileWGSLModule(compactedSpecFma[fid], { f32Mode: true });
        const oSpecSplit = splitOrigin3([0, 0, camZ], specModSplit.vec3);
        const oSpecFma = splitOrigin3([0, 0, camZ], specModFma.vec3);
        const pxSplit = specModSplit[`renderFractalDf64_${fid}`](
          specModSplit.vec2(0.5, 0.5), specModSplit.vec2(400, 300), fid,
          oSpecSplit.hi, oSpecSplit.lo, oSpecSplit.sub,
          1 / cfg.zoom, Math.log2(cfg.zoom), specModSplit.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          specModSplit.vec2(0, 0), 0, 1.0, 1, cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 0.0,
          cfg.interactiveSteps, cfg.settledSteps, cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
          0.0, 0.0, 2, specModSplit.vec4(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
          specModSplit.vec3(0.8, 0.6, 0.5), specModSplit.vec3(0.7, 0.4, 0.2),
          ...defaultRcArgs(specModSplit.vec3, specModSplit.vec4)
        );
        const pxFma = specModFma[`renderFractalDf64Fma_${fid}`](
          specModFma.vec2(0.5, 0.5), specModFma.vec2(400, 300), fid,
          oSpecFma.hi, oSpecFma.lo, oSpecFma.sub,
          1 / cfg.zoom, Math.log2(cfg.zoom), specModFma.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          specModFma.vec2(0, 0), 0, 1.0, 1, cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 0.0,
          cfg.interactiveSteps, cfg.settledSteps, cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
          0.0, 0.0, 2, specModFma.vec4(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
          specModFma.vec3(0.8, 0.6, 0.5), specModFma.vec3(0.7, 0.4, 0.2),
          ...defaultRcArgs(specModFma.vec3, specModFma.vec4)
        );
        expect(pxSplit.w).toBe(1.0);
        expect(pxFma.w).toBe(1.0);
        for (let ch = 0; ch < 4; ch++) {
          expect(Number.isFinite(pxSplit[ch]) && pxSplit[ch] >= 0 && pxSplit[ch] <= 4).toBe(true);
          expect(Number.isFinite(pxFma[ch]) && pxFma[ch] >= 0 && pxFma[ch] <= 4).toBe(true);
          expect(Math.abs(pxSplit[ch] - pxFma[ch])).toBeLessThan(1e-4);
        }
      }

      // Compile and execute all 4 compacted shaders in IEEE-754 f32Mode (hits normals + df64Floor + maxIterCap + FMA)
      const modDual = compileWGSLModule(compactDual, { f32Mode: true });
      const modF32 = compileWGSLModule(compactF32, { f32Mode: true });
      const modDf64 = compileWGSLModule(compactDf64, { f32Mode: true });
      const modDf64Fma = compileWGSLModule(compactDf64Fma, { f32Mode: true });

      const oMacro = splitOrigin3([0, 0, -5.0 / 1.2], modF32.vec3);
      const pxF32 = modF32.renderFractalF32(
        modF32.vec2(0.5, 0.5), modF32.vec2(800, 600), 0,
        oMacro.hi, oMacro.lo, oMacro.sub,
        1 / 1.2, Math.log2(1.2), modF32.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 0,
        modF32.vec2(0, 0), 0, 0.0, 0, 8, 10, 1.0, 80, 200, 0.0005, 0.0001,
        0.0, 0.0, 2, modF32.vec4(1.5, 8.0, 0.0, 0.0), modF32.vec3(0.8, 0.6, 0.5), modF32.vec3(0.7, 0.4, 0.2),
        ...defaultRcArgs(modF32.vec3, modF32.vec4)
      );
      expect(pxF32.w).toBe(1.0);
      expect(pxF32.x + pxF32.y + pxF32.z).toBeGreaterThan(0.05);

      const zoomDeep = 1e6;
      const mbDeepPos: [number, number, number] = [0.1, 0.1, -0.9854886466366202 - 5.0 / zoomDeep];
      for (const [mod, entryName] of [
        [modDual, 'renderFractal'],
        [modDf64, 'renderFractalDf64'],
        [modDf64Fma, 'renderFractalDf64Fma'],
      ] as const) {
        const oDeep = splitOrigin3(mbDeepPos, mod.vec3);
        const px = mod[entryName](
          mod.vec2(0.5, 0.5), mod.vec2(800, 600), 0,
          oDeep.hi, oDeep.lo, oDeep.sub,
          1 / zoomDeep, Math.log2(zoomDeep), mod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          mod.vec2(0, 0), 0, 0.0, 0, 8, 10, 1.0, 80, 200, 0.0005, 0.0001,
          0.0, 0.0, 2, mod.vec4(1.5, 8.0, 0.0, 0.0), mod.vec3(0.8, 0.6, 0.5), mod.vec3(0.7, 0.4, 0.2),
          ...defaultRcArgs(mod.vec3, mod.vec4)
        );
        expect(px.w).toBe(1.0);
        expect(px.x + px.y + px.z).toBeGreaterThan(0.05);

        // Julia 4.9e4x spiral hub (>256 iter cap up to 560) + scaled df64 headroom on fractals 0, 3, 4, 5
        const juliaCfg = FRACTAL_CONFIGS['2'];
        const oJulia49k = splitOrigin3([-0.19437373, 0.49062119, -5.0 / 49000], mod.vec3);
        const pxJuliaCenter = mod[entryName](
          mod.vec2(0.5, 0.5), mod.vec2(412, 760), 2,
          oJulia49k.hi, oJulia49k.lo, oJulia49k.sub,
          1 / 49000, Math.log2(49000), mod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          mod.vec2(0, 0), 0, 0.0, 0, juliaCfg.defaultInteractiveIterations, 144, 1.0, 72, 320,
          juliaCfg.defaultInteractiveEpsilon, juliaCfg.minSettledEpsilon,
          1.0, 0.0, 2,
          mod.vec4(1.5, juliaCfg.parameters.param1, juliaCfg.parameters.param2, juliaCfg.parameters.param3),
          mod.vec3(0.76, 0.48, 0.88), mod.vec3(0.11, 0.05, 0.13),
          ...defaultRcArgs(mod.vec3, mod.vec4)
        );
        expect(Number.isFinite(pxJuliaCenter.x + pxJuliaCenter.y + pxJuliaCenter.z)).toBe(true);
        expect(pxJuliaCenter.w).toBe(1.0);

        const oBulbLow = splitOrigin3([0.42, 0.57, -5.0 / 5000], mod.vec3);
        const pxBulbLow = mod[entryName](
          mod.vec2(0.5, 0.5), mod.vec2(400, 400), 0,
          oBulbLow.hi, oBulbLow.lo, oBulbLow.sub,
          1 / 5000, Math.log2(5000), mod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          mod.vec2(0, 0), 0, 0.0, 0, 10, 22, 1.0, 64, 180, 0.0005, 0.00005,
          0.0, 0.0, 2, mod.vec4(1.5, 2.0, 0.0, 0.0), mod.vec3(0.8, 0.6, 0.5), mod.vec3(0.7, 0.4, 0.2),
          ...defaultRcArgs(mod.vec3, mod.vec4)
        );
        expect(Number.isFinite(pxBulbLow.x + pxBulbLow.y + pxBulbLow.z)).toBe(true);

        const oApolTw = splitOrigin3([0.31, 0.0, 0.27 - 5.0 / 5000], mod.vec3);
        const pxApolTw = mod[entryName](
          mod.vec2(0.5, 0.5), mod.vec2(400, 400), 5,
          oApolTw.hi, oApolTw.lo, oApolTw.sub,
          1 / 5000, Math.log2(5000), mod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          mod.vec2(0, 0), 0, 0.0, 0, 12, 48, 1.0, 80, 180, 0.00045, 0.00005,
          1.0, 0.0, 2, mod.vec4(1.5, 1.0, 0.5, 0.0), mod.vec3(0.78, 0.7, 0.64), mod.vec3(0.98, 0.6, 0.35),
          ...defaultRcArgs(mod.vec3, mod.vec4)
        );
        expect(Number.isFinite(pxApolTw.x + pxApolTw.y + pxApolTw.z)).toBe(true);

        // Period-2 Julia hub at 40k interactive (0.25x DPR, minInteractiveIterations=88) and 92k settled (144 base)
        // resolves shading variation across crevices rather than a solid flat constant blob
        const hubBase: [number, number, number] = [-0.847798, 0.224268, 0.143762];
        const oHub40k = splitOrigin3([hubBase[0], hubBase[1], hubBase[2] - 5.0 / 40000], mod.vec3);
        const hubIntLums: number[] = [];
        for (const [u, v] of [[0.25, 0.25], [0.5, 0.5], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]] as const) {
          const p = mod[entryName](
            mod.vec2(u, v), mod.vec2(103, 190), 2,
            oHub40k.hi, oHub40k.lo, oHub40k.sub,
            1 / 40000, Math.log2(40000), mod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
            mod.vec2(0, 0), 0, 1.0, 1, juliaCfg.minInteractiveIterations, 144, 0.0, 72, 320,
            juliaCfg.defaultInteractiveEpsilon, juliaCfg.minSettledEpsilon,
            1.0, hubBase[2], 2,
            mod.vec4(1.5, juliaCfg.parameters.param1, juliaCfg.parameters.param2, juliaCfg.parameters.param3),
            mod.vec3(0.76, 0.48, 0.88), mod.vec3(0.11, 0.05, 0.13),
            ...defaultRcArgs(mod.vec3, mod.vec4)
          );
          expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
          hubIntLums.push(p.x + p.y + p.z);
        }
        expect(Math.max(...hubIntLums) - Math.min(...hubIntLums)).toBeGreaterThan(0.05);

        const oHub92k = splitOrigin3([hubBase[0], hubBase[1], hubBase[2] - 5.0 / 92000], mod.vec3);
        const pxHub92k = mod[entryName](
          mod.vec2(0.35, 0.35), mod.vec2(515, 950), 2,
          oHub92k.hi, oHub92k.lo, oHub92k.sub,
          1 / 92000, Math.log2(92000), mod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          mod.vec2(0, 0), 0, 0.0, 0, juliaCfg.defaultInteractiveIterations, 144, 1.0, 72, 320,
          juliaCfg.defaultInteractiveEpsilon, juliaCfg.minSettledEpsilon,
          1.0, hubBase[2], 2,
          mod.vec4(1.5, juliaCfg.parameters.param1, juliaCfg.parameters.param2, juliaCfg.parameters.param3),
          mod.vec3(0.76, 0.48, 0.88), mod.vec3(0.11, 0.05, 0.13),
          ...defaultRcArgs(mod.vec3, mod.vec4)
        );
        expect(Number.isFinite(pxHub92k.x + pxHub92k.y + pxHub92k.z)).toBe(true);
        expect(pxHub92k.x + pxHub92k.y + pxHub92k.z).toBeGreaterThan(0.05);

        // Analytic slicer cut-face shortcut (phase == 6) works cleanly for both World Z-slice and View Peel (axis == 3)
        const oViewPeel = splitOrigin3([0.0, 0.0, -5.0 / 2400], mod.vec3);
        const pxViewPeel = mod[entryName](
          mod.vec2(0.5, 0.5), mod.vec2(400, 400), 0,
          oViewPeel.hi, oViewPeel.lo, oViewPeel.sub,
          1 / 2400, Math.log2(2400), mod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          mod.vec2(0, 0), 0, 1.0, 1, 10, 22, 0.0, 64, 180, 0.0005, 0.00005,
          1.0, 0.0, 3, mod.vec4(1.5, 8.0, 0.0, 0.0), mod.vec3(0.8, 0.6, 0.5), mod.vec3(0.7, 0.4, 0.2),
          ...defaultRcArgs(mod.vec3, mod.vec4)
        );
        expect(Number.isFinite(pxViewPeel.x + pxViewPeel.y + pxViewPeel.z)).toBe(true);
        expect(pxViewPeel.x + pxViewPeel.y + pxViewPeel.z).toBeGreaterThan(0.02);
      }

      // Interactive 3-tap forward normals + analytic cut-face produce finite lit pixels across all 6 fractals in compact F32 & Dual shaders
      for (const fId of [0, 1, 2, 3, 4, 5]) {
        const cfg = FRACTAL_CONFIGS[String(fId)];
        const oF32 = splitOrigin3([0, 0, -5.0 / cfg.zoom], modF32.vec3);
        const pxInt = modF32.renderFractalF32(
          modF32.vec2(0.5, 0.5), modF32.vec2(200, 380), fId,
          oF32.hi, oF32.lo, oF32.sub,
          1 / cfg.zoom, Math.log2(cfg.zoom), modF32.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 0,
          modF32.vec2(0, 0), 0, 1.0, 1,
          cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 0.0,
          cfg.interactiveSteps, cfg.settledSteps,
          cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
          cfg.slicer.enabled ? 1.0 : 0.0, cfg.slicer.offset, cfg.slicer.axis,
          modF32.vec4(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
          modF32.vec3(0.8, 0.6, 0.5), modF32.vec3(0.7, 0.4, 0.2),
          ...defaultRcArgs(modF32.vec3, modF32.vec4)
        );
        expect(Number.isFinite(pxInt.x + pxInt.y + pxInt.z)).toBe(true);
      }

      // Verify Julia df64 loop >256 iterations (up to 560) actually resolves escape crevices beyond old cap
      const juliaCfg = FRACTAL_CONFIGS['2'];
      const jConst = shaderF32.vec3(juliaCfg.parameters.param2, juliaCfg.parameters.param3, juliaCfg.parameters.param1);
      const jPt = shaderF32.df3(shaderF32.vec3(-0.19437373, 0.49062119, 0.0), shaderF32.vec3(0, 0, 0));
      const dAt250 = shaderF32.getJuliaDf64(jPt, jConst, 250.0, 15.6, 0.0, 256.0, 0);
      const dAt520 = shaderF32.getJuliaDf64(jPt, jConst, 520.0, 15.6, 0.0, 256.0, 0);
      expect(Number.isFinite(dAt250.x) && Number.isFinite(dAt520.x)).toBe(true);
      expect(dAt520.x).toBeGreaterThanOrEqual(dAt250.x - 1e-4);

      // Verify Apollonian f32 & df64 execute up to 56 iterations without loop clipping
      const apolTestPt = shaderF32.vec3(0.31, 0.0, 0.27);
      const apolF32_56 = shaderF32.getApollonianF32(apolTestPt, 1.0, 0.5, 0.0, 56.0, 12.3, 0.0, 16.0);
      const apolDf_56 = shaderF32.getApollonianDf64(
        shaderF32.df3(apolTestPt, shaderF32.vec3(0, 0, 0)),
        1.0, 0.5, 0.0, 56.0, 12.3, 0.0, 8.0, 0,
      );
      expect(Number.isFinite(apolF32_56.x) && Number.isFinite(apolDf_56.x)).toBe(true);
    }, 30000);

    it('closes Mandelbox, Julia, Apollonian, and Sierpinski interactive holes via local Lipschitz stepping and closest-approach grazing fallback', () => {
      const { vec2, vec3, vec4, mat3x3, renderFractal: runShader } = shaderF32;
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const paramsDefault = vec4(
        1.5,
        mboxCfg.parameters.param1,
        mboxCfg.parameters.param2,
        mboxCfg.parameters.param3,
      );
      const baseColor = vec3(0.89, 0.82, 0.90);
      const accentColor = vec3(0.85, 0.53, 0.78);

      // Oblique 215x grazing canyon camera looking across stacked Mandelbox blocks into a recessed chasm
      const zoom = 215.0;
      const worldScale = 1.0 / zoom;
      const log2Zoom = Math.log2(zoom);
      const origin: [number, number, number] = [1.464, 2.138, -3.329];
      const o = splitOrigin3(origin, vec3);
      const fwd = [-0.28, -0.52, 0.80721744];
      const right = [0.94491118, 0.0, 0.32732684];
      const up = [-0.17020996, 0.85416626, 0.49135381];
      const rotMat = mat3x3(
        right[0], right[1], right[2],
        up[0], up[1], up[2],
        fwd[0], fwd[1], fwd[2],
      );

      let interHits = 0;
      let df64SettledHits = 0;
      let interTotal = 0;
      let df64Total = 0;
      for (let iy = 0; iy < 5; iy++) {
        for (let ix = 0; ix < 5; ix++) {
          interTotal++;
          const uv = vec2(0.15 + ix * 0.175, 0.15 + iy * 0.175);
          // Degraded mobile interactive floor (72 steps, 0.0007 eps, f32)
          const pxInter = runShader(
            uv, vec2(400, 844), 4, o.hi, o.lo, o.sub, worldScale, log2Zoom, rotMat, 0.0,
            0, vec2(0, 0), 0, 1.0, 1,
            mboxCfg.defaultInteractiveIterations, mboxCfg.defaultSettledIterations, 0.0,
            mboxCfg.minInteractiveSteps, mboxCfg.settledSteps,
            mboxCfg.defaultInteractiveEpsilon, mboxCfg.defaultSettledEpsilon,
            0.0, 0.0, 2, paramsDefault, baseColor, accentColor,
            ...defaultRcArgs(vec3, vec4),
          );
          if (pxInter.x + pxInter.y + pxInter.z > 0.02) interHits++;

          // Settled df64 (180-step cap, 0.0001 eps) across a 3x3 subgrid (fast in JS CPU transpiler)
          if (ix % 2 === 0 && iy % 2 === 0) {
            df64Total++;
            const pxDf64 = runShader(
              uv, vec2(400, 844), 4, o.hi, o.lo, o.sub, worldScale, log2Zoom, rotMat, 0.0,
              1, vec2(0, 0), 0, 0.0, 0,
              mboxCfg.defaultInteractiveIterations, mboxCfg.defaultSettledIterations, 1.0,
              mboxCfg.minInteractiveSteps, mboxCfg.settledSteps,
              mboxCfg.defaultInteractiveEpsilon, mboxCfg.defaultSettledEpsilon,
              0.0, 0.0, 2, paramsDefault, baseColor, accentColor,
              ...defaultRcArgs(vec3, vec4),
            );
            if (pxDf64.x + pxDf64.y + pxDf64.z > 0.02) df64SettledHits++;
          }
        }
      }

      expect(interHits / interTotal).toBeGreaterThanOrEqual(0.92);
      expect(df64SettledHits / df64Total).toBeGreaterThanOrEqual(0.88);

      // High-scale (3.8) and sliced Mandelbox remain clean, finite, and non-black
      const paramsHigh = vec4(1.5, 3.8, 0.135, 1.0);
      const pxHigh = runShader(
        vec2(0.5, 0.5), vec2(400, 400), 4,
        vec3(0, 0, -20.0), vec3(0, 0, 0), vec3(0, 0, 0),
        1.0 / 0.25, Math.log2(0.25), mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0,
        0, vec2(0, 0), 0, 0.0, 0,
        24, 36, 1.0, 72, 600, 0.0007, 0.0001,
        0.0, 0.0, 2, paramsHigh, baseColor, accentColor,
        ...defaultRcArgs(vec3, vec4),
      );
      expect(Number.isFinite(pxHigh.x + pxHigh.y + pxHigh.z)).toBe(true);
      expect(pxHigh.x + pxHigh.y + pxHigh.z).toBeGreaterThan(0.02);

      const pxSliced = runShader(
        vec2(0.5, 0.5), vec2(400, 400), 4,
        vec3(0, 0, -25.0), vec3(0, 0, 0), vec3(0, 0, 0),
        1.0 / 0.2, Math.log2(0.2), mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0,
        0, vec2(0, 0), 0, 0.0, 0,
        24, 36, 1.0, 72, 600, 0.0007, 0.0001,
        1.0, 0.0, 2, paramsDefault, baseColor, accentColor,
        ...defaultRcArgs(vec3, vec4),
      );
      expect(Number.isFinite(pxSliced.x + pxSliced.y + pxSliced.z)).toBe(true);
      expect(pxSliced.x + pxSliced.y + pxSliced.z).toBeGreaterThan(0.02);

      // Sierpinski at its minInteractiveIterations (12) converges cleanly without collapsing into holes
      const sierpCfg = FRACTAL_CONFIGS['3'];
      const sierpParams = vec4(1.5, sierpCfg.parameters.param1, sierpCfg.parameters.param2, sierpCfg.parameters.param3);
      const pxSierp = runShader(
        vec2(0.5, 0.5), vec2(400, 844), 3,
        vec3(0.45, 0.45, -0.55), vec3(0, 0, 0), vec3(0, 0, 0),
        1.0 / 10.0, Math.log2(10.0), mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0,
        0, vec2(0, 0), 0, 1.0, 1,
        sierpCfg.minInteractiveIterations, sierpCfg.defaultSettledIterations, 0.0,
        sierpCfg.minInteractiveSteps, sierpCfg.settledSteps,
        sierpCfg.defaultInteractiveEpsilon, sierpCfg.defaultSettledEpsilon,
        0.0, 0.0, 2, sierpParams, baseColor, accentColor,
        ...defaultRcArgs(vec3, vec4),
      );
      expect(Number.isFinite(pxSierp.x + pxSierp.y + pxSierp.z)).toBe(true);
      expect(pxSierp.x + pxSierp.y + pxSierp.z).toBeGreaterThan(0.02);

      // Apollonian at degraded interactive floor (84 steps) converges cleanly without localLip punch-throughs
      const apolCfg = FRACTAL_CONFIGS['5'];
      const apolParams = vec4(1.5, apolCfg.parameters.param1, apolCfg.parameters.param2, apolCfg.parameters.param3);
      const pxApol = runShader(
        vec2(0.5, 0.5), vec2(400, 844), 5,
        vec3(0.2, 0.15, -0.3), vec3(0, 0, 0), vec3(0, 0, 0),
        1.0 / 100.0, Math.log2(100.0), mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0,
        0, vec2(0, 0), 0, 1.0, 1,
        apolCfg.minInteractiveIterations, apolCfg.defaultSettledIterations, 0.0,
        apolCfg.minInteractiveSteps, apolCfg.settledSteps,
        apolCfg.defaultInteractiveEpsilon, apolCfg.defaultSettledEpsilon,
        1.0, 0.0, 2, apolParams, baseColor, accentColor,
        ...defaultRcArgs(vec3, vec4),
      );
      expect(Number.isFinite(pxApol.x + pxApol.y + pxApol.z)).toBe(true);
      expect(pxApol.x + pxApol.y + pxApol.z).toBeGreaterThan(0.02);

      // Deep 1.2e5x oblique Julia fold in interactive df64 closes grazing silhouette holes via closest-approach + 0.38 minLip
      // without filling empty sky on the open overview silhouette.
      const juliaCfg = FRACTAL_CONFIGS['2'];
      const juliaParams = vec4(1.5, juliaCfg.parameters.param1, juliaCfg.parameters.param2, juliaCfg.parameters.param3);
      const jZoom = 120000.0;
      const jWs = 1.0 / jZoom;
      const jLog2 = Math.log2(jZoom);
      const jFwdLen = Math.hypot(0.35, -0.25, 0.9);
      const jFwd = [0.35 / jFwdLen, -0.25 / jFwdLen, 0.9 / jFwdLen];
      const jRightLen = Math.hypot(jFwd[2], 0, -jFwd[0]);
      const jRight = [jFwd[2] / jRightLen, 0, -jFwd[0] / jRightLen];
      const jUp = [
        jRight[1] * jFwd[2] - jRight[2] * jFwd[1],
        jRight[2] * jFwd[0] - jRight[0] * jFwd[2],
        jRight[0] * jFwd[1] - jRight[1] * jFwd[0],
      ];
      const jRot = mat3x3(
        jRight[0], jRight[1], jRight[2],
        jUp[0], jUp[1], jUp[2],
        jFwd[0], jFwd[1], jFwd[2],
      );
      const jOrigin = splitOrigin3(
        [
          -0.13818698 - jFwd[0] * 3.5 * jWs,
          0.24877425 - jFwd[1] * 3.5 * jWs,
          0.41165055 - jFwd[2] * 3.5 * jWs,
        ],
        vec3,
      );
      let juliaFoldHits = 0;
      const juliaFoldSamples = 9;
      for (let iy = 0; iy < 3; iy++) {
        for (let ix = 0; ix < 3; ix++) {
          const uv = vec2(0.25 + ix * 0.25, 0.25 + iy * 0.25);
          const pxJ = runShader(
            uv, vec2(400, 844), 2, jOrigin.hi, jOrigin.lo, jOrigin.sub, jWs, jLog2, jRot, 0.0,
            1, vec2(0, 0), 0, 1.0, 1,
            juliaCfg.defaultInteractiveIterations, juliaCfg.defaultSettledIterations, 0.0,
            juliaCfg.interactiveSteps, juliaCfg.settledSteps,
            juliaCfg.defaultInteractiveEpsilon, juliaCfg.defaultSettledEpsilon,
            1.0, 0.0, 2, juliaParams, baseColor, accentColor,
            ...defaultRcArgs(vec3, vec4),
          );
          if (pxJ.x + pxJ.y + pxJ.z > 0.01) juliaFoldHits++;
        }
      }
      expect(juliaFoldHits / juliaFoldSamples).toBeGreaterThanOrEqual(0.88);

      // Open sky far outside Julia silhouette stays strictly black (closest-approach never triggers on escaped sky rays)
      const pxJuliaSky = runShader(
        vec2(0.05, 0.05), vec2(400, 400), 2,
        vec3(0, 0, -5.0 / 1.2), vec3(0, 0, 0), vec3(0, 0, 0),
        1.0 / 1.2, Math.log2(1.2), mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0,
        0, vec2(0, 0), 0, 1.0, 1,
        juliaCfg.minInteractiveIterations, juliaCfg.defaultSettledIterations, 0.0,
        juliaCfg.minInteractiveSteps, juliaCfg.settledSteps,
        juliaCfg.maxInteractiveEpsilon, juliaCfg.defaultSettledEpsilon,
        1.0, 0.0, 2, juliaParams, baseColor, accentColor,
        ...defaultRcArgs(vec3, vec4),
      );
      expect(pxJuliaSky.x + pxJuliaSky.y + pxJuliaSky.z).toBe(0);
    }, 15000);

    it('applies packed RenderConfig lighting, exposure, trapBias, variationMix, AO, fog, skyColor, and slicerInvert across f32 & df64', () => {
      const luma = (px: { x: number; y: number; z: number }) => px.x + px.y + px.z;

      // 1. Zero-length keyDir falls back cleanly to default key direction (no NaN)
      const pxZeroDir = renderPixel({
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        lightMain: [0, 0, 0, 0.65],
        useF32: true,
      });
      const pxDefault = renderPixel({
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        useF32: true,
      });
      expect(pxZeroDir.every((c: number) => Number.isFinite(c))).toBe(true);
      expect(Math.abs(luma(pxZeroDir) - luma(pxDefault))).toBeLessThan(1e-5);

      // 2. Exposure scales linear HDR radiance (higher exposure -> brighter, clamped <= 4.0)
      const pxLowExp = renderPixel({
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        colorOpts: [0.5, 0.15, 0.06, 0.0],
        useF32: true,
      });
      const pxHighExp = renderPixel({
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        colorOpts: [2.8, 0.15, 0.06, 0.0],
        useF32: true,
      });
      expect(luma(pxHighExp)).toBeGreaterThan(luma(pxLowExp));
      expect(Math.max(pxHighExp.x, pxHighExp.y, pxHighExp.z)).toBeLessThanOrEqual(4.0);

      // 3. trapBias shifts palette mix between baseColor (0.7,0.3,0.9) and accentColor (1.0,0.8,0.4)
      const pxNegBias = renderPixel({
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        colorOpts: [1.35, 0.15, 0.0, -1.0],
        useF32: true,
      });
      const pxPosBias = renderPixel({
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        colorOpts: [1.35, 0.15, 0.0, 1.0],
        useF32: true,
      });
      // Base is purple-blue (z > x), accent is warm gold (x > z)
      expect(pxNegBias.z).toBeGreaterThan(pxNegBias.x);
      expect(pxPosBias.x).toBeGreaterThan(pxPosBias.z);

      // 4. AO flag & aoStrength control occlusion darkening (Mandelbulb crevice at uv=[0.48, 0.52])
      const pxAoOn = renderPixel({
        uv: [0.48, 0.52],
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        atmosphere: [0.25, 5.5, 0.88, 1.0],
        renderFlags: 3,
        useF32: true,
      });
      const pxAoOff = renderPixel({
        uv: [0.48, 0.52],
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        atmosphere: [0.25, 5.5, 0.88, 1.0],
        renderFlags: 2, // bit 0 cleared
        useF32: true,
      });
      const pxAoZeroStrength = renderPixel({
        uv: [0.48, 0.52],
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        atmosphere: [0.25, 5.5, 0.88, 0.0],
        renderFlags: 3,
        useF32: true,
      });
      const pxAoStrong = renderPixel({
        uv: [0.48, 0.52],
        type: 0,
        zoom: 1.2,
        params: [0, 8.0, 0, 0],
        atmosphere: [0.25, 5.5, 0.88, 2.0],
        renderFlags: 3,
        useF32: true,
      });
      expect(luma(pxAoOn)).toBeGreaterThan(0.05);
      expect(luma(pxAoOff)).toBeGreaterThan(luma(pxAoOn));
      expect(luma(pxAoOn)).toBeGreaterThan(luma(pxAoStrong));
      expect(Math.min(pxAoStrong.x, pxAoStrong.y, pxAoStrong.z)).toBeGreaterThanOrEqual(0.0);
      expect(Math.abs(luma(pxAoOff) - luma(pxAoZeroStrength))).toBeLessThan(1e-5);

      // 5. skyColor applies to both normal sky misses and slicer ray-skip early returns
      const pxSky = renderPixel({
        uv: [0.02, 0.02],
        type: 0,
        zoom: 0.5,
        params: [0, 8.0, 0, 0],
        skyColor: [0.15, 0.25, 0.45],
        useF32: true,
      });
      expect(pxSky.x).toBeCloseTo(0.15, 5);
      expect(pxSky.y).toBeCloseTo(0.25, 5);
      expect(pxSky.z).toBeCloseTo(0.45, 5);
      expect(pxSky.w).toBe(1.0);

      const pxPeelSkySkip = renderPixel({
        type: 0,
        zoom: 1.0,
        camPos: [0, 0, -5.0],
        slicerEnabled: 1.0,
        slicerOffset: 100.0, // peelDepthWorld = 255 > escapeDist
        slicerAxis: 3,
        params: [0, 8.0, 0, 0],
        skyColor: [0.2, 0.3, 0.4],
        useF32: true,
      });
      expect(pxPeelSkySkip.x).toBeCloseTo(0.2, 5);
      expect(pxPeelSkySkip.y).toBeCloseTo(0.3, 5);
      expect(pxPeelSkySkip.z).toBeCloseTo(0.4, 5);

      // 6. fogEnabled=false disables fog attenuation; fogColor tints distant hits when enabled
      const pxFogOn = renderPixel({
        uv: [0.5, 0.5],
        type: 0,
        zoom: 0.35,
        params: [0, 8.0, 0, 0],
        atmosphere: [0.9, 1.0, 0.88, 1.0],
        fogColor: [0.0, 0.6, 0.9],
        renderFlags: 3,
        useF32: true,
      });
      const pxFogOff = renderPixel({
        uv: [0.5, 0.5],
        type: 0,
        zoom: 0.35,
        params: [0, 8.0, 0, 0],
        atmosphere: [0.9, 1.0, 0.88, 1.0],
        fogColor: [0.0, 0.6, 0.9],
        renderFlags: 1, // fog disabled
        useF32: true,
      });
      expect(pxFogOn.z).toBeGreaterThan(pxFogOn.x);
      expect(Math.abs(pxFogOn.z - pxFogOff.z)).toBeGreaterThan(0.05);

      // 7. slicerInvert (bit 2 = 4) flips the World Z cut-halfspace in both f32 and df64,
      //    and flips View Peel (axis=3) to keep the foreground slab rather than cutting it away
      // World Z slice at offset=0.0 from z=-5 looking +Z:
      // Normal slicer cuts away z < 0 and hits back half (z >= 0) with cut face at z=0.
      // Inverted slicer keeps z <= 0 and hits the front surface at z ~ -1.1 (earlier totalDist -> distinct shading/normal!).
      const pxWorldSliceNorm = renderPixel({
        type: 0,
        zoom: 1.2,
        slicerEnabled: 1.0,
        slicerOffset: 0.0,
        slicerAxis: 2,
        params: [0, 8.0, 0, 0],
        renderFlags: 3,
        useF32: true,
      });
      const pxWorldSliceInv = renderPixel({
        type: 0,
        zoom: 1.2,
        slicerEnabled: 1.0,
        slicerOffset: 0.0,
        slicerAxis: 2,
        params: [0, 8.0, 0, 0],
        renderFlags: 7, // 3 | 4
        useF32: true,
      });
      expect(luma(pxWorldSliceInv)).toBeGreaterThan(0.05);
      expect(Math.abs(luma(pxWorldSliceInv) - luma(pxWorldSliceNorm))).toBeGreaterThan(0.05);

      // Deep df64 World Z-slice inverted at 1e6x
      const zoomDeep = 1e6;
      const pxDf64Inv = renderPixel({
        type: 0,
        zoom: zoomDeep,
        camPos: [0.1, 0.1, -0.9854886466366202 - 5.0 / zoomDeep],
        precisionMode: 1,
        slicerEnabled: 1.0,
        slicerOffset: -0.9854886466366202,
        slicerAxis: 2,
        params: [0, 8.0, 0, 0],
        iters: [8, 12],
        renderFlags: 7,
        useF32: true,
      });
      expect(Number.isFinite(luma(pxDf64Inv))).toBe(true);
      expect(luma(pxDf64Inv)).toBeGreaterThan(0.02);

      // Inverted View Peel (axis=3, offset=1.0 -> peelDepthWorld=7.5): keeps foreground Mandelbulb (< 7.5 from cam)
      // while normal View Peel at offset=1.0 (peelDepthWorld=7.5 from z=-5 -> past back of Mandelbulb) sees only sky!
      const pxPeelFarNorm = renderPixel({
        type: 0,
        zoom: 1.0,
        camPos: [0, 0, -5.0],
        slicerEnabled: 1.0,
        slicerOffset: 1.0,
        slicerAxis: 3,
        params: [0, 8.0, 0, 0],
        renderFlags: 3,
        useF32: true,
      });
      const pxPeelFarInv = renderPixel({
        type: 0,
        zoom: 1.0,
        camPos: [0, 0, -5.0],
        slicerEnabled: 1.0,
        slicerOffset: 1.0,
        slicerAxis: 3,
        params: [0, 8.0, 0, 0],
        renderFlags: 7,
        useF32: true,
      });
      expect(luma(pxPeelFarNorm)).toBe(0);
      expect(luma(pxPeelFarInv)).toBeGreaterThan(0.05);
    });
  });

  describe('Cross-Platform Fast-Math Hardening & Numerical Precision Regressions', () => {
    it('barriers every df64/tf72/shared error term and bans fast-math-elidable NaN checks or fma in SPLIT', () => {
      const splitLib = buildDf64Helpers(false);
      const fmaLib = buildDf64Helpers(true);

      // dfQuickTwoSum / dfQuickTwoSum3 barrier b - v
      expect(splitLib).toMatch(/fn dfQuickTwoSum[\s\S]*?return vec2<f32>\(s,\s*dfBarrier\(b - v,\s*g\)\)/);
      expect(splitLib).toMatch(/fn dfQuickTwoSum3[\s\S]*?return df3\(s,\s*dfBarrier3\(b - v,\s*g\)\)/);
      // dfTwoSum / dfTwoSum3 barrier both e2 = b - v and e1 + e2
      expect(splitLib).toMatch(/fn dfTwoSum[\s\S]*?let e2 = dfBarrier\(b - v,\s*g\);\s*return vec2<f32>\(s,\s*dfBarrier\(e1 \+ e2,\s*g\)\)/);
      expect(splitLib).toMatch(/fn dfTwoSum3[\s\S]*?let e2 = dfBarrier3\(b - v,\s*g\);\s*return df3\(s,\s*dfBarrier3\(e1 \+ e2,\s*g\)\)/);
      // SPLIT dfTwoProd/dfTwoSqr barrier al, bl, and final tail
      expect(splitLib).toMatch(/let al = dfBarrier\(a - ah,\s*g\)/);
      expect(splitLib).toMatch(/let bl = dfBarrier\(b - bh,\s*g\)/);
      expect(splitLib).toMatch(/return vec2<f32>\(p,\s*dfBarrier\(e3 \+ al \* bl,\s*g\)\)/);
      expect(splitLib).not.toMatch(/\bfma\s*\(/);
      // FMA kernel barriers fma(..., -p)
      expect(fmaLib).toContain('dfBarrier(fma(a, b, -p), g)');
      expect(fmaLib).toContain('dfBarrier(fma(a, a, -p), g)');
      // Bit-constructed exact exp2 scaling and barriered initial guesses (immune to fast::exp2 / fast::log)
      expect(splitLib).toContain('bitcast<f32>(u32(k1 + 127) << 23u)');
      expect(splitLib).toContain('bitcast<f32>(u32(127 - eHalf) << 23u)');
      expect(splitLib).toContain('dfBarrier(log(m.x), g)');
      expect(splitLib).toContain('dfBarrier(atan2(ys.x, xs.x), g)');
      // tfMengerFoldCoord barriers p - trunc(p)
      expect(WGSL_TF72_HELPERS).toContain('dfBarrier(p0.x - trunc(p0.x), g)');
      expect(WGSL_TF72_HELPERS).toContain('dfTwoSum(dfBarrier(f1y + f2y, g), tail, g)');
      expect(WGSL_SHARED_CONSTANTS).toContain('dfBarrier(radius - 1.0, g)');

      // Assembled shaders use bitcast NaN/Inf check and FTZ-safe sign-change test
      expect(wgslDf64Code).toContain('(bitcast<u32>(signedDist) & 0x7f800000u) == 0x7f800000u');
      expect(wgslDf64Code).not.toContain('!(signedDist >= 0.0 || signedDist < 0.0)');
      expect(wgslF32Code).toContain('originHi + dfBarrier3(originLo + deltaFrac, zeroMask)');
      expect(wgslCode).toContain('originHi + dfBarrier3(originLo + deltaFrac, zeroMask)');
    });

    it('preserves dfExp/dfLog roundtrip, dfAtan2 quadrants, and hubbardDouadyDist Artanh continuity near r=1', () => {
      const { vec2, dfExp, dfLog, dfAtan2, hubbardDouadyDist } = shaderF32;

      for (const x of [-45.25, -18.75, -0.34, 0.0, 0.34, 1.234567, 19.5, 48.125]) {
        const [xh, xl] = split3Limbs(x);
        const ex = dfExp(vec2(xh, xl), 0);
        expect(Math.abs((ex.x + ex.y) - Math.exp(x)) / Math.max(1e-30, Math.exp(x))).toBeLessThan(1e-12);
        const lx = dfLog(ex, 0);
        expect(Math.abs((lx.x + lx.y) - x)).toBeLessThan(1e-11);
      }

      // Exact powers of 2 stay accurate in dfLog even across negative/positive exponents
      for (const p of [-30, -1, 0, 1, 20, 42]) {
        const v = Math.pow(2, p);
        const [vh, vl] = split3Limbs(v);
        const lg = dfLog(vec2(vh, vl), 0);
        expect(Math.abs((lg.x + lg.y) - p * Math.LN2)).toBeLessThan(1e-12);
      }

      // Four quadrants for dfAtan2
      for (const ang of [-2.9, -1.7, -0.4, 0.4, 1.7, 2.9]) {
        const [sh, sl] = split3Limbs(Math.sin(ang));
        const [ch, cl] = split3Limbs(Math.cos(ang));
        const res = dfAtan2(vec2(sh, sl), vec2(ch, cl), 0);
        expect(Math.abs((res.x + res.y) - ang)).toBeLessThan(1e-12);
      }

      // hubbardDouadyDist Artanh 3-term series continuity across [0.7501 .. 1.2499]
      for (const r of [0.7501, 0.85, 0.999, 1.0, 1.001, 1.15, 1.2499]) {
        const d = hubbardDouadyDist(Math.fround(r), 0.0, 1.0, 0.0, 1.5, 0.0, 1.0, 1.0, 2.2, 2.05, 0);
        const exact = Math.fround(r) * Math.log(Math.fround(r));
        expect(Math.abs(d - exact)).toBeLessThan(2e-6);
      }
      // Inside vs outside sign at r == 1.0 driven strictly by rLo
      expect(hubbardDouadyDist(1.0, -1e-6, 1.0, 0.0, 1.5, 0.0, 0.4, 0.15, 2.2, 2.05, 0)).toBeLessThan(0.0);
      expect(hubbardDouadyDist(1.0, 1e-6, 1.0, 0.0, 1.5, 0.0, 0.4, 0.15, 2.2, 2.05, 0)).toBeGreaterThan(0.0);
    });

    it('keeps getMandelbulbF32 exact integer squaring coherent with fractional powers and guards extreme fog exponents', () => {
      const { vec3, df3, getMandelbulbF32, getMandelbulbDf64, getMengerSpongeTf } = shaderF32;
      const oBulb = splitOrigin3([1.15, -0.35, 0.42], vec3);

      for (const power of [1, 5, 8]) {
        const pInt = getMandelbulbF32(vec3(1.15, -0.35, 0.42), power, 0.0, 0.0, 8.0, 0.0, 0.0, 256.0);
        const pFrac = getMandelbulbF32(vec3(1.15, -0.35, 0.42), power + 1e-4, 0.0, 0.0, 8.0, 0.0, 0.0, 256.0);
        expect(Number.isFinite(pInt.x)).toBe(true);
        expect(Math.abs(pInt.x - pFrac.x)).toBeLessThan(2e-4);

        const dInt = getMandelbulbDf64(df3(oBulb.hi, oBulb.lo), power, 0.0, 0.0, 8.0, 0.0, 0.0, 64.0, 0);
        const dFrac = getMandelbulbDf64(df3(oBulb.hi, oBulb.lo), power + 1e-4, 0.0, 0.0, 8.0, 0.0, 0.0, 64.0, 0);
        expect(Number.isFinite(dInt.x)).toBe(true);
        expect(Math.abs(dInt.x - dFrac.x)).toBeLessThan(2e-4);
      }

      // Menger TF72 at deep zoom (zoom = 1e12, scale=3) stays finite & non-zero without FTZ underflow
      const mengerCam = [0.6666666666666666, 0.6666666666666666, 0.6666666666666666] as const;
      const mOrig = splitOrigin3([...mengerCam], vec3);
      const mVal = getMengerSpongeTf(
        mOrig.hi,
        mOrig.lo,
        mOrig.sub,
        vec3(0, 0, -1e-12),
        3.0,
        1.0,
        0.0,
        28.0,
        Math.log2(1e12),
        1e-3,
        6.0,
        0,
      );
      expect(Number.isFinite(mVal.x)).toBe(true);

      // Fog exp2 clamp outside log2Zoom * falloff avoids Inf even at log2Zoom=100, falloff=2.0
      const { vec2: v2e, vec3: v3e, vec4: v4e, mat3x3: m3e, renderFractalF32: runFogExtreme } = shaderSlimF32;
      const oFog = splitOrigin3([0, 0, -5], v3e);
      const extremeFogPx = runFogExtreme(
        v2e(0.5, 0.5),
        v2e(400, 300),
        0,
        oFog.hi,
        oFog.lo,
        oFog.sub,
        Math.pow(2, -100),
        100.0,
        m3e(1, 0, 0, 0, 1, 0, 0, 0, 1),
        0.0,
        0,
        v2e(0, 0),
        0,
        0.0,
        0,
        8.0,
        10.0,
        1.0,
        64.0,
        128.0,
        0.001,
        0.0002,
        0.0,
        0.0,
        2,
        v4e(1.5, 8.0, 0.0, 0.0),
        v3e(0.5, 0.5, 0.5),
        v3e(1, 1, 1),
        v4e(0.48507125, 0.72760688, -0.48507125, 0.65),
        v4e(0.22, 0.13, 32.0, 0.12),
        v4e(1.35, 0.15, 0.06, 0.0),
        v4e(0.8, 0.5, 2.0, 1.0),
        v3e(0.1, 0.2, 0.3),
        v3e(0, 0, 0),
        3,
      );
      expect(extremeFogPx.every((c: number) => Number.isFinite(c))).toBe(true);
    });

    it('wgslCompactPlugin handles 1-char locals, unary +/- operators, and const/int-init var annotations safely', () => {
      const mathDir = path.resolve(__dirname, 'math');
      const plugin = wgslCompactPlugin(path.resolve(__dirname));
      const syntheticTs = [
        'export const SYNTHETIC_WGSL = `',
        '  const MY_CONST: f32 = 1.0;',
        '  fn helperTwoSum(a: f32, b: f32, g: u32) -> f32 {',
        '    var intTypedFloat: f32 = 0;',
        '    var negIntTypedFloat: f32 = -1;',
        '    var exprIntTypedFloat: f32 = 1 + 2;',
        '    var untypedU32: u32 = 0;',
        '    var normalFloat: f32 = 1.0;',
        '    var typedFloatSuffix: f32 = 0.5f;',
        '    var explicitU32: u32 = 0u;',
        '    let negDiff = a - -b;',
        '    return - intTypedFloat + negIntTypedFloat + exprIntTypedFloat + f32(untypedU32 + explicitU32) + normalFloat + typedFloatSuffix + negDiff + bitcast<f32>(bitcast<u32>(a) ^ g) + MY_CONST;',
        '  }',
        '`;',
      ].join('\n');
      const transform = plugin.transform as unknown as (code: string, id: string) => { code: string } | null;
      const res = transform(syntheticTs, path.join(mathDir, 'synthetic.ts'));
      expect(res).not.toBeNull();
      const out = res!.code;
      expect(out).toContain('const ');
      expect(out).toMatch(/const [a-zA-Z_]\w*:f32=1\./);
      expect(out).toMatch(/var [a-zA-Z_]\w*:f32=0;/);
      expect(out).toMatch(/var [a-zA-Z_]\w*:f32=-1;/);
      expect(out).toMatch(/var [a-zA-Z_]\w*:f32=1\+2;/);
      expect(out).toMatch(/var [a-zA-Z_]\w*:u32=0;/);
      expect(out).toMatch(/var [a-zA-Z_]\w*=1\.;/);
      expect(out).toMatch(/var [a-zA-Z_]\w*=\.5f;/);
      expect(out).toMatch(/var [a-zA-Z_]\w*=0u;/);
      expect(out).not.toContain('--');
      expect(out).toContain('return -');
      // Guarded 1-char locals (a, b, g) must never be reused as compacted targets
      expect(out).not.toMatch(/\b(?:fn|var|let|const)\s+[abg](?:[=(:]|\s)/);
    });

    it('keeps Apollonian minLip=1.0, twist/shift-damped baseOmega=0.72, DE parity, and solid spire tips', () => {
      // 1. Generated WGSL excludes Apollonian (type 5) from localLip relaxation and emits damped baseOmega
      const f32Code = getWgslCode(renderFractalF32);
      expect(f32Code).toMatch(/useConservativeLip\s*=[\s\S]*?;[\s\S]*?let minLip = select\(1\.0,\s*consMinLip,\s*useConservativeLip\)/);
      const useConsMatch = f32Code.match(/let useConservativeLip\s*=\s*([^;]+);/);
      expect(useConsMatch).not.toBeNull();
      expect(useConsMatch![1]).not.toContain('uniformType == 5');
      expect(f32Code).toMatch(/baseOmega\s*=.*0\.72\s*\/\s*\(1\.0 \+ 0\.65 \* abs\(uniformParameters\.z\) \+ 0\.55 \* abs\(uniformParameters\.w\)\).*uniformType == 5/);
      expect(f32Code).toContain('activeOmega = min(baseOmega, 1.0);');

      // 2. CPU float64, f32 WGSL, and df64 WGSL agree on canonical 0.25 Apollonian DE across twist/cellShift
      const { vec3, df3, getApollonianF32, getApollonianDf64 } = shaderF32;
      const pt: [number, number, number] = [0.35, 0.42, -0.31];
      const oPt = splitOrigin3(pt, vec3);
      for (const [scale, twist, shift] of [
        [1.0, 0.0, 0.0],
        [1.0, 0.25, 0.45],
        [1.35, 0.18, -0.28],
      ] as const) {
        const cpu = evalFractalDE64(5, pt, { param1: scale, param2: twist, param3: shift }, 14.0);
        const f32Res = getApollonianF32(vec3(...pt), scale, twist, shift, 14.0, 0.0, 0.0, 16.0);
        const dfRes = getApollonianDf64(df3(oPt.hi, oPt.lo), scale, twist, shift, 14.0, 0.0, 0.0, 16.0, 0);
        expect(Math.abs(f32Res.x - cpu)).toBeLessThan(1e-5);
        expect(Math.abs(dfRes.x - cpu)).toBeLessThan(1e-6);
      }

      // 3. Reported sliced Apollonian spire view (0.41x Fly f=0.9) hits foreground spire tips solidly without punch-through gaps
      const {
        vec2: v2,
        vec3: v3,
        vec4: v4,
        mat3x3: m3,
        renderFractalF32: runApolF32,
      } = shaderSlimF32;
      const apolCfg = FRACTAL_CONFIGS['5'];
      const focusDist = 12.164338909710844;
      const zoom = 5.0 / focusDist;
      const ws = 1.0 / zoom;
      const log2Zoom = Math.log2(zoom);
      const qx = -0.2373479019909486;
      const qy = -0.48218853116193977;
      const qz = 0.5893685388434429;
      const qw = 0.603162431901997;
      const rotMat = m3(
        1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw),
        2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw),
        2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy),
      );
      const origin = splitOrigin3([1.8105603512192048, -0.4859923526962658, 0.6960330958133425], v3);
      const baseColor = v3(0.55, 0.45, 0.35);
      const accentColor = v3(0.9, 0.5, 0.25);
      const params = v4(0.9, apolCfg.parameters.param1, apolCfg.parameters.param2, apolCfg.parameters.param3);

      // Rays along the bottom-right foreground spire tip in the screenshot (imgU ~ 0.610..0.620, vUvY = 1 - 0.630875)
      for (const u of [0.612, 0.61575, 0.619]) {
        const px = runApolF32(
          v2(u, 1.0 - 0.630875),
          v2(1024, 737),
          5,
          origin.hi,
          origin.lo,
          origin.sub,
          ws,
          log2Zoom,
          rotMat,
          0.0,
          0,
          v2(0, 0),
          0,
          0.0,
          0,
          apolCfg.defaultInteractiveIterations,
          apolCfg.defaultSettledIterations,
          1.0,
          apolCfg.interactiveSteps,
          apolCfg.settledSteps,
          apolCfg.defaultInteractiveEpsilon,
          apolCfg.defaultSettledEpsilon,
          1.0,
          0.0,
          2,
          params,
          baseColor,
          accentColor,
          ...defaultRcArgs(v3, v4),
        );
        expect(Number.isFinite(px.x + px.y + px.z)).toBe(true);
        // Foreground spire surface is lit warm peach/tan; punching through to the void yields near-black fog
        expect(px.x + px.y + px.z).toBeGreaterThan(0.2);
      }
    });

    it('uses Sierpinski tetrahedral leaf SDF, pixel-matched LOD, smooth octave-bandpass trap, and readable accent', () => {
      const f32Code = getWgslCode(renderFractalF32);
      expect(f32Code).toContain('mix(2.0, 4.0, effectiveSettle)');
      expect(wgslDf64Code).toContain('mix(2.0, 4.0, effectiveSettle)');
      expect(f32Code).toMatch(/kCone\s*<\s*3\.0/);
      expect(FRACTAL_CONFIGS['3'].parameters.accentColor).toBe('#14665c');

      const { vec2, vec3, vec4, mat3x3, df3, getSierpinskiF32, getSierpinskiDf64 } = shaderF32;
      // 1. CPU float64, f32 WGSL, and df64 WGSL agree on tetrahedral leaf DE across Sculpt params and deep 1e7x
      for (const [pt, scale, twist, apex, it] of [
        [[0.35, -0.25, 0.45], 1.25, 0.0, 1.0, 18.0],
        [[0.95, 0.92, 0.98], 1.75, 0.0, 1.0, 20.0],
        [[0.41, 0.31, 0.21], 2.0, 0.45, 0.5, 16.5],
        [[0.41, 0.31, 0.21], 2.15, 0.45, 1.35, 16.5],
        [[0.1, 0.1, -0.7745002138943389], 1.75, 0.0, 1.0, 32.0],
      ] as Array<[[number, number, number], number, number, number, number]>) {
        const cpu = evalFractalDE64(3, pt, { param1: scale, param2: twist, param3: apex }, it);
        const f32Res = getSierpinskiF32(vec3(...pt), scale, twist, apex, it, 0.0, 0.0, 4.0);
        const oPt = splitOrigin3(pt, vec3);
        const dfRes = getSierpinskiDf64(df3(oPt.hi, oPt.lo), scale, twist, apex, it, 0.0, 0.0, 4.0, 0);
        expect(Math.abs(f32Res.x - cpu) / Math.max(1, cpu)).toBeLessThan(2e-4);
        expect(Math.abs(dfRes.x - cpu) / Math.max(1, cpu)).toBeLessThan(3e-5);
      }

      // 2. Smooth octave-bandpass orbit trap has low pixel-to-pixel jitter while retaining color range at 1x and 1e7x
      const sierCfg = FRACTAL_CONFIGS['3'];
      const rx = sierCfg.rotation.x;
      const ry = sierCfg.rotation.y;
      const rz = sierCfg.rotation.z;
      // Compute normalized rotation matrix from Euler (0.4, 0.8, 0) in XYZ order
      const cx = Math.cos(rx), sx = Math.sin(rx);
      const cy = Math.cos(ry), sy = Math.sin(ry);
      const cz = Math.cos(rz), sz = Math.sin(rz);
      const r00 = cy * cz, r01 = -cy * sz, r02 = sy;
      const r10 = cx * sz + sx * sy * cz, r11 = cx * cz - sx * sy * sz, r12 = -sx * cy;
      const r20 = sx * sz - cx * sy * cz, r21 = sx * cz + cx * sy * sz, r22 = cx * cy;

      const scanTrap = (zoom: number, target: [number, number, number], useId: boolean) => {
        const ws = 1.0 / zoom;
        const log2Z = Math.log2(zoom);
        const fX = useId ? 0 : r02, fY = useId ? 0 : r12, fZ = useId ? 1 : r22;
        const cam: [number, number, number] = [target[0] - fX * (5 * ws), target[1] - fY * (5 * ws), target[2] - fZ * (5 * ws)];
        const traps: number[] = [];
        let deltaSum = 0, pairs = 0;
        let prevT = -1, prevTrap: number | null = null;
        for (let px = 450; px < 485; px += 1) {
          const uvx = (px / 1024 - 0.5) * (1024 / 737);
          const uvy = (1 - 368 / 737) - 0.5;
          const len = Math.hypot(uvx, uvy, 1.5);
          const vx = uvx / len, vy = uvy / len, vz = 1.5 / len;
          const rdx = useId ? vx : r00 * vx + r01 * vy + r02 * vz;
          const rdy = useId ? vy : r10 * vx + r11 * vy + r12 * vz;
          const rdz = useId ? vz : r20 * vx + r21 * vy + r22 * vz;
          let t = 0.25, hitTrap: number | null = null;
          for (let s = 0; s < 300; s++) {
            const thr = Math.max(5e-7, 0.0001 * t);
            const it = Math.min(80, 20 + Math.max(0, log2Z + Math.log2(5 / Math.max(0.25, t))) * (1 / Math.log2(1.75)));
            const cone = Math.max(0.0001 * t, 0.0003 * t);
            const p = vec3(cam[0] + rdx * t * ws, cam[1] + rdy * t * ws, cam[2] + rdz * t * ws);
            const res = getSierpinskiF32(p, 1.75, 0.0, 1.0, it, log2Z, cone, 4.0);
            if (res.x < thr) { hitTrap = res.y; break; }
            t += Math.max(thr * 0.25, res.x);
            if (t > 100 * Math.max(1, zoom)) break;
          }
          if (hitTrap !== null) {
            if (prevTrap !== null && Math.abs(t - prevT) < 0.05) {
              deltaSum += Math.abs(hitTrap - prevTrap);
              pairs++;
            }
            traps.push(hitTrap);
            prevT = t;
            prevTrap = hitTrap;
          } else {
            prevTrap = null;
          }
        }
        return {
          range: Math.max(...traps) - Math.min(...traps),
          avgDelta: deltaSum / Math.max(1, pairs),
        };
      };
      const t1 = scanTrap(1.0, [0, 0, 0], false);
      expect(t1.avgDelta).toBeLessThan(0.05);
      expect(t1.range).toBeGreaterThanOrEqual(0.2);
      const tDeep = scanTrap(1e7, [0.1, 0.1, -0.7745002138943389], true);
      expect(tDeep.avgDelta).toBeLessThan(0.05);
      expect(tDeep.range).toBeGreaterThanOrEqual(0.1);

      // 3. Sculpt controls (scale=1.25/2.0, twist=1.2, apexStretch=0.5/1.35, slicer) render cleanly
      const { vec2: v2s, vec3: v3s, vec4: v4s, mat3x3: m3s, renderFractalF32: runSierpF32 } = shaderSlimF32;
      const baseC = v3s(0.255, 0.824, 0.710);
      const accC = v3s(0.078, 0.400, 0.361);
      const rotDefault = m3s(r00, r10, r20, r01, r11, r21, r02, r12, r22);
      const o1x = splitOrigin3([-r02 * 5, -r12 * 5, -r22 * 5], v3s);
      for (const [scale, twist, apex, sliced] of [
        [1.75, 0.0, 1.0, 0.0],
        [2.0, 0.0, 1.0, 0.0],
        [1.25, 0.0, 1.0, 0.0],
        [1.75, 1.2, 1.0, 0.0],
        [1.75, 0.0, 1.35, 1.0],
      ] as const) {
        const px = runSierpF32(
          v2s(0.5, 0.5),
          v2s(800, 600),
          3,
          o1x.hi,
          o1x.lo,
          o1x.sub,
          1.0,
          0.0,
          rotDefault,
          0.0,
          0,
          v2s(0, 0),
          0,
          0.0,
          0,
          sierCfg.defaultInteractiveIterations,
          sierCfg.defaultSettledIterations,
          1.0,
          sierCfg.interactiveSteps,
          sierCfg.settledSteps,
          sierCfg.defaultInteractiveEpsilon,
          sierCfg.defaultSettledEpsilon,
          sliced,
          0.0,
          2,
          v4s(1.5, scale, twist, apex),
          baseC,
          accC,
          ...defaultRcArgs(v3s, v4s),
        );
        expect(px.every((c: number) => Number.isFinite(c) && c >= 0 && c <= 4)).toBe(true);
        expect(px.w).toBe(1.0);
      }
    }, 15000);

    it('specializes F32, DF64 SPLIT, and DF64 FMA shaders per fractal with compiler guards intact and exact parity + Mandelbulb integer/fractional powers', () => {
      const kernelNames = [
        'getMandelbulb',
        'getMengerSponge',
        'getJulia',
        'getSierpinski',
        'getMandelbox',
        'getApollonian',
      ];
      expect(getRenderFractalF32ForType(0)).toBe(getRenderFractalF32ForType(0));
      expect(getRenderFractalF32ForType(99)).toBe(getRenderFractalF32ForType(0));
      expect(getRenderFractalDf64ForType(0, false)).toBe(getRenderFractalDf64ForType(0, false));
      expect(getRenderFractalDf64ForType(0, true)).toBe(getRenderFractalDf64ForType(0, true));

      const deepTargets: Array<{ id: number; pos: [number, number, number]; zoom: number }> = [
        { id: 0, pos: [0.1, 0.1, -0.9854886466366202], zoom: 1e6 },
        { id: 1, pos: [-0.7315421429653923, 0.36328085691575723, -0.9434240754588102], zoom: 1e8 },
        { id: 2, pos: [0.25, 0.15, -0.5393705870205715], zoom: 5e4 },
        { id: 3, pos: [0.1, 0.1, -0.7745002138943389], zoom: 1e7 },
        { id: 4, pos: [-2.145892127139073, 0.26019568536178994, -5.9999814847852795], zoom: 5e5 },
        { id: 5, pos: [0.15, -0.1, -2.132288486113159], zoom: 1e7 },
      ];

      const {
        vec2: v2Ref,
        vec3: v3Ref,
        vec4: v4Ref,
        mat3x3: m3Ref,
        renderFractal: runDual,
      } = shaderF32;

      for (const { id, pos, zoom } of deepTargets) {
        const cfg = FRACTAL_CONFIGS[id.toString()];
        const f32Node = getRenderFractalF32ForType(id);
        const splitNode = getRenderFractalDf64ForType(id, false);
        const fmaNode = getRenderFractalDf64ForType(id, true);

        const codeF32 = getWgslCode(f32Node);
        const codeSplit = getWgslCode(splitNode);
        const codeFma = getWgslCode(fmaNode);

        expect(codeF32.trim().startsWith(`fn renderFractalF32_${id}(`)).toBe(true);
        expect(codeSplit.trim().startsWith(`fn renderFractalDf64_${id}(`)).toBe(true);
        expect(codeFma.trim().startsWith(`fn renderFractalDf64Fma_${id}(`)).toBe(true);

        // Dead kernels & helpers from other fractals are stripped while all fast-math guards stay intact
        for (let other = 0; other <= 5; other++) {
          if (other === id) continue;
          expect(codeF32).not.toContain(kernelNames[other]);
          expect(codeSplit).not.toContain(kernelNames[other]);
          expect(codeFma).not.toContain(kernelNames[other]);
        }
        if (id !== 0) {
          expect(codeF32).not.toContain('f32ComplexPowInt');
        }
        if (id !== 1) {
          expect(codeSplit).not.toContain('tfMengerFoldCoord');
          expect(codeFma).not.toContain('tfMengerFoldCoord');
        } else {
          expect(codeSplit).toContain('tfMengerFoldCoord');
          expect(codeSplit).toContain('dfBarrier(p0.x - trunc(p0.x), g)');
        }
        expect(codeF32).toContain('originHi + dfBarrier3(originLo + deltaFrac, zeroMask)');
        expect(codeF32).toContain('(bitcast<u32>(signedDist) & 0x7f800000u) == 0x7f800000u');
        expect(codeSplit).not.toMatch(/\bfma\s*\(/);
        expect(codeSplit).toContain('let al = dfBarrier(a - ah, g)');
        expect(codeFma).toContain('dfBarrier(fma(a, b, -p), g)');

        // Macro F32 parity vs megakernel renderFractal(precisionMode=0) (unsliced + sliced)
        const modF32 = getSpecF32Mod(id);
        for (const sliced of [0.0, 1.0]) {
          const macroCamZ = -5.0 / cfg.zoom;
          const oRef = splitOrigin3([0, 0, macroCamZ], v3Ref);
          const oSpec = splitOrigin3([0, 0, macroCamZ], modF32.vec3);
          const pxRef = runDual(
            v2Ref(0.5, 0.5), v2Ref(800, 600), id,
            oRef.hi, oRef.lo, oRef.sub,
            1 / cfg.zoom, Math.log2(cfg.zoom), m3Ref(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 0,
            v2Ref(0, 0), 0, 0.0, 0, cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 1.0,
            cfg.interactiveSteps, cfg.settledSteps, cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
            sliced, 0.0, 2, v4Ref(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
            v3Ref(0.8, 0.6, 0.5), v3Ref(0.7, 0.4, 0.2),
            ...defaultRcArgs(v3Ref, v4Ref)
          );
          const pxSpec = modF32[`renderFractalF32_${id}`](
            modF32.vec2(0.5, 0.5), modF32.vec2(800, 600), id,
            oSpec.hi, oSpec.lo, oSpec.sub,
            1 / cfg.zoom, Math.log2(cfg.zoom), modF32.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 0,
            modF32.vec2(0, 0), 0, 0.0, 0, cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 1.0,
            cfg.interactiveSteps, cfg.settledSteps, cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
            sliced, 0.0, 2, modF32.vec4(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
            modF32.vec3(0.8, 0.6, 0.5), modF32.vec3(0.7, 0.4, 0.2),
            ...defaultRcArgs(modF32.vec3, modF32.vec4)
          );
          for (let ch = 0; ch < 4; ch++) {
            expect(Math.abs(pxSpec[ch] - pxRef[ch])).toBeLessThan(1e-5);
          }
        }

        // Deep DF64 SPLIT & FMA parity vs megakernel renderFractal(precisionMode=1)
        const deepOrigin: [number, number, number] = [pos[0], pos[1], pos[2] - 5.0 / zoom];
        const oDeepRef = splitOrigin3(deepOrigin, v3Ref);
        const pxDeepRef = runDual(
          v2Ref(0.5, 0.5), v2Ref(800, 600), id,
          oDeepRef.hi, oDeepRef.lo, oDeepRef.sub,
          1 / zoom, Math.log2(zoom), m3Ref(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
          v2Ref(0, 0), 0, 0.0, 0, cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 1.0,
          cfg.interactiveSteps, cfg.settledSteps, cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
          id === 1 ? 1.0 : 0.0, 0.0, 2, v4Ref(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
          v3Ref(0.8, 0.6, 0.5), v3Ref(0.7, 0.4, 0.2),
          ...defaultRcArgs(v3Ref, v4Ref)
        );
        for (const [fnKey, useFmaFlag] of [
          [`renderFractalDf64_${id}`, false],
          [`renderFractalDf64Fma_${id}`, true],
        ] as const) {
          const modDf = getSpecDf64Mod(id, useFmaFlag);
          const oDeep = splitOrigin3(deepOrigin, modDf.vec3);
          const pxDeep = modDf[fnKey](
            modDf.vec2(0.5, 0.5), modDf.vec2(800, 600), id,
            oDeep.hi, oDeep.lo, oDeep.sub,
            1 / zoom, Math.log2(zoom), modDf.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
            modDf.vec2(0, 0), 0, 0.0, 0, cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 1.0,
            cfg.interactiveSteps, cfg.settledSteps, cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
            id === 1 ? 1.0 : 0.0, 0.0, 2, modDf.vec4(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
            modDf.vec3(0.8, 0.6, 0.5), modDf.vec3(0.7, 0.4, 0.2),
            ...defaultRcArgs(modDf.vec3, modDf.vec4)
          );
          for (let ch = 0; ch < 4; ch++) {
            expect(Math.abs(pxDeep[ch] - pxDeepRef[ch])).toBeLessThan(1e-5);
          }
        }
      }

      // Mandelbulb integer power=8 unrolled fast path + non-8 integer powers + fractional power vs CPU evalFractalDE64
      const modBulbF32 = getSpecF32Mod(0);
      const modBulbSplit = getSpecDf64Mod(0, false);
      const samplePt: [number, number, number] = [0.42, -0.31, -0.78];
      for (const power of [3.0, 5.0, 6.5, 8.0, 9.0, 12.0, 16.0]) {
        const cpuDe = evalFractalDE64(0, samplePt, { param1: power, param2: 0.0, param3: 0.0 }, 16);
        const f32Res = modBulbF32.getMandelbulbF32(
          modBulbF32.vec3(...samplePt), power, 0.0, 0.0, 16.0, 0.0, 0.0, 64.0
        );
        const oPt = splitOrigin3(samplePt, modBulbSplit.vec3);
        const dfRes = modBulbSplit.getMandelbulbDf64(
          modBulbSplit.df3(oPt.hi, oPt.lo), power, 0.0, 0.0, 16.0, 0.0, 0.0, 64.0, 0.0
        );
        expect(Number.isFinite(f32Res.x)).toBe(true);
        expect(Number.isFinite(dfRes.x)).toBe(true);
        expect(Math.abs(f32Res.x - cpuDe)).toBeLessThan(1e-4);
        expect(Math.abs(dfRes.x - cpuDe)).toBeLessThan(1e-4);
      }
    }, 20000);

    it('matches interactive vs settled lighting brightness and determinism across Mandelbulb center grid', () => {
      const cfg = FRACTAL_CONFIGS['0'];
      const modBulb = getSpecF32Mod(0);
      const { vec2: v2Slim, vec3: v3Slim, vec4: v4Slim, mat3x3: m3Slim, renderFractalF32: runSlim } = shaderSlimF32;

      const zoom = 1.2;
      const origin: [number, number, number] = [0, 0, -5.0 / zoom];
      const luma = (px: { x: number; y: number; z: number }) => 0.2126 * px.x + 0.7152 * px.y + 0.0722 * px.z;

      const evalGrid = (
        runner: (...args: any[]) => any,
        v2: (...a: any[]) => any,
        v3: (...a: any[]) => any,
        v4: (...a: any[]) => any,
        m3: (...a: any[]) => any,
        interacting: number,
        settleTime: number,
        sampleIndex: number,
        renderFlags: number,
      ) => {
        const o = splitOrigin3(origin, v3);
        const rc = [...defaultRcArgs(v3, v4).slice(0, 6), renderFlags];
        const lumas: number[] = [];
        const pixels: [number, number, number, number][] = [];
        for (let gy = 0; gy < 5; gy++) {
          for (let gx = 0; gx < 5; gx++) {
            const px = runner(
              v2(0.38 + gx * 0.06, 0.38 + gy * 0.06),
              v2(420, 640),
              0,
              o.hi,
              o.lo,
              o.sub,
              1 / zoom,
              Math.log2(zoom),
              m3(1, 0, 0, 0, 1, 0, 0, 0, 1),
              0.0,
              0,
              v2(0, 0),
              sampleIndex,
              interacting,
              0,
              cfg.defaultInteractiveIterations,
              cfg.defaultSettledIterations,
              settleTime,
              cfg.interactiveSteps,
              cfg.settledSteps,
              cfg.defaultInteractiveEpsilon,
              cfg.defaultSettledEpsilon,
              0.0,
              0.0,
              2,
              v4(1.5, cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3),
              v3(0.8, 0.6, 0.5),
              v3(0.7, 0.4, 0.2),
              ...rc,
            );
            pixels.push([px.x, px.y, px.z, px.w]);
            if (px.w > 0.5) {
              lumas.push(luma(px));
            }
          }
        }
        const meanLuma = lumas.reduce((sum, v) => sum + v, 0) / lumas.length;
        return { lumas, meanLuma, pixels };
      };

      const specInt0 = evalGrid(modBulb.renderFractalF32_0, modBulb.vec2, modBulb.vec3, modBulb.vec4, modBulb.mat3x3, 1.0, 0.0, 0, 1);
      const specInt1 = evalGrid(modBulb.renderFractalF32_0, modBulb.vec2, modBulb.vec3, modBulb.vec4, modBulb.mat3x3, 1.0, 0.0, 1, 1);
      const specInt2 = evalGrid(modBulb.renderFractalF32_0, modBulb.vec2, modBulb.vec3, modBulb.vec4, modBulb.mat3x3, 1.0, 0.0, 2, 1);
      const specSet = evalGrid(modBulb.renderFractalF32_0, modBulb.vec2, modBulb.vec3, modBulb.vec4, modBulb.mat3x3, 0.0, 1.0, 0, 1);
      const specAoOff = evalGrid(modBulb.renderFractalF32_0, modBulb.vec2, modBulb.vec3, modBulb.vec4, modBulb.mat3x3, 1.0, 0.0, 0, 2);

      const slimInt = evalGrid(runSlim, v2Slim, v3Slim, v4Slim, m3Slim, 1.0, 0.0, 0, 1);
      const slimSet = evalGrid(runSlim, v2Slim, v3Slim, v4Slim, m3Slim, 0.0, 1.0, 0, 1);

      expect(specInt0.lumas.length).toBeGreaterThan(10);
      expect(specSet.lumas.length).toBeGreaterThan(10);

      // No +45% drag washout: interactive brightness stays closely aligned with settled
      const specRatio = specInt0.meanLuma / specSet.meanLuma;
      const slimRatio = slimInt.meanLuma / slimSet.meanLuma;
      expect(specRatio).toBeGreaterThan(0.85);
      expect(specRatio).toBeLessThan(1.20);
      expect(slimRatio).toBeGreaterThan(0.85);
      expect(slimRatio).toBeLessThan(1.20);

      // Zero IGN noise while dragging: sample indices 0, 1, 2 match identically
      for (let i = 0; i < specInt0.pixels.length; i++) {
        for (let ch = 0; ch < 4; ch++) {
          expect(specInt1.pixels[i][ch]).toBe(specInt0.pixels[i][ch]);
          expect(specInt2.pixels[i][ch]).toBe(specInt0.pixels[i][ch]);
        }
      }

      // Interactive deterministic AO engages when bit 0 is set (AO off must be brighter)
      expect(specAoOff.meanLuma).toBeGreaterThan(specInt0.meanLuma);
    }, 20000);

    it('enforces bounding-sphere early exit, slicerInv/ViewPeel safety, and Apollonian infinite domain', () => {
      const { vec2, vec3, vec4, mat3x3, renderFractal: runDual } = shaderF32;
      const skyRgb: [number, number, number] = [0.11, 0.22, 0.33];
      const rcWithSky = (flags: number) => [
        vec4(0.48507125, 0.72760688, -0.48507125, 0.65),
        vec4(0.22, 0.13, 32.0, 0.12),
        vec4(1.35, 0.15, 0.06, 0.0),
        vec4(0.25, 5.5, 0.88, 1.0),
        vec3(0, 0, 0),
        vec3(...skyRgb),
        flags,
      ];
      const idMat = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
      const lookAwayMat = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, -1);

      // Miss rays across all 5 finite fractals (including extreme params, slicerInv, View Peel, and sphere-behind-ray)
      const missCases: Array<{
        id: number;
        cam: [number, number, number];
        zoom: number;
        uv: [number, number];
        rot: any;
        params: [number, number, number, number];
        slicer: [number, number, number];
        flags: number;
      }> = [
        { id: 0, cam: [0, 0, -5], zoom: 1.0, uv: [0.02, 0.02], rot: idMat, params: [1.5, 1.5, 1.57, -1.0], slicer: [0, 0, 2], flags: 3 },
        { id: 0, cam: [0, 0, -5], zoom: 1.0, uv: [0.5, 0.5], rot: lookAwayMat, params: [1.5, 8.0, 0.0, 1.0], slicer: [1, 0, 2], flags: 7 },
        { id: 1, cam: [0, 0, -5], zoom: 1.0, uv: [0.02, 0.02], rot: idMat, params: [1.5, 3.48, 1.0, 0.0], slicer: [1, 0, 3], flags: 7 },
        { id: 2, cam: [0, 0, -5], zoom: 1.0, uv: [0.02, 0.02], rot: idMat, params: [1.5, 0.1, -0.8, 0.156], slicer: [1, 0, 2], flags: 7 },
        { id: 3, cam: [0, 0, -5], zoom: 1.0, uv: [0.02, 0.02], rot: idMat, params: [1.5, 1.75, 0.0, 1.5], slicer: [0, 0, 2], flags: 3 },
        { id: 4, cam: [0, 0, -40], zoom: 0.125, uv: [0.02, 0.02], rot: idMat, params: [1.5, 1.65, 0.01, 1.65], slicer: [0, 0, 2], flags: 3 },
      ];
      for (const mc of missCases) {
        const cfg = FRACTAL_CONFIGS[mc.id.toString()];
        const o = splitOrigin3(mc.cam, vec3);
        const px = runDual(
          vec2(...mc.uv), vec2(800, 600), mc.id,
          o.hi, o.lo, o.sub,
          1 / mc.zoom, Math.log2(mc.zoom), mc.rot, 0.0, 0,
          vec2(0, 0), 0, 0.0, 0,
          cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 1.0,
          cfg.interactiveSteps, cfg.settledSteps,
          cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
          mc.slicer[0], mc.slicer[1], mc.slicer[2],
          vec4(...mc.params), vec3(0.8, 0.6, 0.5), vec3(0.7, 0.4, 0.2),
          ...rcWithSky(mc.flags),
        );
        expect(px.x).toBeCloseTo(skyRgb[0], 5);
        expect(px.y).toBeCloseTo(skyRgb[1], 5);
        expect(px.z).toBeCloseTo(skyRgb[2], 5);
        expect(px.w).toBe(1.0);
      }

      // Extreme-parameter hit cases remain unclipped across bounding spheres:
      // Mandelbulb power=1.5, Sierpinski apexStretch=1.5, Mandelbox scale=1.65/minR=0.01
      const hitCases: Array<{
        id: number;
        cam: [number, number, number];
        zoom: number;
        params: [number, number, number, number];
      }> = [
        { id: 0, cam: [0, 0, -5], zoom: 1.0, params: [1.5, 1.5, 1.57, 0.0] },
        { id: 0, cam: [0, 0, -5], zoom: 1.0, params: [1.5, 8.0, 0.0, 1.0] },
        { id: 3, cam: [0, 0, -5], zoom: 1.0, params: [1.5, 1.75, 0.0, 1.5] },
        { id: 4, cam: [0, 0, -5 / 0.15], zoom: 0.15, params: [1.5, 1.65, 0.01, 1.65] },
      ];
      for (const hc of hitCases) {
        const cfg = FRACTAL_CONFIGS[hc.id.toString()];
        const o = splitOrigin3(hc.cam, vec3);
        const px = runDual(
          vec2(0.5, 0.5), vec2(800, 600), hc.id,
          o.hi, o.lo, o.sub,
          1 / hc.zoom, Math.log2(hc.zoom), idMat, 0.0, 0,
          vec2(0, 0), 0, 0.0, 0,
          cfg.defaultInteractiveIterations, cfg.defaultSettledIterations, 1.0,
          cfg.interactiveSteps, cfg.settledSteps,
          cfg.defaultInteractiveEpsilon, cfg.defaultSettledEpsilon,
          0.0, 0.0, 2,
          vec4(...hc.params), vec3(0.8, 0.6, 0.5), vec3(0.7, 0.4, 0.2),
          ...rcWithSky(3),
        );
        expect(px.x + px.y + px.z).not.toBeCloseTo(skyRgb[0] + skyRgb[1] + skyRgb[2], 2);
      }

      // Apollonian (5) specialized shaders omit bounding-sphere intersection completely
      const apolF32Code = getWgslCode(getRenderFractalF32ForType(5));
      const apolDf64Code = getWgslCode(getRenderFractalDf64ForType(5, false));
      expect(apolF32Code).not.toContain('bsRPadded');
      expect(apolDf64Code).not.toContain('bsRPadded');
    }, 15000);

    it('verifies Wave 1 kernel optimizations: Menger early-out, Sierpinski/Mandelbox length parity & cone gating, Julia derivSq, dfBoxFold1, and SPLIT/FMA vector mul', () => {
      const {
        vec2,
        vec3,
        df3,
        tf,
        getMengerSpongeF32,
        getMengerSpongeTf,
        getSierpinskiF32,
        getSierpinskiDf64,
        getMandelboxDf64,
        getJuliaF32,
        getJuliaDf64,
        hubbardDouadyDist,
        hubbardDouadyDistWithScale,
        dfBoxFold1,
        df3Length,
        df3MulF32,
        df3MulDf,
        tfMulF32,
      } = shaderF32;

      // 1. Menger monotonic early-out + incremental log2S + gated exp2 across exterior & cone regimes
      for (const pt of [[0, 0, -2.5], [1 / 3, 1 / 3, 0], [0.85, 0.85, 0.85], [0.35, -0.25, 0.65]] as [number, number, number][]) {
        const cpuD = evalFractalDE64(1, pt, { param1: 3.48, param2: 1.0, param3: 0.0 }, 10.0);
        const f32D = getMengerSpongeF32(vec3(...pt), 3.48, 1.0, 0.0, 10.0, 0.0, 0.0, 16.0);
        const tfD = getMengerSpongeTf(vec3(...pt), vec3(0, 0, 0), vec3(0, 0, 0), vec3(0, 0, 0), 3.48, 1.0, 0.0, 10.0, 0.0, 0.0, 8.0, 0.0);
        expect(Math.abs(f32D.x - cpuD)).toBeLessThan(1e-4);
        expect(Math.abs(tfD.x - cpuD)).toBeLessThan(1e-5);
      }
      // Menger cone fade spanning below log2HalfKCone, inside (log2HalfKCone, log2KCone), and >= log2KCone
      for (const coneW of [1e-4, 0.05, 0.35, 2.5]) {
        const mf = getMengerSpongeF32(vec3(0.75, 0.75, 0.75), 3.0, 1.0, 0.0, 14.0, 0.0, coneW, 8.0);
        const mt = getMengerSpongeTf(vec3(0.75, 0.75, 0.75), vec3(0, 0, 0), vec3(0, 0, 0), vec3(0, 0, 0), 3.0, 1.0, 0.0, 14.0, 0.0, coneW, 8.0, 0.0);
        expect(Number.isFinite(mf.x) && mf.y >= 0 && mf.y <= 1).toBe(true);
        expect(Number.isFinite(mt.x) && mt.y >= 0 && mt.y <= 1).toBe(true);
      }

      // 2. Sierpinski & Mandelbox: length(z.hi + z.lo) matches df3Length within < 1e-6, plus blendW == 0 cone termination
      for (const sampleVec of [
        [0.42, -0.31, 0.58],
        [18.2, -12.4, 9.7],
        [-3.125, 2.75, -1.5],
      ] as [number, number, number][]) {
        const o = splitOrigin3(sampleVec, vec3);
        const d3 = df3(o.hi, o.lo);
        const lenDf = df3Length(d3, 0);
        const lenFast = Math.hypot(
          Math.fround(o.hi.x + o.lo.x),
          Math.fround(o.hi.y + o.lo.y),
          Math.fround(o.hi.z + o.lo.z),
        );
        expect(Math.abs(lenFast - (lenDf.x + lenDf.y)) / Math.max(1e-12, lenDf.x + lenDf.y)).toBeLessThan(1e-6);
      }
      // Sierpinski bandpass & cone cutoff (blendW == 0 and blendW in (0, 1))
      for (const coneW of [1e-4, 0.002, 0.05, 0.25]) {
        const sf = getSierpinskiF32(vec3(0.5, 0.5, 0.5), 1.75, 0.35, 1.25, 24.0, 2.0, coneW, 4.0);
        const sd = getSierpinskiDf64(df3(vec3(0.5, 0.5, 0.5), vec3(0, 0, 0)), 1.75, 0.35, 1.25, 24.0, 2.0, coneW, 4.0, 0.0);
        expect(Math.abs(sf.x - sd.x)).toBeLessThan(1e-4);
        expect(Math.abs(sf.y - sd.y)).toBeLessThan(1e-3);
      }
      const mbxZeroBlend = getMandelboxDf64(df3(vec3(0.5, 0.3, -0.4), vec3(0, 0, 0)), 2.0, 0.135, 1.0, 26.0, 0.0, 0.08, 24.0, 0.0);
      expect(Number.isFinite(mbxZeroBlend.x) && mbxZeroBlend.x >= 0).toBe(true);

      // 3. dfBoxFold1 collapsed branch parity across <-1, [-1, 1], >1, and ±1.0 ± lo boundaries
      for (const [hi, lo] of [
        [1.5, 1e-8],
        [1.0, 1e-7],
        [1.0, -1e-7],
        [0.42, -2e-8],
        [-1.0, 1e-7],
        [-1.0, -1e-7],
        [-1.75, -3e-8],
      ]) {
        const fh = Math.fround(hi);
        const fl = Math.fround(lo);
        const folded = dfBoxFold1(vec2(fh, fl), 0.0);
        const v = fh + fl;
        const expected = v > 1.0 ? 2.0 - v : v < -1.0 ? -2.0 - v : v;
        expect(Math.abs((folded.x + folded.y) - expected)).toBeLessThan(1e-12);
      }

      // 4. Julia F32 derivSq & hubbardDouadyDistWithScale parity
      expect(
        hubbardDouadyDistWithScale(1.35, 0.0, 12.0, 0.0, 1.35, 3.0, Math.pow(2, 3.0), 0.4, 0.15, 2.2, 2.05, 0),
      ).toBe(hubbardDouadyDist(1.35, 0.0, 12.0, 0.0, 1.35, 3.0, 0.4, 0.15, 2.2, 2.05, 0));
      expect(
        hubbardDouadyDistWithScale(1.35, 0.0, 12.0, 60.0, 1.35, 10.0, Math.pow(2, 10.0), 0.4, 0.15, 2.2, 2.05, 0),
      ).toBe(hubbardDouadyDist(1.35, 0.0, 12.0, 60.0, 1.35, 10.0, 0.4, 0.15, 2.2, 2.05, 0));
      const jCritF32 = getJuliaF32(vec3(0, 0, 0), vec3(0, 0, 0), 40.0, 0.0, 0.0, 256.0);
      expect(Number.isFinite(jCritF32.x) && jCritF32.x <= -1.99).toBe(true);
      const jDeepF32 = getJuliaF32(vec3(-1.01, -0.09, 0.0), vec3(-0.8, 0.156, 0.1), 160.0, Math.log2(1e4), 0.0, 256.0);
      const jDeepDf = getJuliaDf64(df3(vec3(-1.01, -0.09, 0.0), vec3(0, 0, 0)), vec3(-0.8, 0.156, 0.1), 160.0, Math.log2(1e4), 0.0, 96.0, 0.0);
      expect(Math.abs(jDeepF32.x - jDeepDf.x)).toBeLessThan(Math.max(1e-2, Math.abs(jDeepDf.x) * 5e-3));

      // 5. Hoisted SPLIT vs FMA parity for df3MulF32, df3MulDf, and tfMulF32
      const modFma = shaderDf64Fma;
      const va = [1.234567890123, -0.987654321098, 3.141592653589] as [number, number, number];
      const oa = splitOrigin3(va, vec3);
      const oaf = splitOrigin3(va, modFma.vec3);
      const [bh, bl] = split3Limbs(Math.E);
      const mulF32Split = df3MulF32(df3(oa.hi, oa.lo), bh, 0);
      const mulF32Fma = modFma.df3MulF32(modFma.df3(oaf.hi, oaf.lo), bh, 0);
      const mulDfSplit = df3MulDf(df3(oa.hi, oa.lo), vec2(bh, bl), 0);
      const mulDfFma = modFma.df3MulDf(modFma.df3(oaf.hi, oaf.lo), modFma.vec2(bh, bl), 0);
      for (let ax = 0; ax < 3; ax++) {
        expect(Math.abs((mulF32Split.hi[ax] + mulF32Split.lo[ax]) - (mulF32Fma.hi[ax] + mulF32Fma.lo[ax]))).toBeLessThan(1e-13);
        expect(Math.abs((mulDfSplit.hi[ax] + mulDfSplit.lo[ax]) - (mulDfFma.hi[ax] + mulDfFma.lo[ax]))).toBeLessThan(1e-13);
      }
      const tfSplit = tfMulF32(tf(oa.hi.x, oa.lo.x, oa.sub.x), Math.fround(3.48), 0);
      const tfFma = modFma.tfMulF32(modFma.tf(oaf.hi.x, oaf.lo.x, oaf.sub.x), Math.fround(3.48), 0);
      expect(Math.abs((tfSplit.x + tfSplit.y + tfSplit.z) - (tfFma.x + tfFma.y + tfFma.z))).toBeLessThan(1e-13);
    }, 15000);

    it('verifies 1-axis Menger TF72 slicer, VGPR variable elimination, and per-fractal dead WGSL helper pruning', () => {
      const { vec2, vec3, vec4, mat3x3, renderFractal: runDual } = shaderF32;

      // 1. Menger TF72 1-axis slicer at 1e10x across all 3 axes and slicerInv modes
      const zoom = 1e10;
      const mengerCam: [number, number, number] = [-0.7315421429653923, 0.36328085691575723, -0.9434240754588102 - 5.0 / zoom];
      const modMengerSplit = getSpecDf64Mod(1, false);
      for (const axis of [0, 1, 2]) {
        for (const flags of [3, 7]) {
          const oDual = splitOrigin3(mengerCam, vec3);
          const oSpec = splitOrigin3(mengerCam, modMengerSplit.vec3);
          const pxDual = runDual(
            vec2(0.5, 0.5), vec2(800, 600), 1,
            oDual.hi, oDual.lo, oDual.sub,
            1 / zoom, Math.log2(zoom), mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
            vec2(0, 0), 0, 0.0, 0, 10, 14, 1.0, 80, 240, 0.0005, 0.0001,
            1.0, -0.943424, axis, vec4(1.5, 3.48, 1.0, 0.0), vec3(0.35, 0.56, 0.57), vec3(0.1, 0.48, 0.74),
            ...defaultRcArgs(vec3, vec4).slice(0, 6), flags,
          );
          const pxSpec = modMengerSplit.renderFractalDf64_1(
            modMengerSplit.vec2(0.5, 0.5), modMengerSplit.vec2(800, 600), 1,
            oSpec.hi, oSpec.lo, oSpec.sub,
            1 / zoom, Math.log2(zoom), modMengerSplit.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1), 0.0, 1,
            modMengerSplit.vec2(0, 0), 0, 0.0, 0, 10, 14, 1.0, 80, 240, 0.0005, 0.0001,
            1.0, -0.943424, axis, modMengerSplit.vec4(1.5, 3.48, 1.0, 0.0), modMengerSplit.vec3(0.35, 0.56, 0.57), modMengerSplit.vec3(0.1, 0.48, 0.74),
            ...defaultRcArgs(modMengerSplit.vec3, modMengerSplit.vec4).slice(0, 6), flags,
          );
          for (let ch = 0; ch < 4; ch++) {
            expect(Math.abs(pxSpec[ch] - pxDual[ch])).toBeLessThan(1e-5);
          }
        }
      }

      // 2. Removed redundant VGPR variables across all shaders
      for (const src of [wgslCode, wgslF32Code, wgslDf64Code]) {
        for (const removedVar of ['stepIdx', 'hasValidLastDist', 'isHit', 'lastIterFloat', 'bestIterFloat', 'var d1:', 'var d2:', 'var d3:', 'var d4:']) {
          expect(src).not.toContain(removedVar);
        }
      }

      // 3. Per-fractal dead helper & stepper specialization pruning
      for (let id = 0; id <= 5; id++) {
        const f32Code = getWgslCode(getRenderFractalF32ForType(id));
        const df64Code = getWgslCode(getRenderFractalDf64ForType(id, false));

        // Specialized production shaders strip 15-arg unit-test dispatchers
        expect(f32Code).not.toContain('fn getFractalDataF32(');
        expect(df64Code).not.toContain('fn getFractalDataDf64(');

        if (id === 1 || id === 3 || id === 4 || id === 5) {
          expect(f32Code).not.toContain('hubbardDouadyDist');
          expect(df64Code).not.toContain('hubbardDouadyDist');
        } else {
          expect(f32Code).toContain('hubbardDouadyDist');
          expect(df64Code).toContain('hubbardDouadyDist');
        }

        if (id === 1 || id === 2 || id === 4) {
          expect(df64Code).not.toContain('dfSinCos');
        } else {
          expect(df64Code).toContain('dfSinCos');
        }

        if (id !== 0) {
          expect(df64Code).not.toContain('dfComplexPowInt');
          expect(df64Code).not.toContain('dfAtan2');
          expect(df64Code).not.toContain('dfExp');
          expect(df64Code).not.toContain('dfLog(');
        }

        if (id === 1) {
          expect(df64Code).not.toContain('makePointDf');
        } else {
          expect(df64Code).toContain('makePointDf');
        }

        if (id === 1 || id === 3 || id === 5) {
          expect(f32Code).not.toContain('localLip');
          expect(df64Code).not.toContain('localLip');
        }
        if (id === 5) {
          expect(f32Code).not.toContain('wasOverRelaxed');
          expect(df64Code).not.toContain('wasOverRelaxed');
          expect(f32Code).not.toContain('relaxCooldown');
          expect(df64Code).not.toContain('relaxCooldown');
        }
      }
    }, 15000);

    it('guards slicer empty-halfspace skips against phantom exhaustion hits, preserves TF72 3rd-limb slicer precision, and assembles all regimes cleanly', () => {
      // 1. Direct assembleFractalShader() smoke check across all 3 regimes
      const assembledF32 = assembleFractalShader({ regime: 'f32' });
      const assembledDf64 = assembleFractalShader({ regime: 'df64' });
      const assembledDual = assembleFractalShader({ regime: 'dual' });
      expect(assembledF32).toContain('fn renderFractalF32(');
      expect(assembledDf64).toContain('fn renderFractalDf64(');
      expect(assembledDual).toContain('fn renderFractal(');
      expect(assembledDual).toContain('skippedSlicer');
      expect(assembledF32).toContain('if (!skippedSlicer)');
      expect(assembledDf64).toContain('if (!skippedSlicer && totalDist >= minHitDist && dist >= 0.0)');

      // 2. Regression: Apollonian View Peel (zoom=1.5, axis=3, offset=0, steps=128, focal=1.5)
      //    must produce zero phantom exhaustion hits from skipped empty-halfspace air.
      const instrumentedWgsl = replaceRequired(
        assembledDual,
        'bestStepCount = stepCount;',
        'bestStepCount = stepCount;\n            if (skippedSlicer) { return vec4<f32>(9.0, 0.0, 9.0, 1.0); }',
        'skippedSlicer sentinel',
      );
      expect(instrumentedWgsl).toContain('return vec4<f32>(9.0, 0.0, 9.0, 1.0)');
      const instMod = compileWGSLModule(instrumentedWgsl, { f32Mode: true });
      const idMat = instMod.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
      const oCam = splitOrigin3([0, 0, -3.3333333333333335], instMod.vec3);
      for (const [focal, steps] of [[1.5, 128], [0.7, 64]] as const) {
        let phantomHits = 0;
        for (let i = 0; i <= 20; i++) {
          const u = i / 20;
          for (let j = 0; j <= 10; j++) {
            const v = j / 10;
            const px = instMod.renderFractal(
              instMod.vec2(u, v),
              instMod.vec2(1280, 720),
              5,
              oCam.hi,
              oCam.lo,
              oCam.sub,
              1 / 1.5,
              Math.log2(1.5),
              idMat,
              0.0,
              0,
              instMod.vec2(0, 0),
              0,
              1.0,
              0,
              14,
              14,
              0.0,
              steps,
              steps,
              0.0005,
              0.0001,
              1.0,
              0.0,
              3,
              instMod.vec4(focal, 1.0, 0.0, 0.0),
              instMod.vec3(0.8, 0.2, 0.2),
              instMod.vec3(0.2, 0.2, 0.8),
              instMod.vec4(0.485, 0.728, -0.485, 0.65),
              instMod.vec4(0.22, 0.13, 32, 0.12),
              instMod.vec4(1.35, 0.15, 0.0, 0.0),
              instMod.vec4(0, 5.5, 0.88, 1.0),
              instMod.vec3(0, 0, 0),
              instMod.vec3(0, 0, 0),
              1,
            );
            if (px.x === 9.0 && px.y === 0.0 && px.z === 9.0) {
              phantomHits++;
            }
          }
        }
        expect(phantomHits).toBe(0);
      }

      // 3. Regression: WGSL_SLICER_CSG_TF_1AXIS subtracts slicerOffset before accumulating oSubA + dFracA
      //    so the 3rd limb survives at 1e13x zoom even when oHiA + oLoA spans >48 bits.
      const tfProbeCode = `
        ${WGSL_SHARED_CONSTANTS}
        ${buildDf64Helpers(false)}
        fn evalTf1AxisPlaneFrac(originHi: vec3<f32>, originLo: vec3<f32>, originSub: vec3<f32>, deltaFrac: vec3<f32>, slicerOffset: f32, slicerAxis: i32, zeroMask: u32) -> vec2<f32> {
          ${(wgslDf64Code.match(/let oHiA = [\s\S]*?let planeFrac = [^\n]+;/) ?? [''])[0]}
          return planeFrac;
        }
      `;
      expect(tfProbeCode).toContain('hiMinusOff');
      const tfMod = compileWGSLModule(tfProbeCode, { f32Mode: true });
      const oHi = tfMod.vec3(Math.fround(1.0), 0.0, 0.0);
      const oLo = tfMod.vec3(Math.fround(5.9604645e-8), 0.0, 0.0);
      const oSub = tfMod.vec3(Math.fround(3.45e-15), 0.0, 0.0);
      const dFrac = tfMod.vec3(Math.fround(1e-8), 0.0, 0.0);
      const gotFrac = tfMod.evalTf1AxisPlaneFrac(oHi, oLo, oSub, dFrac, Math.fround(1.0), 0, 0);
      const exactFrac = Math.fround(5.9604645e-8) + Math.fround(3.45e-15) + Math.fround(1e-8);
      expect(Math.abs((gotFrac.x + gotFrac.y) - exactFrac)).toBeLessThan(1e-18);
    });

    it('preserves strict numerical parity for df64/TF72 zero-loss fast paths across Julia, Mandelbulb, Sierpinski, Mandelbox, and Menger', () => {
      // 1. Structural assertions on optimized kernels
      expect(wgslDf64Code).toContain('var derivSq');
      expect(wgslDf64Code).not.toContain('2.0 * sqrt(r2Approx) * derivative');
      expect(wgslF32Code).toContain('p2 > 4.84');
      expect(wgslDf64Code).toContain('p2 > 4.84');
      expect(wgslF32Code).toContain('p2 > 4.0');
      expect(wgslDf64Code).toContain('p2 > 4.0');
      expect(wgslDf64Code).toContain('1e-5 * (abs(zx.x) + abs(zy.x)) + 1e-30');
      expect(wgslDf64Code).toContain('fixR2.x * 1.02 + 1e-5');
      expect(wgslDf64Code).toContain('minR2.x * 0.98 - 1e-5');
      expect(wgslDf64Code).toContain('tfSplitScale');
      expect(wgslDf64Code).toContain('earlyOutScale');
      expect(wgslF32Code).toContain('earlyOutScale');
      expect(wgslDf64Code).not.toMatch(/\bfma\s*\(/);
      expect(wgslDf64FmaCode).toMatch(/\bfma\s*\(/);

      // 2. Numerical parity (f32Mode DF64/TF72 vs float64 CPU DE & reference DF64)
      const { vec3, df3, getJuliaDf64, getMandelbulbDf64, getSierpinskiDf64, getMandelboxDf64, getMengerSpongeTf } = shaderF32;
      const modFma = shaderDf64Fma;

      // Julia df64 derivSq: macro + deep zoom + near-origin critical orbit
      for (const [pt, zoom, iter] of [
        [[0.24, -0.18, 0.15], 1.0, 28.0],
        [[0.24, -0.18, 0.15], 1e8, 48.0],
        [[0.0, 0.0, 0.0], 1.0, 12.0],
        [[2.35, -0.1, 0.1], 1.0, 12.0],
      ] as Array<[[number, number, number], number, number]>) {
        const o = splitOrigin3(pt, vec3);
        const oFma = splitOrigin3(pt, modFma.vec3);
        const got = getJuliaDf64(df3(o.hi, o.lo), vec3(-0.8, 0.156, 0.1), iter, Math.log2(zoom), 0.0, 96.0, 0);
        const gotFma = modFma.getJuliaDf64(modFma.df3(oFma.hi, oFma.lo), modFma.vec3(-0.8, 0.156, 0.1), iter, Math.log2(zoom), 0.0, 96.0, 0);
        const ref = evalFractalDE64(2, pt, { param1: 0.1, param2: -0.8, param3: 0.156 }, iter) * zoom;
        expect(Number.isFinite(got.x)).toBe(true);
        expect(Math.abs(got.x - ref)).toBeLessThan(Math.max(1e-3, Math.abs(ref) * 1e-3));
        expect(Math.abs(gotFma.x - got.x)).toBeLessThan(Math.max(1e-3, Math.abs(got.x) * 1e-3));
      }

      // Mandelbulb deferred pLen sqrt (inside and right across 2.2^2 = 4.84 boundary)
      for (const pt of [[0.3, -0.2, -0.8], [2.19, 0.0, 0.0], [2.21, 0.0, 0.0], [0.1, 0.1, -0.9854886466366202]] as Array<[number, number, number]>) {
        const o = splitOrigin3(pt, vec3);
        const got = getMandelbulbDf64(df3(o.hi, o.lo), 8.0, 0.0, 0.0, 10.0, 0.0, 0.0, 96.0, 0);
        const ref = evalFractalDE64(0, pt, { param1: 8.0, param2: 0.0, param3: 0.0 }, 10.0);
        expect(Math.abs(got.x - ref)).toBeLessThan(Math.max(1e-4, Math.abs(ref) * 1e-3));
      }

      // Sierpinski df64 fold-plane fast sign filter: test points RIGHT ON x+y=0, x+z=0, y+z=0 with sub-ULP offsets
      for (const pt of [
        [0.5, -0.5 + 1e-10, 0.3],
        [0.5, -0.5 - 1e-10, 0.3],
        [0.4, 0.25, -0.4 + 1e-10],
        [0.4, 0.25, -0.4 - 1e-10],
        [0.2, 0.35, -0.35 + 1e-10],
        [0.2, 0.35, -0.35 - 1e-10],
        [1.0, 1.0, 1.0],
      ] as Array<[number, number, number]>) {
        const o = splitOrigin3(pt, vec3);
        const got = getSierpinskiDf64(df3(o.hi, o.lo), 1.75, 0.0, 1.0, 18.0, 0.0, 0.0, 4.0, 0);
        const ref = evalFractalDE64(3, pt, { param1: 1.75, param2: 0.0, param3: 1.0 }, 18.0);
        expect(Number.isFinite(got.x)).toBe(true);
        expect(Math.abs(got.x - ref)).toBeLessThan(Math.max(1e-4, Math.abs(ref) * 1e-3));
      }

      // Mandelbox df64 sphere-fold annulus guard: strictly inside minR2, on minR2, mid-annulus, on fixR2, outside fixR2
      const mbxMinR = 0.25;
      const mbxFixR = 1.0;
      for (const pt of [
        [0.05, 0.05, 0.05], // strictly inside minR2 (0.0075 < 0.0625)
        [mbxMinR - 1e-7, 0.0, 0.0],
        [mbxMinR + 1e-7, 0.0, 0.0],
        [0.6, 0.1, -0.1], // mid-annulus
        [mbxFixR - 1e-7, 0.0, 0.0],
        [mbxFixR + 1e-7, 0.0, 0.0],
        [1.8, -1.6, 0.9], // box-folded to within annulus / outside
      ] as Array<[number, number, number]>) {
        const o = splitOrigin3(pt, vec3);
        const got = getMandelboxDf64(df3(o.hi, o.lo), 2.0, mbxMinR, mbxFixR, 18.0, 0.0, 0.0, 48.0, 0);
        const ref = evalFractalDE64(4, pt, { param1: 2.0, param2: mbxMinR, param3: mbxFixR }, 18.0);
        expect(Number.isFinite(got.x)).toBe(true);
        expect(Math.abs(got.x - ref)).toBeLessThan(Math.max(1e-4, Math.abs(ref) * 2e-3));
      }

      // Menger TF72 hoisted tfSplitScale & earlyOutScale parity across SPLIT, FMA, and CPU at 1e12x
      const mengerPt: [number, number, number] = [-0.7315421429653923, 0.36328085691575723, -0.9434240754588102];
      const fScale = Math.fround(3.48);
      const om = splitOrigin3(mengerPt, vec3);
      const omf = splitOrigin3(mengerPt, modFma.vec3);
      for (const zoom of [1.0, 1e6, 1e12]) {
        const log2Z = Math.log2(zoom);
        const gotSplit = getMengerSpongeTf(om.hi, om.lo, om.sub, vec3(0, 0, 0), fScale, 1.0, 0.0, 20.0, log2Z, 0.0, 8.0, 0);
        const gotFma = modFma.getMengerSpongeTf(omf.hi, omf.lo, omf.sub, modFma.vec3(0, 0, 0), fScale, 1.0, 0.0, 20.0, log2Z, 0.0, 8.0, 0);
        const ref = evalFractalDE64(1, mengerPt, { param1: 3.48, param2: 1.0, param3: 0.0 }, 20.0) * zoom;
        expect(Math.abs(gotSplit.x - ref)).toBeLessThan(Math.max(1e-4, Math.abs(ref) * 1e-4));
        expect(Math.abs(gotFma.x - gotSplit.x)).toBeLessThan(Math.max(1e-5, Math.abs(gotSplit.x) * 1e-5));
      }
    });

    it('scales interactive DF64 pixelScale and coneOctaveBase to render resolution while preserving settled and f32 invariance', () => {
      // 1. Structural assertions
      expect(wgslDf64Code).toContain('let isInteractiveDf64 = uniformInteracting > 0.5 && uniformPrecisionMode == 1;');
      expect(wgslDf64Code).toContain('let resFocalFloor = select(720.0, 120.0, isInteractiveDf64);');
      expect(wgslDf64Code).toContain('let resOctaveBias = select(0.0, clamp(log2(effectiveResFocal / 720.0), -2.5, 0.0), isInteractiveDf64);');

      // 2. Instrument hitIterFloat & stepCount to verify exact math and work reduction on 103x229 vs 412x915
      const instDual = replaceRequired(
        replaceRequired(
          rawDualWgsl,
          'let coneOctaveBase = uniformLog2Zoom + focalOctaves + resOctaveBias + 2.32192809;',
          'let coneOctaveBase = uniformLog2Zoom + focalOctaves + resOctaveBias + 2.32192809;\n    let _dbgBias = resOctaveBias;\n    let _dbgPx = pixelScale;',
          'coneOctaveBase hook',
        ),
        'return vec4<f32>(finalColor, 1.0);',
        'return vec4<f32>(hitIterFloat, f32(stepCount), _dbgBias, _dbgPx);',
        'finalColor debug return',
      );
      const instMod = compileWGSLModule(instDual, { f32Mode: true });
      const quatToMat = (q: [number, number, number, number]) => {
        const [x, y, z, w] = q;
        const x2 = x + x, y2 = y + y, z2 = z + z;
        const xx = x * x2, xy = x * y2, xz = x * z2;
        const yy = y * y2, yz = y * z2, zz = z * z2;
        const wx = w * x2, wy = w * y2, wz = w * z2;
        return instMod.mat3x3(
          1 - (yy + zz), xy + wz, xz - wy,
          xy - wz, 1 - (xx + zz), yz + wx,
          xz + wy, yz - wx, 1 - (xx + yy),
        );
      };

      const s24Views: Array<{
        type: number;
        pos: [number, number, number];
        d: number;
        q: [number, number, number, number];
        params: [number, number, number, number];
        iters: [number, number];
        steps: [number, number];
        eps: [number, number];
      }> = [
        {
          type: 4,
          pos: [-3.1798866419431735, -5.091716334607283, -3.3369081025571603],
          d: 0.0008169231665010546,
          q: [-0.6582007096586242, 0.31942872513811826, 0.1627233415517244, 0.6620107472509499],
          params: [1.5, 2.0, 0.135, 1.0],
          iters: [18, 36],
          steps: [56, 600],
          eps: [0.0011, 0.0001],
        },
        {
          type: 0,
          pos: [0.2863288812827612, -0.509514646478503, -0.6671306802947019],
          d: 0.00006920194664200596,
          q: [0.011449254499471356, -0.07219187839710628, 0.0018823034175282454, 0.9973232696567088],
          params: [1.5, 8.0, 0.0, 0.0],
          iters: [12, 14],
          steps: [52, 800],
          eps: [0.0011, 0.0001],
        },
        {
          type: 2,
          pos: [-0.10182814237877624, -0.13281175273878587, -0.00014333687613009128],
          d: 0.00014660155037013337,
          q: [-0.10436403276039033, 0.01670886450056721, 0.001753629633652228, 0.9943972482344257],
          params: [1.5, 0.1, -0.8, 0.156],
          iters: [96, 152],
          steps: [56, 320],
          eps: [0.0011, 0.0001],
        },
      ];

      for (const view of s24Views) {
        const zoom = 5.0 / view.d;
        const o = splitOrigin3(view.pos, instMod.vec3);
        const mat = quatToMat(view.q);
        const runProbe = (res: [number, number], precisionMode: number, interacting: number, settle: number) =>
          instMod.renderFractal(
            instMod.vec2(0.5, 0.5),
            instMod.vec2(res[0], res[1]),
            view.type,
            o.hi,
            o.lo,
            o.sub,
            view.d / 5.0,
            Math.log2(zoom),
            mat,
            0.0,
            precisionMode,
            instMod.vec2(0, 0),
            0,
            interacting,
            interacting > 0.5 ? 1 : 0,
            view.iters[0],
            view.iters[1],
            settle,
            view.steps[0],
            view.steps[1],
            view.eps[0],
            view.eps[1],
            0.0,
            0.0,
            2,
            instMod.vec4(...view.params),
            instMod.vec3(0.7, 0.5, 0.4),
            instMod.vec3(0.3, 0.4, 0.7),
            instMod.vec4(0.48507125, 0.72760688, -0.48507125, 0.65),
            instMod.vec4(0.22, 0.13, 32.0, 0.12),
            instMod.vec4(1.35, 0.15, 0.0, 0.0),
            instMod.vec4(0.0, 5.5, 0.88, 1.0),
            instMod.vec3(0, 0, 0),
            instMod.vec3(0, 0, 0),
            1,
          );

        // Settled DF64 @ low res keeps exact 720.0 floor & resOctaveBias === 0.0
        const settledLow = runProbe([103, 229], 1, 0.0, 1.0);
        expect(settledLow.z).toBe(0.0);
        expect(settledLow.w).toBeCloseTo(1.0 / 720.0, 6);

        // Interactive F32 @ low res keeps exact 720.0 floor & resOctaveBias === 0.0
        const f32Low = runProbe([103, 229], 0, 1.0, 0.0);
        expect(f32Low.z).toBe(0.0);
        expect(f32Low.w).toBeCloseTo(1.0 / 720.0, 6);

        // Interactive DF64 @ 103x229 reduces iterFloat & stays finite/lit with zero NaNs
        const fullDf = runProbe([412, 915], 1, 1.0, 0.0);
        const lowDf = runProbe([103, 229], 1, 1.0, 0.0);
        expect(fullDf.z).toBe(0.0);
        expect(lowDf.z).toBeCloseTo(Math.log2((229 * 1.5) / 720.0), 5);
        expect(lowDf.w).toBeCloseTo(1.0 / (229 * 1.5), 6);
        expect(lowDf.x).toBeLessThan(fullDf.x);
        expect(lowDf.y).toBeLessThanOrEqual(fullDf.y);
      }

      // 3. 100% hit retention & zero NaNs across a 3x5 portrait grid on real shader output
      const realMod = shaderF32;
      const quatToRealMat = (q: [number, number, number, number]) => {
        const [x, y, z, w] = q;
        const x2 = x + x, y2 = y + y, z2 = z + z;
        const xx = x * x2, xy = x * y2, xz = x * z2;
        const yy = y * y2, yz = y * z2, zz = z * z2;
        const wx = w * x2, wy = w * y2, wz = w * z2;
        return realMod.mat3x3(
          1 - (yy + zz), xy + wz, xz - wy,
          xy - wz, 1 - (xx + zz), yz + wx,
          xz + wy, yz - wx, 1 - (xx + yy),
        );
      };
      for (const view of s24Views) {
        const o = splitOrigin3(view.pos, realMod.vec3);
        const mat = quatToRealMat(view.q);
        let hits = 0;
        for (let gy = 0; gy < 5; gy++) {
          for (let gx = 0; gx < 3; gx++) {
            const px = realMod.renderFractal(
              realMod.vec2((gx + 0.5) / 3, (gy + 0.5) / 5),
              realMod.vec2(103, 229),
              view.type,
              o.hi,
              o.lo,
              o.sub,
              view.d / 5.0,
              Math.log2(5.0 / view.d),
              mat,
              0.0,
              1,
              realMod.vec2(0, 0),
              0,
              1.0,
              1,
              view.iters[0],
              view.iters[1],
              0.0,
              view.steps[0],
              view.steps[1],
              view.eps[0],
              view.eps[1],
              0.0,
              0.0,
              2,
              realMod.vec4(...view.params),
              realMod.vec3(0.7, 0.5, 0.4),
              realMod.vec3(0.3, 0.4, 0.7),
              realMod.vec4(0.48507125, 0.72760688, -0.48507125, 0.65),
              realMod.vec4(0.22, 0.13, 32.0, 0.12),
              realMod.vec4(1.35, 0.15, 0.0, 0.0),
              realMod.vec4(0.0, 5.5, 0.88, 1.0),
              realMod.vec3(0, 0, 0),
              realMod.vec3(0, 0, 0),
              3,
            );
            expect(px.every((c: number) => Number.isFinite(c) && c >= 0)).toBe(true);
            if (px.x + px.y + px.z > 0.001) hits++;
          }
        }
        expect(hits).toBe(15);
      }
    }, 30000);

    it('skips interactive DF64 AO tap with cavity proxy and matches normal cone to hit cone while preserving settled and f32 invariance', () => {
      // 1. Structural assertions on live generated shaders
      for (const code of [wgslDf64Code, wgslF32Code]) {
        expect(code).toContain('if (isInteractiveDf64) {');
        expect(code).toContain('let isCutFace = phase == 6 || (hitOnSlicePlane && abs(dot(hitNormal, sliceNormalVec)) > 0.995);');
        expect(code).toContain('let trapClamped = clamp(hitOrbitTrap, 0.0, 1.0);');
        expect(code).toContain('distAO = select(mix(0.74, 0.96, trapClamped), mix(0.92, 1.0, trapClamped), isCutFace);');
        expect(code).toContain('let normalConeMult = select(0.25, 1.0, isInteractiveDf64);');
        expect(code).toContain('hitNormalConeWorld = max(hitConeWorld * normalConeMult, df64MinConeWorld);');
      }

      // 2. Instrumented dual-regime comparison: current vs pre-Commit-2 baseline
      const instrument = (src: string) => {
        let out = replaceRequired(
          src,
          'var distAO: f32 = 1.0;',
          'var distAO: f32 = 1.0;\n    var _dbgDeEvals: i32 = 0;\n    var _dbgAoEvals: i32 = 0;\n    var _dbgNormEvals: i32 = 0;\n    var _dbgNormalMult: f32 = 0.0;',
          'distAO counters',
        );
        out = out.replace(
          'hitNormalConeWorld = max(hitConeWorld * normalConeMult, df64MinConeWorld);',
          '_dbgNormalMult = normalConeMult;\n          hitNormalConeWorld = max(hitConeWorld * normalConeMult, df64MinConeWorld);',
        );
        out = out.replace(
          'hitNormalConeWorld = max(hitConeWorld * 0.25, df64MinConeWorld);',
          '_dbgNormalMult = 0.25;\n          hitNormalConeWorld = max(hitConeWorld * 0.25, df64MinConeWorld);',
        );
        out = replaceRequired(
          out,
          'if (phase == 0) {\n        let signedDist = data.x;',
          'if (!skippedSlicer) { _dbgDeEvals = _dbgDeEvals + 1; }\n      if (phase == 0) {\n        let signedDist = data.x;',
          'phase 0 DE counter',
        );
        out = replaceRequired(out, 'hitNormal = k1 * data.x;', '_dbgNormEvals = _dbgNormEvals + 1;\n        hitNormal = k1 * data.x;', 'normal k1');
        out = replaceRequired(out, 'hitNormal = hitNormal + k2 * data.x;', '_dbgNormEvals = _dbgNormEvals + 1;\n        hitNormal = hitNormal + k2 * data.x;', 'normal k2');
        out = replaceRequired(out, 'hitNormal = hitNormal + k3 * data.x;', '_dbgNormEvals = _dbgNormEvals + 1;\n        hitNormal = hitNormal + k3 * data.x;', 'normal k3');
        out = replaceRequired(out, 'let rawNormal = hitNormal + k4 * data.x;', '_dbgNormEvals = _dbgNormEvals + 1;\n        let rawNormal = hitNormal + k4 * data.x;', 'normal k4');
        out = replaceRequired(out, 'let ddWorld = max(0.0, data.x * hitSign);', '_dbgAoEvals = _dbgAoEvals + 1;\n        let ddWorld = max(0.0, data.x * hitSign);', 'AO counter');
        out = replaceRequired(out, 'return vec4<f32>(finalColor, 1.0);', 'return vec4<f32>(f32(_dbgDeEvals), f32(_dbgAoEvals), f32(_dbgNormEvals), distAO + _dbgNormalMult * 10.0);', 'AO debug return');
        return out;
      };

      const stripCommit2 = (src: string) =>
        replaceRequired(
          replaceAllRequired(
            src,
            'if (isInteractiveDf64) {\n            let isCutFace = phase == 6 || (hitOnSlicePlane && abs(dot(hitNormal, sliceNormalVec)) > 0.995);\n            let trapClamped = clamp(hitOrbitTrap, 0.0, 1.0);\n            distAO = select(mix(0.74, 0.96, trapClamped), mix(0.92, 1.0, trapClamped), isCutFace);\n            break;\n          }\n          ',
            '',
            'strip interactive DF64 AO proxy',
          ),
          'let normalConeMult = select(0.25, 1.0, isInteractiveDf64);\n          hitNormalConeWorld = max(hitConeWorld * normalConeMult, df64MinConeWorld);',
          'hitNormalConeWorld = max(hitConeWorld * 0.25, df64MinConeWorld);',
          'strip normalConeMult',
        );

      const newInst = compileWGSLModule(instrument(rawDualWgsl), { f32Mode: true });
      const baseInst = compileWGSLModule(instrument(stripCommit2(rawDualWgsl)), { f32Mode: true });
      const baseReal = compileWGSLModule(stripCommit2(rawDualWgsl), { f32Mode: true });

      const quatToMatFor = (mod: typeof newInst, q: [number, number, number, number]) => {
        const [x, y, z, w] = q;
        const x2 = x + x, y2 = y + y, z2 = z + z;
        const xx = x * x2, xy = x * y2, xz = x * z2;
        const yy = y * y2, yz = y * z2, zz = z * z2;
        const wx = w * x2, wy = w * y2, wz = w * z2;
        return mod.mat3x3(
          1 - (yy + zz), xy + wz, xz - wy,
          xy - wz, 1 - (xx + zz), yz + wx,
          xz + wy, yz - wx, 1 - (xx + yy),
        );
      };

      const s24Views: Array<{
        type: number;
        pos: [number, number, number];
        d: number;
        q: [number, number, number, number];
        params: [number, number, number, number];
        iters: [number, number];
        steps: [number, number];
        eps: [number, number];
      }> = [
        {
          type: 4,
          pos: [-3.1798866419431735, -5.091716334607283, -3.3369081025571603],
          d: 0.0008169231665010546,
          q: [-0.6582007096586242, 0.31942872513811826, 0.1627233415517244, 0.6620107472509499],
          params: [1.5, 2.0, 0.135, 1.0],
          iters: [18, 36],
          steps: [56, 600],
          eps: [0.0011, 0.0001],
        },
        {
          type: 0,
          pos: [0.2863288812827612, -0.509514646478503, -0.6671306802947019],
          d: 0.00006920194664200596,
          q: [0.011449254499471356, -0.07219187839710628, 0.0018823034175282454, 0.9973232696567088],
          params: [1.5, 8.0, 0.0, 0.0],
          iters: [12, 14],
          steps: [52, 800],
          eps: [0.0011, 0.0001],
        },
        {
          type: 2,
          pos: [-0.10182814237877624, -0.13281175273878587, -0.00014333687613009128],
          d: 0.00014660155037013337,
          q: [-0.10436403276039033, 0.01670886450056721, 0.001753629633652228, 0.9943972482344257],
          params: [1.5, 0.1, -0.8, 0.156],
          iters: [96, 152],
          steps: [56, 320],
          eps: [0.0011, 0.0001],
        },
      ];

      const runWith = (
        mod: typeof newInst,
        view: (typeof s24Views)[number],
        uv: [number, number],
        res: [number, number],
        precisionMode: number,
        interacting: number,
        settle: number,
        renderFlags: number,
      ) => {
        const o = splitOrigin3(view.pos, mod.vec3);
        const mat = quatToMatFor(mod, view.q);
        return mod.renderFractal(
          mod.vec2(uv[0], uv[1]),
          mod.vec2(res[0], res[1]),
          view.type,
          o.hi,
          o.lo,
          o.sub,
          view.d / 5.0,
          Math.log2(5.0 / view.d),
          mat,
          0.0,
          precisionMode,
          mod.vec2(0, 0),
          0,
          interacting,
          interacting > 0.5 ? 1 : 0,
          view.iters[0],
          view.iters[1],
          settle,
          view.steps[0],
          view.steps[1],
          view.eps[0],
          view.eps[1],
          0.0,
          0.0,
          2,
          mod.vec4(...view.params),
          mod.vec3(0.7, 0.5, 0.4),
          mod.vec3(0.3, 0.4, 0.7),
          mod.vec4(0.48507125, 0.72760688, -0.48507125, 0.65),
          mod.vec4(0.22, 0.13, 32.0, 0.12),
          mod.vec4(1.35, 0.15, 0.0, 0.0),
          mod.vec4(0.0, 5.5, 0.88, 1.0),
          mod.vec3(0, 0, 0),
          mod.vec3(0, 0, 0),
          renderFlags,
        );
      };

      const luma = (c: { x: number; y: number; z: number }) =>
        0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z;

      for (const view of s24Views) {
        // Bit-exact invariance: settled DF64 & interactive F32
        const settledBaseColor = runWith(baseReal, view, [0.5, 0.5], [103, 229], 1, 0.0, 1.0, 3);
        const settledNewColor = runWith(shaderF32, view, [0.5, 0.5], [103, 229], 1, 0.0, 1.0, 3);
        expect(settledNewColor.x).toBe(settledBaseColor.x);
        expect(settledNewColor.y).toBe(settledBaseColor.y);
        expect(settledNewColor.z).toBe(settledBaseColor.z);

        const f32BaseColor = runWith(baseReal, view, [0.5, 0.5], [103, 229], 0, 1.0, 0.0, 3);
        const f32NewColor = runWith(shaderF32, view, [0.5, 0.5], [103, 229], 0, 1.0, 0.0, 3);
        expect(f32NewColor.x).toBe(f32BaseColor.x);
        expect(f32NewColor.y).toBe(f32BaseColor.y);
        expect(f32NewColor.z).toBe(f32BaseColor.z);

        const settledProbe = runWith(newInst, view, [0.5, 0.5], [103, 229], 1, 0.0, 1.0, 1);
        expect(settledProbe.y).toBe(1); // AO tap ran
        expect(settledProbe.z).toBe(4); // 4 normal taps ran
        expect(Math.floor(settledProbe.w / 10 * 4 + 0.5) / 4).toBe(0.25); // 0.25x normal cone mult

        const f32Probe = runWith(newInst, view, [0.5, 0.5], [103, 229], 0, 1.0, 0.0, 1);
        expect(f32Probe.y).toBe(1); // AO tap ran
        expect(f32Probe.z).toBe(4); // 4 normal taps ran
        expect(Math.floor(f32Probe.w / 10 * 4 + 0.5) / 4).toBe(0.25);

        // Interactive DF64: exact -1 DE eval drop, 0 AO taps, 4 normal taps, 1.0x normal cone, proxy in [0.74, 0.96]
        const dfBaseProbe = runWith(baseInst, view, [0.5, 0.5], [103, 229], 1, 1.0, 0.0, 1);
        const dfNewProbe = runWith(newInst, view, [0.5, 0.5], [103, 229], 1, 1.0, 0.0, 1);
        expect(dfBaseProbe.y).toBe(1);
        expect(dfNewProbe.y).toBe(0);
        expect(dfNewProbe.z).toBe(4);
        expect(dfNewProbe.x).toBe(dfBaseProbe.x - 1);
        const proxyAo = dfNewProbe.w - 10.0;
        expect(proxyAo).toBeGreaterThanOrEqual(0.74 - 1e-6);
        expect(proxyAo).toBeLessThanOrEqual(0.96 + 1e-6);

        // AO disabled: no extra drop beyond baseline
        const dfNoAoBase = runWith(baseInst, view, [0.5, 0.5], [103, 229], 1, 1.0, 0.0, 0);
        const dfNoAoNew = runWith(newInst, view, [0.5, 0.5], [103, 229], 1, 1.0, 0.0, 0);
        expect(dfNoAoNew.y).toBe(0);
        expect(dfNoAoNew.x).toBe(dfNoAoBase.x);

        // Mean luma parity across 2x3 portrait grid (no bright washout pop)
        let sumInterAo = 0;
        let sumInterNoAo = 0;
        let sumSettledAo = 0;
        let hits = 0;
        for (let gy = 0; gy < 3; gy++) {
          for (let gx = 0; gx < 2; gx++) {
            const uv: [number, number] = [(gx + 0.5) / 2, (gy + 0.5) / 3];
            const cInterAo = runWith(shaderF32, view, uv, [103, 229], 1, 1.0, 0.0, 3);
            const cInterNoAo = runWith(shaderF32, view, uv, [103, 229], 1, 1.0, 0.0, 2);
            const cSettledAo = runWith(shaderF32, view, uv, [103, 229], 1, 0.0, 1.0, 3);
            expect(cInterAo.every((c: number) => Number.isFinite(c) && c >= 0)).toBe(true);
            if (cInterAo.x + cInterAo.y + cInterAo.z > 0.001) hits++;
            sumInterAo += luma(cInterAo);
            sumInterNoAo += luma(cInterNoAo);
            sumSettledAo += luma(cSettledAo);
          }
        }
        expect(hits).toBe(6);
        expect(sumInterAo).toBeLessThan(sumInterNoAo); // Cavity proxy keeps crevices shaded vs AO off
        const ratio = sumInterAo / sumSettledAo;
        expect(ratio).toBeGreaterThan(0.75);
        expect(ratio).toBeLessThan(1.30);
      }
    }, 60000);

    it('matches dfMulPreSplit/dfSqrPreSplit bit-for-bit in SPLIT and FMA, keeps settled Julia 560 cap, and renders Tier-4 Julia cleanly with fewer loop iters', () => {
      // 1. Structural assertions: zero-barrier FMA pass-through & updated Julia cap
      expect(wgslDf64FmaCode).toContain('fn dfSplitScalar(a: f32, g: u32) -> vec2<f32> {\n    return vec2<f32>(0.0, 0.0);\n  }');
      expect(wgslDf64Code).toContain('maxIterCap = mix(clamp(160.0 + uniformLog2Zoom * 8.0, 200.0, 480.0), 560.0, effectiveSettle);');
      expect(wgslDf64FmaCode).toContain('maxIterCap = mix(clamp(160.0 + uniformLog2Zoom * 8.0, 200.0, 480.0), 560.0, effectiveSettle);');

      // 2. Bit-exact parity between dfMulPreSplit/dfSqrPreSplit and dfMul/dfSqr across SPLIT & FMA
      const modFma = shaderDf64Fma;
      const pairs: Array<[[number, number], [number, number]]> = [
        [[-0.101828142, 3.17e-9], [-0.132811753, -4.2e-9]],
        [[1.2345679, -1.73e-8], [-0.9876543, 2.41e-8]],
        [[0.000314159, 6.5e-11], [2.7182817, -9.1e-8]],
        [[-3.456789, 1.1e-7], [-0.000143337, -5.2e-12]],
      ];
      for (const [a, b] of pairs) {
        const av = shaderF32.vec2(a[0], a[1]);
        const bv = shaderF32.vec2(b[0], b[1]);
        const sp = shaderF32.dfSplitScalar(av.x, 0);
        const mulPre = shaderF32.dfMulPreSplit(av, sp.x, sp.y, bv, 0);
        const mulRef = shaderF32.dfMul(av, bv, 0);
        expect(mulPre.x).toBe(mulRef.x);
        expect(mulPre.y).toBe(mulRef.y);

        const sqrPre = shaderF32.dfSqrPreSplit(av, sp.x, sp.y, 0);
        const sqrRef = shaderF32.dfSqr(av, 0);
        expect(sqrPre.x).toBe(sqrRef.x);
        expect(sqrPre.y).toBe(sqrRef.y);

        const af = modFma.vec2(a[0], a[1]);
        const bf = modFma.vec2(b[0], b[1]);
        const spf = modFma.dfSplitScalar(af.x, 0);
        expect(spf.x).toBe(0);
        expect(spf.y).toBe(0);
        const mulPreF = modFma.dfMulPreSplit(af, spf.x, spf.y, bf, 0);
        const mulRefF = modFma.dfMul(af, bf, 0);
        expect(mulPreF.x).toBe(mulRefF.x);
        expect(mulPreF.y).toBe(mulRefF.y);

        const sqrPreF = modFma.dfSqrPreSplit(af, spf.x, spf.y, 0);
        const sqrRefF = modFma.dfSqr(af, 0);
        expect(sqrPreF.x).toBe(sqrRefF.x);
        expect(sqrPreF.y).toBe(sqrRefF.y);
      }

      // 3. Julia View 3 (34k×) Tier-4 budget (eps=0.0011, iter=96) renders cleanly with substantially fewer loop iters
      const instSrc = replaceRequired(
        replaceRequired(
          rawDualWgsl,
          'let finalColor = clamp(rawColor * uniformColorOpts.x, vec3<f32>(0.0), vec3<f32>(4.0));',
          'let finalColor = clamp(vec3<f32>(hitIterFloat, f32(stepCount), 0.0), vec3<f32>(0.0), vec3<f32>(4000.0));',
          'Julia iter debug finalColor',
        ),
        'return vec4<f32>(mix(uniformFogColor, finalColor, fogFactor), 1.0);',
        'return vec4<f32>(finalColor, 1.0);',
        'Julia iter debug return',
      );
      const instJulia = compileWGSLModule(instSrc, { f32Mode: true });
      const instOldJulia = compileWGSLModule(
        replaceRequired(
          instSrc,
          'maxIterCap = mix(clamp(160.0 + uniformLog2Zoom * 8.0, 200.0, 480.0), 560.0, effectiveSettle);',
          'maxIterCap = mix(clamp(192.0 + uniformLog2Zoom * 10.0, 280.0, 560.0), 560.0, effectiveSettle);',
          'Julia old maxIterCap',
        ),
        { f32Mode: true },
      );
      const juliaPos: [number, number, number] = [-0.10182814237877624, -0.13281175273878587, -0.00014333687613009128];
      const juliaD = 0.00014660155037013337;
      const juliaQ: [number, number, number, number] = [-0.10436403276039033, 0.01670886450056721, 0.001753629633652228, 0.9943972482344257];
      const quatMat = (mod: typeof shaderF32, q: [number, number, number, number]) => {
        const [x, y, z, w] = q;
        const x2 = x + x, y2 = y + y, z2 = z + z;
        const xx = x * x2, xy = x * y2, xz = x * z2;
        const yy = y * y2, yz = y * z2, zz = z * z2;
        const wx = w * x2, wy = w * y2, wz = w * z2;
        return mod.mat3x3(
          1 - (yy + zz), xy + wz, xz - wy,
          xy - wz, 1 - (xx + zz), yz + wx,
          xz + wy, yz - wx, 1 - (xx + yy),
        );
      };
      const runJulia = (mod: typeof shaderF32, uv: [number, number], iter: number, eps: number, steps: number) => {
        const o = splitOrigin3(juliaPos, mod.vec3);
        return mod.renderFractal(
          mod.vec2(uv[0], uv[1]),
          mod.vec2(103, 229),
          2,
          o.hi,
          o.lo,
          o.sub,
          juliaD / 5.0,
          Math.log2(5.0 / juliaD),
          quatMat(mod, juliaQ),
          0.0,
          1,
          mod.vec2(0, 0),
          0,
          1.0,
          1,
          iter,
          152,
          0.0,
          steps,
          320,
          eps,
          0.0001,
          0.0,
          0.0,
          2,
          mod.vec4(1.5, 0.1, -0.8, 0.156),
          mod.vec3(0.7, 0.5, 0.4),
          mod.vec3(0.3, 0.4, 0.7),
          mod.vec4(0.48507125, 0.72760688, -0.48507125, 0.65),
          mod.vec4(0.22, 0.13, 32.0, 0.12),
          mod.vec4(1.35, 0.15, 0.0, 0.0),
          mod.vec4(0.0, 5.5, 0.88, 1.0),
          mod.vec3(0, 0, 0),
          mod.vec3(0, 0, 0),
          3,
        );
      };

      let hits = 0;
      let oldDefIters = 0;
      let newDefIters = 0;
      let t4Iters = 0;
      for (let gy = 0; gy < 3; gy++) {
        for (let gx = 0; gx < 2; gx++) {
          const uv: [number, number] = [(gx + 0.5) / 2, (gy + 0.5) / 3];
          const px = runJulia(shaderF32, uv, 96, 0.0011, 56);
          expect(px.every((c: number) => Number.isFinite(c) && c >= 0)).toBe(true);
          if (px.x + px.y + px.z > 0.001) hits++;
          const dOldDef = runJulia(instOldJulia, uv, 152, 0.00035, 96);
          const dNewDef = runJulia(instJulia, uv, 152, 0.00035, 96);
          const dT4 = runJulia(instJulia, uv, 96, 0.0011, 56);
          oldDefIters += dOldDef.x * Math.max(1, dOldDef.y);
          newDefIters += dNewDef.x * Math.max(1, dNewDef.y);
          t4Iters += dT4.x * Math.max(1, dT4.y);
        }
      }
      expect(hits).toBe(6);
      expect(t4Iters).toBeLessThan(newDefIters);
      expect(t4Iters).toBeLessThan(oldDefIters * 0.85);
    }, 30000);

    it('uses cut-face-aware interactive DF64 AO proxy on phase==6 and phase==4 cut-plane fallbacks without darkening pops and aligns Apollonian f32/df64 iter clamp to 56.0', () => {
      // 1. Structural assertions: Apollonian f32 & df64 share identical 56.0 clamp and < 57 loop bound
      expect(wgslF32Code).toContain('let clampedIter = clamp(iterFloat, 1.0, 56.0);');
      expect(wgslDf64Code).toContain('let clampedIter = clamp(iterFloat, 1.0, 56.0);');
      expect(wgslDf64Code).not.toContain('clamp(iterFloat, 1.0, 64.0)');
      expect(wgslF32Code).toContain('for (var i: i32 = 0; i < 57; i = i + 1)');
      expect(wgslDf64Code).toContain('for (var i: i32 = 0; i < 57; i = i + 1)');
      expect(wgslDf64Code).not.toContain('for (var i: i32 = 0; i < 65; i = i + 1)');

      // 2. Compare interactive DF64 cut-face AO proxy ([0.92, 1.0]) against settled 1-tap AO across
      //    analytic phase==6 cut-faces (Mandelbulb 0, connected Julia 2), phase==4 cut-plane fallbacks
      //    (Mandelbox 4, Apollonian 5), and verify non-cut-face open surfaces (default Julia 2, Sierpinski 3) keep [0.74, 0.96].
      const oldProxyDual = replaceAllRequired(
        rawDualWgsl,
        'let isCutFace = phase == 6 || (hitOnSlicePlane && abs(dot(hitNormal, sliceNormalVec)) > 0.995);\n            let trapClamped = clamp(hitOrbitTrap, 0.0, 1.0);\n            distAO = select(mix(0.74, 0.96, trapClamped), mix(0.92, 1.0, trapClamped), isCutFace);',
        'distAO = mix(0.74, 0.96, clamp(hitOrbitTrap, 0.0, 1.0));',
        'old cut-face AO proxy',
      );
      expect(oldProxyDual).not.toBe(rawDualWgsl);
      const oldShader = compileWGSLModule(oldProxyDual, { f32Mode: true });
      const idMat = (m: typeof shaderF32) => m.mat3x3([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      const luma = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

      const runCut = (
        mod: typeof shaderF32,
        id: number,
        prec: 0 | 1,
        interacting: number,
        settleTime: number,
        flags: number,
        paramsOverride?: [number, number, number],
      ): number[] => {
        const cfg = FRACTAL_CONFIGS[id];
        const params = paramsOverride ?? [cfg.parameters.param1, cfg.parameters.param2, cfg.parameters.param3];
        const o = splitOrigin3([0, 0, -2.5], mod.vec3);
        const zoom = prec === 1 ? 4000 : 1.5;
        return Array.from(
          mod.renderFractal(
            mod.vec2(0.5, 0.5),
            mod.vec2(200, 200),
            id,
            o.hi,
            o.lo,
            o.sub,
            Math.fround(1 / zoom),
            Math.fround(Math.log2(zoom)),
            idMat(mod),
            0.0,
            prec,
            mod.vec2(0, 0),
            0,
            interacting,
            0,
            cfg.defaultInteractiveIterations,
            cfg.defaultSettledIterations,
            settleTime,
            cfg.interactiveSteps,
            cfg.settledSteps,
            cfg.defaultInteractiveEpsilon,
            cfg.defaultSettledEpsilon,
            1.0,
            0.0,
            2,
            mod.vec4(1.5, params[0], params[1], params[2]),
            mod.vec3(0.8, 0.6, 0.5),
            mod.vec3(0.3, 0.5, 0.8),
            mod.vec4(0.48507125, 0.72760688, -0.48507125, 0.65),
            mod.vec4(0.22, 0.13, 32.0, 0.12),
            mod.vec4(1.35, 0.15, 0.06, 0.0),
            mod.vec4(0.25, 5.5, 0.88, 1.0),
            mod.vec3(0, 0, 0),
            mod.vec3(0, 0, 0),
            flags,
          ),
        );
      };

      const cutFaceCases: Array<[number, [number, number, number] | undefined]> = [
        [0, undefined],         // Mandelbulb phase==6 analytic cut-face
        [2, [0.0, -0.4, 0.0]],  // Connected Julia phase==6 analytic cut-face
        [4, undefined],         // Mandelbox phase==4 cut-plane fallback
        [5, undefined],         // Apollonian phase==4 cut-plane fallback
      ];
      for (const [id, paramsOverride] of cutFaceCases) {
        const oldInter = luma(runCut(oldShader, id, 1, 1.0, 0.0, 3, paramsOverride));
        const newInter = luma(runCut(shaderF32, id, 1, 1.0, 0.0, 3, paramsOverride));
        const settled = luma(runCut(shaderF32, id, 1, 0.0, 1.0, 3, paramsOverride));
        const settledOld = luma(runCut(oldShader, id, 1, 0.0, 1.0, 3, paramsOverride));
        expect(settled).toBeGreaterThan(0.05);
        // Settled DF64 remains bit-exact invariant
        expect(settled).toBe(settledOld);
        // Cut-face proxy eliminates the ~26% darkening pop (err drops well below 10%)
        const oldErr = Math.abs(oldInter - settled) / settled;
        const newErr = Math.abs(newInter - settled) / settled;
        expect(oldErr).toBeGreaterThan(0.20);
        expect(newErr).toBeLessThan(oldErr);
        expect(newErr).toBeLessThan(0.10);
        // f32 interactive and settled remain bit-exact invariant
        expect(runCut(shaderF32, id, 0, 1.0, 0.0, 3, paramsOverride)).toEqual(
          runCut(oldShader, id, 0, 1.0, 0.0, 3, paramsOverride),
        );
        expect(runCut(shaderF32, id, 0, 0.0, 1.0, 3, paramsOverride)).toEqual(
          runCut(oldShader, id, 0, 0.0, 1.0, 3, paramsOverride),
        );
      }

      // Open fractal surfaces away from the cut plane (default Julia 2, Sierpinski 3 — even when Sierpinski normal is parallel to Z)
      // retain the exact [0.74, 0.96] cavity proxy unchanged!
      for (const id of [2, 3]) {
        expect(runCut(shaderF32, id, 1, 1.0, 0.0, 3)).toEqual(runCut(oldShader, id, 1, 1.0, 0.0, 3));
        expect(runCut(shaderF32, id, 1, 0.0, 1.0, 3)).toEqual(runCut(oldShader, id, 1, 0.0, 1.0, 3));
      }
    }, 30000);

    it('covers wgslCompactPlugin edge cases: nested templates, SHADER_FILE_RE filters, :u32/:f32 stripping, whitespace preservation, and inline-comment hazard', () => {
      const mathDir = path.resolve(__dirname, 'math');
      const plugin = wgslCompactPlugin(path.resolve(__dirname));
      const transform = plugin.transform as unknown as (code: string, id: string) => { code: string } | null;

      // SHADER_FILE_RE skips non-shader files, *.test.ts, and handles query strings + Windows backslashes
      expect(transform('const x = `a + b`;', '/repo/src/utils/foo.ts')).toBeNull();
      expect(transform('const x = `a + b`;', '/repo/src/shaders/fractalEngine.test.ts')).toBeNull();
      const winRes = transform(
        'export const W = `let fooBar: f32 = 1.0;`;',
        'C:\\repo\\src\\shaders\\core\\sample.ts?raw',
      );
      expect(winRes).not.toBeNull();
      expect(winRes!.code).toContain('let ');

      // Nested template literals, `${...}` with braces/strings/comments, leading/trailing whitespace, :u32/:f32 stripping
      const nestedTs = [
        'export const NESTED = `',
        '  fn testEdgeCases(p: vec3<f32>) -> f32 {',
        '    var hexU: u32 = 0xffu;',
        '    var callU: u32 = u32(1);',
        '    var castU: u32 = bitcast<u32>(p.x);',
        '    var expF: f32 = 1e-5;',
        '    var swizF: f32 = p.xyz.x;',
        '    let keepSpace = ${(() => { const obj = { k: "`inner // ok`" }; /* } */ return obj.k; })()} + swizF;',
        '    return f32(hexU + callU + castU) + expF + keepSpace;',
        '  }',
        '`;',
      ].join('\n');
      const nestedOut = transform(nestedTs, path.join(mathDir, 'nestedEdge.ts'))!.code;
      expect(nestedOut).toMatch(/var [a-zA-Z_]\w*=0xffu;/);
      expect(nestedOut).toMatch(/var [a-zA-Z_]\w*=u32\(1\);/);
      expect(nestedOut).toMatch(/var [a-zA-Z_]\w*=bitcast<u32>\(/);
      expect(nestedOut).toMatch(/var [a-zA-Z_]\w*=1e-5;/);
      expect(nestedOut).toMatch(/var [a-zA-Z_]\w*:f32=p\.xyz\.x;/);
      expect(nestedOut).toContain('const obj = { k: "`inner // ok`" };');
      // Leading/trailing space preserved around `${...}` interpolation boundaries
      expect(nestedOut).toContain('= ${');
      expect(nestedOut).toContain('} +');

      // Documented guardrail: trailing inline `//` comments are NOT stripped by wgslCompactPlugin and merge with next line
      const inlineWarn = transform('export const BAD = `let aa = 1.0; // inline\nlet bb = 2.0;`;', path.join(mathDir, 'inlineWarn.ts'))!.code;
      expect(inlineWarn).toContain('// inline let ');
    });

    it('covers assemble.ts unknown fractalId fallback, single-fractal dual assembly, and dispatch.ts includeTestHelpers branches', () => {
      // Unknown fractalId falls back safely to Mandelbulb (id=0)
      expect(resolveShaderModules(99).map((m) => m.id)).toEqual([0]);
      expect(resolveShaderModules(-5).map((m) => m.id)).toEqual([0]);

      // Single-fractal assembleDualShader: id=0 keeps WGSL_F32_MATH without TF72, id=1 keeps TF72 without WGSL_F32_MATH, id=2 omits both
      const dual0 = assembleDualShader(false, 'dual0', 0);
      const dual1 = assembleDualShader(false, 'dual1', 1);
      const dual2 = assembleDualShader(false, 'dual2', 2);
      expect(dual0).toContain('fn f32ComplexPowInt(');
      expect(dual0).not.toContain('fn tfMengerFoldCoord(');
      expect(dual1).not.toContain('fn f32ComplexPowInt(');
      expect(dual1).toContain('fn tfMengerFoldCoord(');
      expect(dual2).not.toContain('fn f32ComplexPowInt(');
      expect(dual2).not.toContain('fn tfMengerFoldCoord(');

      // Single-fractal includeTestHelpers=true covers dispatch.ts 15-arg helper generation for f32, df64, and tf72
      const f32Helper0 = assembleF32Shader('f32H0', 0, true);
      const df64Helper0 = assembleDf64Shader(false, 'dfH0', 0, true);
      const tf72Helper1 = assembleDf64Shader(false, 'tfH1', 1, true);
      expect(f32Helper0).toContain('fn getFractalDataF32(');
      expect(df64Helper0).toContain('fn getFractalDataDf64(');
      expect(tf72Helper1).toContain('fn getFractalDataDf64(');
      expect(tf72Helper1).toContain('hiMinusOff');
    });

    it('sweeps param extremes x slicer axes 0..3 x slicerInvert x RenderConfig flags across f32, df64 SPLIT, and df64 FMA with finite RGBA', () => {
      const idMat = (m: typeof shaderF32) => m.mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
      const paramBoundsById: Record<number, Array<[number, number, number]>> = {
        0: [[1.5, -3.14, -1.0], [24.0, 3.14, 1.0]],
        1: [[3.0, 0.0, -0.5], [8.0, 1.45, 0.5]],
        2: [[-0.45, -0.9, -0.5], [0.45, 0.55, 0.5]],
        3: [[1.25, -3.14, 0.5], [2.15, 3.14, 1.35]],
        4: [[1.65, 0.01, 0.5], [3.8, 1.1, 1.65]],
        5: [[0.75, -1.0, -1.0], [1.85, 1.0, 1.0]],
      };
      const flagCombos = [0, 3, 4, 7]; // none, AO+Fog, slicerInvert, AO+Fog+slicerInvert

      for (let id = 0; id <= 5; id++) {
        const cfg = FRACTAL_CONFIGS[String(id)];
        const corners = paramBoundsById[id];
        for (let ci = 0; ci < corners.length; ci++) {
          const [p1, p2, p3] = corners[ci];
          const axis = (id + ci * 2) % 4;
          const flags = flagCombos[(id + ci) % flagCombos.length];
          const camPos: [number, number, number] = [0, 0, -5.0 / cfg.zoom];

          const runMode = (mod: typeof shaderF32, fnName: 'renderFractal' | 'renderFractalDf64Fma', prec: 0 | 1) => {
            const o = splitOrigin3(camPos, mod.vec3);
            return mod[fnName](
              mod.vec2(0.5, 0.5),
              mod.vec2(320, 240),
              id,
              o.hi,
              o.lo,
              o.sub,
              1 / cfg.zoom,
              Math.log2(cfg.zoom),
              idMat(mod),
              0.0,
              prec,
              mod.vec2(0, 0),
              0,
              1.0,
              0,
              cfg.defaultInteractiveIterations,
              cfg.defaultSettledIterations,
              0.0,
              cfg.minInteractiveSteps,
              cfg.interactiveSteps,
              cfg.defaultInteractiveEpsilon,
              cfg.defaultSettledEpsilon,
              1.0,
              0.0,
              axis,
              mod.vec4(1.5, p1, p2, p3),
              mod.vec3(0.75, 0.55, 0.45),
              mod.vec3(0.35, 0.65, 0.85),
              mod.vec4(0.48507125, 0.72760688, -0.48507125, 0.65),
              mod.vec4(0.22, 0.13, 32.0, 0.12),
              mod.vec4(1.35, 0.15, 0.06, 0.0),
              mod.vec4(0.25, 5.5, 0.88, 1.0),
              mod.vec3(0.05, 0.05, 0.08),
              mod.vec3(0.01, 0.02, 0.03),
              flags,
            );
          };

          const pxF32 = runMode(shaderF32, 'renderFractal', 0);
          const pxSplit = runMode(shaderF32, 'renderFractal', 1);
          const pxFma = runMode(shaderDf64Fma, 'renderFractalDf64Fma', 1);
          for (const px of [pxF32, pxSplit, pxFma]) {
            expect(px.w).toBe(1.0);
            for (let ch = 0; ch < 4; ch++) {
              expect(Number.isFinite(px[ch]) && px[ch] >= 0 && px[ch] <= 4).toBe(true);
            }
          }
          // SPLIT and FMA must agree tightly across every extreme param corner & slicer axis
          for (let ch = 0; ch < 4; ch++) {
            expect(Math.abs(pxSplit[ch] - pxFma[ch])).toBeLessThan(1e-3);
          }
        }
      }
    });
  });
});
