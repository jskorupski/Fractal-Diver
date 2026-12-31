import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

/**
 * Stamps a deterministic SHA-256 build hash (`CACHE_VERSION`) and hashed JS/CSS bundle list
 * into `dist/sw.js` after every production build so offline SW caches stay cleanly versioned.
 */
export function pwaAutoVersionPlugin(distDirOverride?: string): Plugin {
  return {
    name: 'fractal-diver-pwa-auto-version',
    apply: 'build',
    closeBundle() {
      const distDir = distDirOverride ?? fileURLToPath(new URL('./dist', import.meta.url));
      const swPath = path.join(distDir, 'sw.js');
      const indexHtmlPath = path.join(distDir, 'index.html');
      const assetsDir = path.join(distDir, 'assets');
      const manifestPath = path.join(distDir, 'manifest.webmanifest');
      const pkgPath = path.resolve(distDir, '..', 'package.json');

      if (!existsSync(swPath) || !existsSync(indexHtmlPath)) return;

      const hash = createHash('sha256');
      hash.update(readFileSync(indexHtmlPath));

      if (existsSync(manifestPath)) {
        hash.update(readFileSync(manifestPath));
      }

      const assetUrls: string[] = [];
      if (existsSync(assetsDir)) {
        for (const file of readdirSync(assetsDir).sort()) {
          if (file.endsWith('.js') || file.endsWith('.css')) {
            hash.update(readFileSync(path.join(assetsDir, file)));
            assetUrls.push(`/assets/${file}`);
          }
        }
      }

      const shortHash = hash.digest('hex').slice(0, 8);
      let pkgVersion = '0.0.0';
      if (existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
          if (pkg.version) pkgVersion = pkg.version;
        } catch {
          // Ignore malformed package.json
        }
      }

      const cacheVersion = `fractal-diver-v${pkgVersion}-${shortHash}`;
      let swContent = readFileSync(swPath, 'utf8');
      const cacheVersionRe = /const CACHE_VERSION = ['"][^'"]+['"];/;
      if (!cacheVersionRe.test(swContent)) {
        throw new Error(
          `pwaAutoVersionPlugin: missing CACHE_VERSION marker in ${swPath}`,
        );
      }
      swContent = swContent.replace(
        cacheVersionRe,
        `const CACHE_VERSION = '${cacheVersion}';`,
      );
      if (assetUrls.length > 0) {
        const appShellUrlsRe = /const APP_SHELL_URLS = \[\r?\n/;
        if (!appShellUrlsRe.test(swContent)) {
          throw new Error(
            `pwaAutoVersionPlugin: missing APP_SHELL_URLS marker in ${swPath}`,
          );
        }
        const entries = assetUrls.map((u) => `  '${u}',`).join('\n');
        swContent = swContent.replace(
          appShellUrlsRe,
          `const APP_SHELL_URLS = [\n${entries}\n`,
        );
      }
      writeFileSync(swPath, swContent, 'utf8');
    },
  };
}

const SHADER_FILE_RE = /\/src\/shaders\/(?!.*\.test\.ts$).+\.ts$/;
const WGSL_SYM_SINGLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const WGSL_SYM_PREFIXES = 'WVYQJKUXZBDGHLMNPRSTACFEOI';
const WGSL_SYM_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

const WGSL_EXCLUDED_SYMS = new Set([
  // Public WGSL shader entrypoints
  'renderFractal',
  'renderFractalF32',
  'renderFractalDf64',
  'renderFractalDf64Fma',
  // Uniform parameter names (plus any identifier matching /^uniform/)
  'vUv',
  // WGSL keywords, storage classes, and control flow
  'fn', 'let', 'var', 'const', 'struct', 'if', 'else', 'for', 'while', 'loop',
  'switch', 'case', 'default', 'break', 'continue', 'return', 'discard',
  'of', 'do', 'as', 'is',
  'true', 'false', 'alias', 'override', 'enable', 'diagnostic',
  'private', 'workgroup', 'storage', 'read', 'write', 'read_write', 'function', 'in', 'out',
  // WGSL types and builtin constructors
  'f32', 'f16', 'i32', 'u32', 'bool', 'void',
  'vec2', 'vec3', 'vec4', 'vec2f', 'vec3f', 'vec4f',
  'vec2i', 'vec3i', 'vec4i', 'vec2u', 'vec3u', 'vec4u', 'vec2h', 'vec3h', 'vec4h',
  'ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4',
  'mat2x2', 'mat2x3', 'mat2x4', 'mat3x2', 'mat3x3', 'mat3x4', 'mat4x2', 'mat4x3', 'mat4x4',
  'mat2x2f', 'mat3x3f', 'mat4x4f', 'array', 'ptr', 'atomic', 'sampler', 'texture_2d',
  // WGSL builtin functions
  'bitcast', 'select', 'clamp', 'mix', 'step', 'smoothstep', 'fma', 'saturate',
  'dot', 'cross', 'length', 'distance', 'normalize', 'reflect', 'refract', 'faceForward',
  'abs', 'sign', 'min', 'max', 'pow', 'exp', 'exp2', 'log', 'log2', 'sqrt', 'inverseSqrt',
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh',
  'fract', 'floor', 'ceil', 'round', 'trunc', 'modf', 'frexp', 'ldexp',
  'degrees', 'radians', 'all', 'any', 'dpdx', 'dpdy', 'fwidth',
  'countOneBits', 'reverseBits', 'extractBits', 'insertBits', 'firstLeadingBit', 'firstTrailingBit',
  'textureLoad', 'textureSample', 'textureStore', 'textureDimensions', 'screenCoordinate',
  // Struct field names & vector swizzles
  'hi', 'lo', 'sub', 'x', 'y', 'z', 'w', 'a', 'b', 'c', 'r', 'g',
  'rgb', 'rgba', 'bgra', 'xy', 'xz', 'yz', 'zw', 'xyz', 'xyzw', 'rg', 'ba',
]);

function collectShaderTsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectShaderTsFiles(full, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Walks TypeScript source and invokes `onSegment` on every static segment inside
 * backtick template literals while leaving `${...}` interpolations (including nested
 * braces and nested template literals) intact.
 */
function transformTemplateLiterals(source: string, onSegment: (seg: string) => string): string {
  const len = source.length;
  let i = 0;
  let out = '';

  const skipQuoted = (quote: string): string => {
    const start = i;
    i += 1;
    while (i < len) {
      if (source[i] === '\\') {
        i += 2;
        continue;
      }
      if (source[i] === quote) {
        i += 1;
        break;
      }
      i += 1;
    }
    return source.slice(start, i);
  };

  const skipLineComment = (): string => {
    const start = i;
    while (i < len && source[i] !== '\n') i += 1;
    return source.slice(start, i);
  };

  const skipBlockComment = (): string => {
    const start = i;
    i += 2;
    while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
    if (i < len) i += 2;
    return source.slice(start, i);
  };

  const consumeTemplate = (): string => {
    let tplOut = '`';
    i += 1;
    let segStart = i;
    while (i < len) {
      if (source[i] === '\\') {
        i += 2;
        continue;
      }
      if (source[i] === '`') {
        tplOut += onSegment(source.slice(segStart, i)) + '`';
        i += 1;
        return tplOut;
      }
      if (source[i] === '$' && source[i + 1] === '{') {
        tplOut += onSegment(source.slice(segStart, i)) + '${';
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          const ch = source[i];
          if (ch === "'" || ch === '"') {
            tplOut += skipQuoted(ch);
          } else if (ch === '/' && source[i + 1] === '/') {
            tplOut += skipLineComment();
          } else if (ch === '/' && source[i + 1] === '*') {
            tplOut += skipBlockComment();
          } else if (ch === '`') {
            tplOut += consumeTemplate();
          } else if (ch === '{') {
            depth += 1;
            tplOut += ch;
            i += 1;
          } else if (ch === '}') {
            depth -= 1;
            tplOut += ch;
            i += 1;
          } else {
            tplOut += ch;
            i += 1;
          }
        }
        segStart = i;
        continue;
      }
      i += 1;
    }
    return tplOut + onSegment(source.slice(segStart, i));
  };

  while (i < len) {
    const ch = source[i];
    if (ch === "'" || ch === '"') {
      out += skipQuoted(ch);
    } else if (ch === '/' && source[i + 1] === '/') {
      out += skipLineComment();
    } else if (ch === '/' && source[i + 1] === '*') {
      out += skipBlockComment();
    } else if (ch === '`') {
      out += consumeTemplate();
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

function buildWgslSymbolMap(shadersDir: string): Map<string, string> {
  const counts = new Map<string, number>();
  const dynamicExcluded = new Set<string>();
  const allIdents = new Set<string>();

  for (const filePath of collectShaderTsFiles(shadersDir)) {
    const source = readFileSync(filePath, 'utf8');
    transformTemplateLiterals(source, (seg) => {
      const stripped = seg
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('//'))
        .join('\n')
        .replace(/\b0x[0-9a-fA-F]+[ui]?\b|(?:\b\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?[fiu]?/gi, ' ');

      for (const sm of stripped.matchAll(/\bstruct\s+[a-zA-Z_]\w*\s*\{([^}]*)\}/g)) {
        for (const field of sm[1].split(/[,\n]/)) {
          const fname = field.trim().split(':')[0].trim();
          if (fname) dynamicExcluded.add(fname);
        }
      }
      for (const dm of stripped.matchAll(/\.([a-zA-Z_]\w*)/g)) {
        dynamicExcluded.add(dm[1]);
      }
      for (const im of stripped.matchAll(/(?<![.\w$])([a-zA-Z_]\w*)(?![\w$])/g)) {
        const ident = im[1];
        allIdents.add(ident);
        if (
          ident.length < 2 ||
          ident.startsWith('uniform') ||
          WGSL_EXCLUDED_SYMS.has(ident) ||
          dynamicExcluded.has(ident)
        ) {
          continue;
        }
        counts.set(ident, (counts.get(ident) ?? 0) + 1);
      }
      return seg;
    });
  }

  for (const field of dynamicExcluded) {
    counts.delete(field);
  }

  const sortedSyms = [...counts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([sym]) => sym);

  const symMap = new Map<string, string>();
  let slot = 0;
  const maxTwoCharSlots = WGSL_SYM_SINGLE.length + WGSL_SYM_PREFIXES.length * WGSL_SYM_CHARS.length;

  const nextCandidate = (): string => {
    while (true) {
      const idx = slot++;
      let cand: string;
      if (idx < WGSL_SYM_SINGLE.length) {
        cand = WGSL_SYM_SINGLE[idx];
      } else if (idx < maxTwoCharSlots) {
        const offset = idx - WGSL_SYM_SINGLE.length;
        const prefix = WGSL_SYM_PREFIXES[Math.floor(offset / WGSL_SYM_CHARS.length)];
        const ch = WGSL_SYM_CHARS[offset % WGSL_SYM_CHARS.length];
        cand = `${prefix}${ch}`;
      } else {
        cand = `_${idx}`;
      }
      const isExcludedPresent =
        WGSL_EXCLUDED_SYMS.has(cand) || dynamicExcluded.has(cand) || allIdents.has(cand);
      if (!isExcludedPresent) return cand;
    }
  };

  for (const sym of sortedSyms) {
    symMap.set(sym, nextCandidate());
  }
  return symMap;
}

/**
 * Compacts static WGSL template string segments across `src/shaders/**\/*.ts` (excluding
 * `*.test.ts`) during production builds using deterministic build-time frequency-sorted
 * private symbol renaming while preserving entry points, uniforms, WGSL builtins, struct
 * fields, and `${...}` template interpolation boundaries untouched.
 */
export function wgslCompactPlugin(shadersDirOverride?: string): Plugin {
  const shadersDir =
    shadersDirOverride ?? fileURLToPath(new URL('./src/shaders', import.meta.url));
  let symMap: Map<string, string> | null = null;
  const getSymMap = (): Map<string, string> => {
    if (!symMap) symMap = buildWgslSymbolMap(shadersDir);
    return symMap;
  };

  return {
    name: 'fractal-diver-wgsl-compact',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      symMap = buildWgslSymbolMap(shadersDir);
    },
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/').split('?')[0];
      if (!SHADER_FILE_RE.test(normalized)) return null;
      const activeMap = getSymMap();
      const compacted = transformTemplateLiterals(code, (seg) => {
        const hadLead = /^\s/.test(seg);
        const hadTrail = /\s$/.test(seg);
        const cleaned = seg
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('//'))
          .join(' ')
          .replace(/  +/g, ' ')
          .replace(/ *([(){},;:]) */g, '$1')
          .replace(/ *(\*|==|!=|<=|>=|&&|\|\||->|=) */g, '$1')
          .replace(/(?<![/*]) *\/ *(?![/*])/g, '/')
          .replace(/(?<![<>\-]) *([<>]) *(?![<>=])/g, '$1')
          .replace(/(?<=[0-9)\]]) *([+\-]) *(?=[a-zA-Z0-9_(])/g, '$1')
          .replace(/(?<!\b(?:return|else|case))(?<=[a-zA-Z0-9_)\].]) *([+\-]) *(?=[a-zA-Z0-9_(.])/g, '$1')
          .replace(/\bvec([234])<f32>/g, 'vec$1f')
          .replace(/\bmat3x3<f32>/g, 'mat3x3f')
          .replace(/\bvec3f\(0\.0,0\.0,0\.0\)/g, 'vec3f(0.0)')
          .replace(/\bvec2f\(0\.0,0\.0\)/g, 'vec2f(0.0)')
          .replace(/(?<![.\w])(\d+)\.0(?![0-9eE])/g, '$1.')
          .replace(/(?<![.\w])0(\.\d+)/g, '$1')
          .replace(/\bvar ([a-zA-Z_]\w*):(?:i32|vec[234]f)=/g, 'var $1=')
          .replace(/\bvar ([a-zA-Z_]\w*):u32=(?=(?:\d+|0x[0-9a-fA-F]+)u\b|u32\(|bitcast<u32>\()/g, 'var $1=')
          .replace(/\bvar ([a-zA-Z_]\w*):f32=(?=(?:-?(?:\d+\.\d*|\.\d+|\d+[eE][+-]?\d+)[fF]?|-?\d+[fF]|[a-zA-Z_]\w*(?:\.[xyzwrgba]+)?)(?:[;,\s)]|$))/g, 'var $1=')
          .replace(/,}/g, '}')
          .replace(/(?<![.\w$])([a-zA-Z_]\w*)(?![\w$])/g, (m) => activeMap.get(m) ?? m);
        if (!cleaned) return hadLead || hadTrail ? ' ' : '';
        return `${hadLead ? ' ' : ''}${cleaned}${hadTrail ? ' ' : ''}`;
      });
      return { code: compacted, map: null };
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), wgslCompactPlugin(), cloudflare(), pwaAutoVersionPlugin()],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      { find: /^three$/, replacement: 'three/webgpu' },
    ],
  },
  optimizeDeps: {
    include: ['three/webgpu', 'three/tsl'],
  },
  server: {
    hmr: mode !== 'production',
  },
  build: {
    // Three.js WebGPU + TSL node system compiles as a cohesive ~1.2 MB engine chunk
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'three-webgpu',
              test: /node_modules[\\/]three/,
              priority: 20,
            },
            {
              name: 'vendor',
              test: /node_modules/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
}));
