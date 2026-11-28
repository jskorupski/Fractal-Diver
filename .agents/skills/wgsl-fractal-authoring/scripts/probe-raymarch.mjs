#!/usr/bin/env node
/**
 * Diagnostic CPU probe for Fractal Diver's WGSL shader.
 *
 * Extracts the live WGSL shader source from `src/shaders/fractalEngine.ts`, transpiles it
 * into executable JS math functions (with IEEE-754 `f32Mode` simulation), checks Distance Estimator
 * invariants, and evaluates `renderFractal` across fractal types and zoom levels up to 1e12x.
 *
 * Usage:
 *   node .agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs
 *   node .agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs --type 0 --zoom 0.25,0.35,1,4.5,15,50,1e6,1e10
 */

import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const shaderPath = path.join(repoRoot, 'src/shaders/fractalEngine.ts');

// Default views matching src/constants/fractals.ts (Euler XYZ radians -> rotation, params, slicer)
const FRACTALS = [
  { id: 0, name: 'Mandelbulb', zoom: 1.2, rot: [0, 0, 0], params: [0, 8.0, 0, 0], iters: [8, 10], steps: [120, 800], eps: [0.0005, 0.0001], slicer: [0, 0, 2], base: [0.80, 0.63, 0.49], accent: [0.70, 0.45, 0.16], deepAnchor: [0.1, 0.1, -0.9854886466366202] },
  { id: 1, name: 'Menger Sponge', zoom: 1.0, rot: [0.5, 0.5, 0], params: [0, 3.48, 1.0, 0], iters: [8, 14], steps: [120, 800], eps: [0.0005, 0.0001], slicer: [0, 0, 2], base: [0.35, 0.56, 0.57], accent: [0.10, 0.49, 0.74], deepAnchor: [-0.7315421429653923, 0.36328085691575723, -0.9434240754588102] },
  { id: 2, name: 'Julia Set', zoom: 1.2, rot: [0, 0, 0], params: [0, 0.1, -0.8, 0.156], iters: [104, 120], steps: [96, 320], eps: [0.00035, 0.0001], slicer: [1, 0, 2], base: [0.76, 0.48, 0.88], accent: [0.11, 0.05, 0.13], deepAnchor: [0.25, 0.15, -0.5393705870205715] },
  { id: 3, name: 'Sierpinski', zoom: 1.0, rot: [0.4, 0.8, 0], params: [0, 1.75, 0, 1.0], iters: [14, 20], steps: [80, 400], eps: [0.0005, 0.0001], slicer: [0, 0, 2], base: [0.25, 0.82, 0.71], accent: [0.00, 0.14, 0.11], deepAnchor: [1.0, 1.0, 1.0] },
  { id: 4, name: 'Mandelbox', zoom: 0.15, rot: [0.2, 0.4, 0], params: [0, 2.0, 0.135, 1.0], iters: [24, 36], steps: [100, 600], eps: [0.0005, 0.0001], slicer: [0, 0, 2], base: [0.89, 0.82, 0.90], accent: [0.85, 0.53, 0.78], deepAnchor: [0.5, 0.3, -3.9623925440362546] },
  { id: 5, name: 'Apollonian', zoom: 1.5, rot: [0.5, 0.5, 0.5], params: [0, 1.0, 0, 0], iters: [8, 14], steps: [96, 300], eps: [0.0005, 0.0003], slicer: [1, 0, 2], base: [0.78, 0.70, 0.64], accent: [0.98, 0.60, 0.35], deepAnchor: [0.1, 0.23, -0.22825424421460339] },
];

function extractWGSL(tsSource) {
  const match = tsSource.match(/export const renderFractal = wgslFn\(`([\s\S]*?)`\);/);
  if (match) return match[1];
  const stripped = stripTypeScriptTypes(tsSource, { mode: 'strip' });
  const jsBody = stripped
    .replace(/^import[\s\S]*?;\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  return new Function('wgslFn', `${jsBody}\nreturn renderFractal;`)((src) => src);
}

class Vec extends Array {
  get x() { return this[0]; } set x(v) { this[0] = v; }
  get y() { return this[1]; } set y(v) { this[1] = v; }
  get z() { return this[2]; } set z(v) { this[2] = v; }
  get w() { return this[3]; } set w(v) { this[3] = v; }
}

const SWIZZLE_MAP = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };

function isSwizzleProp(prop) {
  if (typeof prop !== 'string' || prop.length < 2 || prop.length > 4) return false;
  for (let i = 0; i < prop.length; i++) {
    if (SWIZZLE_MAP[prop[i]] === undefined) return false;
  }
  return true;
}

function wrapVec(v) {
  return new Proxy(v, {
    get(target, prop, receiver) {
      if (isSwizzleProp(prop)) {
        const out = new Vec(prop.length);
        for (let i = 0; i < prop.length; i++) out[i] = target[SWIZZLE_MAP[prop[i]]];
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

function compileWGSLModule(wgslSource, options = {}) {
  const f32Mode = Boolean(options.f32Mode);
  const _f = f32Mode ? Math.fround : (v) => v;
  const _lit = (v) => _f(v);

  const _clone = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      const copy = Vec.from(v);
      if (v.isMat3) copy.isMat3 = true;
      return v.isMat3 ? copy : wrapVec(copy);
    }
    const obj = {};
    for (const k of Object.keys(v)) obj[k] = _clone(v[k]);
    return obj;
  };

  const makeVec = (n, args) => {
    const flat = [];
    for (const a of args) {
      if (Array.isArray(a)) flat.push(...a);
      else flat.push(_f(Number(a)));
    }
    if (flat.length === 1) return wrapVec(Vec.from({ length: n }, () => flat[0]));
    return wrapVec(Vec.from(flat.slice(0, n)));
  };
  const vec2 = (...a) => makeVec(2, a);
  const vec3 = (...a) => makeVec(3, a);
  const vec4 = (...a) => makeVec(4, a);
  const mat3x3 = (...a) => {
    const m = a.length === 1 && Array.isArray(a[0]) ? [...a[0]] : [...a];
    m.isMat3 = true;
    return m;
  };
  const mapOp = (a, b, fn) => {
    if (typeof a === 'number' && typeof b === 'number') return fn(a, b);
    if (Array.isArray(a) && Array.isArray(b)) return wrapVec(Vec.from(a.map((v, i) => fn(v, b[i]))));
    if (Array.isArray(a)) return wrapVec(Vec.from(a.map((v) => fn(v, b))));
    return wrapVec(Vec.from(b.map((v) => fn(a, v))));
  };
  const mapOp3 = (a, b, c, fn) => {
    if (typeof a === 'number' && typeof b === 'number' && typeof c === 'number') return fn(a, b, c);
    const len = Array.isArray(a) ? a.length : (Array.isArray(b) ? b.length : c.length);
    const out = new Vec(len);
    for (let i = 0; i < len; i++) {
      out[i] = fn(Array.isArray(a) ? a[i] : a, Array.isArray(b) ? b[i] : b, Array.isArray(c) ? c[i] : c);
    }
    return wrapVec(out);
  };

  const _add = (a, b) => mapOp(a, b, (x, y) => _f(x + y));
  const _sub = (a, b) => mapOp(a, b, (x, y) => _f(x - y));
  const _div = (a, b) => mapOp(a, b, (x, y) => _f(x / y));
  const _mul = (a, b) => {
    if (a && a.isMat3 && Array.isArray(b)) {
      return vec3(
        _f(_f(_f(a[0] * b[0]) + _f(a[3] * b[1])) + _f(a[6] * b[2])),
        _f(_f(_f(a[1] * b[0]) + _f(a[4] * b[1])) + _f(a[7] * b[2])),
        _f(_f(_f(a[2] * b[0]) + _f(a[5] * b[1])) + _f(a[8] * b[2]))
      );
    }
    return mapOp(a, b, (x, y) => _f(x * y));
  };
  const _neg = (a) => (Array.isArray(a) ? wrapVec(Vec.from(a.map((v) => _f(-v)))) : _f(-a));
  const map1 = (a, fn) => (Array.isArray(a) ? wrapVec(Vec.from(a.map(fn))) : fn(a));

  const _bcBuf = new ArrayBuffer(4);
  const _bcView = new DataView(_bcBuf);
  const _bitcast_u32 = (x) => { _bcView.setFloat32(0, Number(x), true); return _bcView.getUint32(0, true); };
  const _bitcast_i32 = (x) => { _bcView.setFloat32(0, Number(x), true); return _bcView.getInt32(0, true); };
  const _bitcast_f32 = (x) => { _bcView.setUint32(0, Number(x) >>> 0, true); return _f(_bcView.getFloat32(0, true)); };

  const f32 = (x) => map1(x, (v) => _f(Number(v)));
  const i32 = (x) => map1(x, (v) => Math.trunc(Number(v)));
  const u32 = (x) => map1(x, (v) => Number(v) >>> 0);
  const sin = (x) => map1(x, (v) => _f(Math.sin(v)));
  const cos = (x) => map1(x, (v) => _f(Math.cos(v)));
  const acos = (x) => map1(x, (v) => _f(Math.acos(v)));
  const atan2 = (y, x) => mapOp(y, x, (vy, vx) => _f(Math.atan2(vy, vx)));
  const pow = (x, y) => mapOp(x, y, (vx, vy) => _f(Math.pow(vx, vy)));
  const log = (x) => map1(x, (v) => _f(Math.log(v)));
  const log2 = (x) => map1(x, (v) => _f(Math.log2(v)));
  const exp = (x) => map1(x, (v) => _f(Math.exp(v)));
  const exp2 = (x) => map1(x, (v) => _f(Math.pow(2, v)));
  const sqrt = (x) => map1(x, (v) => _f(Math.sqrt(v)));
  const inverseSqrt = (x) => map1(x, (v) => _f(1 / Math.sqrt(v)));
  const abs = (x) => map1(x, (v) => _f(Math.abs(v)));
  const round = (x) => map1(x, (v) => _f(Math.round(v)));
  const floor = (x) => map1(x, (v) => _f(Math.floor(v)));
  const trunc = (x) => map1(x, (v) => _f(Math.trunc(v)));
  const fract = (x) => map1(x, (v) => _f(v - Math.floor(v)));
  const fma = (a, b, c) => mapOp3(a, b, c, (x, y, z) => _f(x * y + z));
  const min = (a, b) => mapOp(a, b, Math.min);
  const max = (a, b) => mapOp(a, b, Math.max);
  const clamp = (x, lo, hi) => min(max(x, lo), hi);
  const mix = (a, b, t) => _add(a, _mul(_sub(b, a), t));
  const smoothstep = (e0, e1, x) => {
    const t = clamp(_div(_sub(x, e0), _sub(e1, e0)), _f(0.0), _f(1.0));
    return _mul(t, _mul(t, _sub(_f(3.0), _mul(_f(2.0), t))));
  };
  const dot = (a, b) => {
    let s = _f(0);
    for (let i = 0; i < a.length; i++) s = _f(s + _f(a[i] * b[i]));
    return s;
  };
  const cross = (a, b) => vec3(
    _f(_f(a[1] * b[2]) - _f(a[2] * b[1])),
    _f(_f(a[2] * b[0]) - _f(a[0] * b[2])),
    _f(_f(a[0] * b[1]) - _f(a[1] * b[0]))
  );
  const length = (a) => _f(Math.sqrt(dot(a, a)));
  const normalize = (a) => {
    const l = length(a);
    return wrapVec(Vec.from(a.map((v) => _f(v / l))));
  };
  const select = (fVal, tVal, cond) => (cond ? tVal : fVal);

  const transpileExpr = (exprStr) => {
    const tokens = [];
    let i = 0;
    while (i < exprStr.length) {
      const s = exprStr.slice(i);
      let m;
      if ((m = s.match(/^\s+/))) { i += m[0].length; continue; }
      if ((m = s.match(/^bitcast\s*<\s*(f32|i32|u32)\s*>/))) {
        tokens.push({ type: 'ident', val: `_bitcast_${m[1]}` });
        i += m[0].length; continue;
      }
      if ((m = s.match(/^(?:vec[234]|mat3x3)\s*<\s*(?:f32|i32|u32)\s*>/))) {
        tokens.push({ type: 'ident', val: m[0].replace(/\s*<\s*(?:f32|i32|u32)\s*>/, '') });
        i += m[0].length; continue;
      }
      if ((m = s.match(/^(vec[234]|mat3x3)f\b/))) {
        tokens.push({ type: 'ident', val: m[1] });
        i += m[0].length; continue;
      }
      if ((m = s.match(/^(0x[0-9a-fA-F]+)([ui])?/))) {
        tokens.push({ type: 'num', val: m[2] === 'u' ? `(${m[1]} >>> 0)` : m[1] });
        i += m[0].length; continue;
      }
      if ((m = s.match(/^((?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?)([fiu])?/i))) {
        const raw = m[1];
        const suf = (m[2] || '').toLowerCase();
        const isFloat = suf === 'f' || raw.includes('.') || /e/i.test(raw);
        const val = suf === 'u' ? `(${raw} >>> 0)` : (isFloat ? `_lit(${raw})` : raw);
        tokens.push({ type: 'num', val });
        i += m[0].length; continue;
      }
      if ((m = s.match(/^[a-zA-Z_][a-zA-Z0-9_]*/))) {
        tokens.push({ type: 'ident', val: m[0] });
        i += m[0].length; continue;
      }
      if ((m = s.match(/^(?:==|!=|<=|>=|&&|\|\||<<|>>)/))) {
        tokens.push({ type: 'op', val: m[0] });
        i += m[0].length; continue;
      }
      if ((m = s.match(/^[+\-*/%^|&<>(),.!]/))) {
        tokens.push({ type: m[0], val: m[0] });
        i += 1; continue;
      }
      throw new Error(`Unexpected token in WGSL expression: ${s.slice(0, 20)}`);
    }

    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const prec = {
      '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
      '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7,
      '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
    };

    const parsePrimary = () => {
      const t = next();
      let node;
      if (t.type === '-') node = `_neg(${parseBP(11)})`;
      else if (t.type === '!') node = `(!${parseBP(11)})`;
      else if (t.type === '+') node = parseBP(11);
      else if (t.type === '(') { node = `(${parseBP(0)})`; next(); }
      else node = t.val;

      while (peek() && (peek().type === '(' || peek().type === '.')) {
        const p = next();
        if (p.type === '(') {
          const args = [];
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

    const parseBP = (minBP) => {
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
        else left = `(${left} ${op} ${right})`;
      }
      return left;
    };

    return parseBP(0);
  };

  let code = wgslSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const structDefs = [];
  const structNames = [];
  code = code.replace(/struct\s+([a-zA-Z0-9_]+)\s*\{([\s\S]*?)\}/g, (_, sName, body) => {
    structNames.push(sName);
    const fields = body.split(/[,\n]/).map((f) => f.trim().split(':')[0].trim()).filter(Boolean);
    const params = fields.join(', ');
    const entries = fields.map((f) => `${f}: _clone(${f})`).join(', ');
    structDefs.push(`const ${sName} = (${params}) => ({ ${entries} });`);
    return '';
  });

  const fnNames = [];
  code = code.replace(/fn\s+([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\)\s*->\s*[a-zA-Z0-9_<>]+\s*\{/g, (_, name, args) => {
    fnNames.push(name);
    const paramNames = args.split(',').map((a) => a.trim().split(':')[0].trim()).filter(Boolean);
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
    let m;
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
      const fnMap = { '+=': '_add', '-=': '_sub', '*=': '_mul', '/=': '_div' };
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

function splitOrigin3(pos, vec3) {
  const split = (v) => {
    const hi = Math.fround(v);
    const lo = Math.fround(v - hi);
    const sub = Math.fround(v - hi - lo);
    return [hi, lo, sub];
  };
  const [hx, lx, sx] = split(pos[0]);
  const [hy, ly, sy] = split(pos[1]);
  const [hz, lz, sz] = split(pos[2]);
  return { hi: vec3(hx, hy, hz), lo: vec3(lx, ly, lz), sub: vec3(sx, sy, sz) };
}

function eulerXYZToMat3ColMajor(rx, ry, rz) {
  const a = Math.cos(rx), b = Math.sin(rx);
  const c = Math.cos(ry), d = Math.sin(ry);
  const e = Math.cos(rz), f = Math.sin(rz);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  return [
    c * e,            af + be * d,  bf - ae * d,
    -c * f,           ae - bf * d,  be + af * d,
    d,                -b * c,       a * c,
  ];
}

function parseArgs(argv) {
  let typeFilter = null;
  let zooms = [0.35, 1.0, 4.5, 15.0, 1e6, 1e10, 1e12];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--type' && argv[i + 1] !== undefined) {
      typeFilter = Number(argv[++i]);
    } else if (argv[i] === '--zoom' && argv[i + 1] !== undefined) {
      zooms = argv[++i].split(',').map(Number).filter((n) => Number.isFinite(n) && n > 0);
    }
  }
  return { typeFilter, zooms };
}

function main() {
  const { typeFilter, zooms } = parseArgs(process.argv.slice(2));
  const tsSource = fs.readFileSync(shaderPath, 'utf8');
  const wgsl = extractWGSL(tsSource);
  const shader = compileWGSLModule(wgsl, { f32Mode: true });
  const { vec2, vec3, vec4, mat3x3, renderFractal, getFractalData, getMandelbulbF32 } = shader;

  let failures = 0;
  const check = (cond, msg) => {
    if (!cond) {
      failures++;
      console.error(`FAIL: ${msg}`);
    }
  };

  // DE safety invariants on Mandelbulb (f32Mode)
  const mbOrigin = getMandelbulbF32(vec3(0, 0, 0), 8.0, 0.0, 0.0, 12.0, 0.0, 0.0, 256.0);
  const mbInterior = getMandelbulbF32(vec3(0, 0, -0.5), 8.0, 0.0, 0.0, 16.0, 0.0, 0.0, 256.0);
  const mbFar = getMandelbulbF32(vec3(0, 0, -13.14), 8.0, 0.0, 0.0, 12.0, Math.log2(0.35), 0.0, 256.0);
  check(Number.isFinite(mbOrigin.x) && Number.isFinite(mbOrigin.y), `Mandelbulb origin NaN/Inf: ${mbOrigin}`);
  check(mbInterior.x < -0.02, `Mandelbulb interior d >= -0.02 (${mbInterior.x}) risks GPU stall`);
  check(mbFar.x <= (13.14 - 2.05) * 0.35 + 1e-4, `Mandelbulb far-exterior overshoot (${mbFar.x})`);

  const targets = typeFilter === null ? FRACTALS : FRACTALS.filter((f) => f.id === typeFilter);
  if (targets.length === 0) {
    console.error(`No fractal matched --type ${typeFilter}`);
    process.exit(1);
  }

  console.log('Fractal WGSL CPU Probe (f32Mode settled quality @ 800x600)');
  console.log('-------------------------------------------------------------------------');

  for (const f of targets) {
    const useAnchoredCam = (z) => z > 2048;
    const idMat = mat3x3(1, 0, 0, 0, 1, 0, 0, 0, 1);
    const defaultMat = mat3x3(...eulerXYZToMat3ColMajor(...f.rot));
    const paramsVec = vec4(...f.params);

    const oTest = splitOrigin3([0.2, -0.3, -1.5], vec3);
    const deTest = getFractalData(
      oTest.hi, oTest.lo, oTest.sub, vec3(0, 0, 0),
      f.id, paramsVec, f.iters[1], 0.0, 1.0, f.slicer[0], f.slicer[1], f.slicer[2], 0.0, 0.0, 0
    );
    check(Number.isFinite(deTest.x) && Number.isFinite(deTest.y), `${f.name} DE produced non-finite value`);

    const zoomList = zooms.includes(f.zoom) ? zooms : [f.zoom, ...zooms];
    for (const z of zoomList) {
      const worldScale = 1.0 / z;
      const log2Zoom = Math.log2(z);
      const precisionMode = z > 2048 ? 1 : 0;
      const rotMat = useAnchoredCam(z) ? idMat : defaultMat;
      const anchor = useAnchoredCam(z) ? f.deepAnchor : [0, 0, 0];
      // Eye = anchor + rot * (0, 0, -5) * worldScale
      const fwdZ = useAnchoredCam(z) ? 1.0 : defaultMat[8];
      const fwdX = useAnchoredCam(z) ? 0.0 : defaultMat[6];
      const fwdY = useAnchoredCam(z) ? 0.0 : defaultMat[7];
      const eye = [
        anchor[0] - fwdX * 5.0 * worldScale,
        anchor[1] - fwdY * 5.0 * worldScale,
        anchor[2] - fwdZ * 5.0 * worldScale,
      ];
      const o = splitOrigin3(eye, vec3);

      const sampleUVs = [[0.5, 0.5], [0.35, 0.55]];
      let anyHit = false;
      const lumList = [];

      for (const [u, v] of sampleUVs) {
        const rgba = renderFractal(
          vec2(u, v),
          vec2(800, 600),
          f.id,
          o.hi,
          o.lo,
          o.sub,
          worldScale,
          log2Zoom,
          rotMat,
          0.0,
          precisionMode,
          vec2(0, 0),
          0,
          0.0,
          0,
          f.iters[0],
          f.iters[1],
          1.0,
          f.steps[0],
          f.steps[1],
          f.eps[0],
          f.eps[1],
          useAnchoredCam(z) ? 0.0 : f.slicer[0],
          f.slicer[1],
          f.slicer[2],
          paramsVec,
          vec3(...f.base),
          vec3(...f.accent)
        );

        const finite = rgba.every((c, idx) => Number.isFinite(c) && c >= 0 && (idx === 3 ? c <= 1.0001 : c <= 4.0001));
        check(finite, `${f.name} z=${z} uv=(${u},${v}) out-of-range RGBA: ${rgba}`);
        const lum = rgba[0] + rgba[1] + rgba[2];
        if (lum > 0.01) anyHit = true;
        lumList.push(lum.toFixed(3));
      }

      if (z >= 0.35 && z <= 4.5 && f.id === 0) {
        check(anyHit, `Mandelbulb z=${z} returned all-black pixels across sample UVs`);
      }
      if (z >= 1e6 && (f.id === 0 || f.id === 1 || f.id === 3)) {
        check(anyHit, `${f.name} deep zoom z=${z} missed anchored surface target`);
      }
      console.log(
        `${f.name.padEnd(14)} | zoom=${String(z).padStart(7)} | mode=${precisionMode ? 'df64' : ' f32'} | DE(-1.5)=${deTest.x.toFixed(4)} | lum(center,off)=[${lumList.join(', ')}] | ${anyHit ? 'HIT' : 'MISS'}`
      );
    }
  }

  console.log('-------------------------------------------------------------------------');
  if (failures > 0) {
    console.error(`Probe failed with ${failures} error(s).`);
    process.exit(1);
  }
  console.log('All WGSL shader checks passed.');
}

main();
