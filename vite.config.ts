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
      swContent = swContent.replace(
        /const CACHE_VERSION = ['"][^'"]+['"];/,
        `const CACHE_VERSION = '${cacheVersion}';`,
      );
      if (assetUrls.length > 0) {
        const entries = assetUrls.map((u) => `  '${u}',`).join('\n');
        swContent = swContent.replace(
          /const APP_SHELL_URLS = \[\r?\n/,
          `const APP_SHELL_URLS = [\n${entries}\n`,
        );
      }
      writeFileSync(swPath, swContent, 'utf8');
    },
  };
}

const WGSL_PRIVATE_SYMS = [
  'scaleFactor', 'iterFloat', 'orbitTrap', 'scaleLog2', 'derivative', 'coneWorld', 'dfBarrier',
  'totalDist', 'POW2_NEG60', 'derivLog2', 'safeScale', 'safePower', 'prevScaleLog2', 'fractalType',
  'effectiveSettle', 'zoomScale', 'coneRatio', 'prevScale', 'dfTwoProd', 'dfTwoSum', 'dfQuickTwoSum',
  'dfFloorFrac', 'df3DotSelf', 'df3FromVec3', 'df3ToVec3', 'tfQuickTwoSum', 'tfTwoSum', 'tfTwoProd',
  'getItersPerOctave', 'getColorPalette', 'f32ComplexPowInt',
  'getMandelbulbF32', 'getMengerSpongeF32', 'getJuliaF32', 'getSierpinskiF32', 'getMandelboxF32', 'getApollonianF32',
  'getMandelbulbDf64', 'getMengerSpongeDf64', 'getMengerSpongeTf', 'getJuliaDf64', 'getSierpinskiDf64', 'getMandelboxDf64', 'getApollonianDf64',
  'rayDirection', 'signedDist', 'prevSigned', 'hasValidLastDist', 'lastValidDist', 'relaxCooldown', 'wasOverRelaxed', 'minHitDist', 'stepCount',
  'log2Zoom', 'hasBlend', 'trapCurr', 'trapPrev', 'dfAddF32', 'dfMulF32', 'scaleBias', 'effectiveEpsilon', 'deltaFrac', 'interactiveDfSteps',
  'clampedSettle', 'hitNormalConeWorld', 'mandelbulbFinalDist', 'df64MinConeWorld', 'settledDfSteps', 'hitDeltaFrac', 'originSub', 'derivBias',
  'zeroGuard', 'dfBarrier3', 'originHi', 'originLo', 'slicerEnabled', 'precisionMode', 'derivWorld', 'slicerOffset', 'slicerAxis',
  'normalEpsFrac', 'prevTrap', 'tfMengerFoldCoord', 'juliaFinalDist', 'hitIterFloat', 'evalDelta', 'safeMorph', 'clampedIter', 'axisCoord',
  'hitOrbitTrap', 'thetaPow', 'prevStepRadius', 'prevStepLength', 'kEscape', 'basePhase', 'stepWeight', 'prevDist', 'stepIdx',
  'startPlaneFrac', 'origAxisFrac', 'coneOctaves', 'hitNormal', 'camForward', 'peelDepthWorld', 'peelWorld',
  'maxIterCap', 'interactiveTargetSteps', 'fixedRadius', 'dfComplexPowInt', 'epsFloorFrac', 'pixelScale', 'escapeDist',
  'hitAoConeWorld', 'dfQuickTwoSum3', 'prevFolds', 'prevCount', 'stepsDone', 'cellShift', 'settledTargetSteps',
  'aoDistScale', 'activeOmega', 'apexStretch', 'lastOrbitTrap', 'lastIterFloat', 'threshold', 'df3Length',
  'minRadius', 'f32FloorFrac', 'hitConeWorld', 'unitNormal',
  'dfMul', 'dfAdd', 'dfTwoSqr', 'dfSinCos', 'dfSub', 'dfSubF32', 'dfBoxFold1', 'dfSqr', 'dfTwoSum3',
  'df64FloorFrac', 'df3MulDf', 'tfAddF32', 'df3MulF32', 'dfSplit', 'dfSqrt', 'dfFract', 'df3Add',
  'dfInvSqrt', 'dfAtan2', 'tfMulF32', 'focalLength',
  'blendW', 'params', 'radius', 'resolution', 'evalCone', 'hasTwist', 'r2Approx', 'prevZy', 'hasPrev',
  'maxSteps', 'lastDist', 'absMorph', 'phiPow', 'coneFade', 'phaseShift', 'canPeriod2', 'planeWorld',
  'fixOverMin', 'mainLightDir', 'diffSC', 'ambientOcclusion', 'fixR2Raw', 'hitGeomInit', 'tPlane',
  'rawNormal', 'rawDist', 'invRho', 'safeMinR2', 'didIter', 'maxFolded', 'kConeMbox', 'itersPerOctave',
  'pixelFootprint', 'normalEpsWorld', 'lastSigned', 'dirAxis', 'hitSign', 'loopIter',
  'makePointDf', 'maxOriginAbs', 'maxOriginAbsTop', 'focalOctaves', 'isViewPeel', 'safeGap',
  'dirFwd', 'hitThreshold', 'epsFloorWorld', 'mainDiffuse', 'fillLightDir', 'fillDiffuse',
  'halfVector', 'boostedFactor', 'colorFactor', 'exhaustMult', 'approachSign', 'crossDist',
  'kConeSierp', 'kConeSierpDf', 'kConeDf', 'kEscapeDf', 'baseSteps', 'baseIter', 'baseOmega',
  'stepLen', 'baseStep', 'fogFactor', 'fogDist', 'finalColor', 'rawColor', 'jitteredUv',
  'uvCoords', 'specular', 'accentColor', 'baseColor', 'variation', 'scaleM1', 'zHiPost',
  'kCone', 'dCurr', 'dPrev', 'phase', 'scale', 'folds', 'point', 'constant', 'twist',
  'baseR', 'baseI', 'safeT', 'nearUnit', 'isInside', 'hasMorph', 'isIntPow', 'hasTilt',
  'effCarve', 'nextTrap', 'fixR2', 'hasShift', 'scTheta', 'INV_SQRT2_HI', 'INV_SQRT2_LO',
  'expInt', 'sumSC', 'intPow', 'prevZ', 'minR2', 'planeFrac', 'hrWorld', 'sPoly', 'cPoly',
  'normal', 'invSqrt2', 'hasRot', 'minR2Raw', 'sMask', 'oAxisDf', 'rimBase', 'safeR',
  'factor', 'PI_4_HI', 'PI_4_LO', 'PI_2_HI', 'PI_2_LO', 'LN2_HI', 'LN2_LO', 'dfDiv',
  'cosPPhi', 'sinPPhi', 'dfExp', 'dfLog', 'prevZx', 'prevZz', 'stepAO', 'targetAO',
  'isHit', 'distAO', 'pApprox', 'power', 'morph', 'carve',
  'rDfFinal', 'rDfN', 'invR2', 'zTerm', 'zrSin', 'zrCos', 'pCos', 'pSin',
  'cPhi', 'sPhi', 'scPhi', 'rPowN', 'cTDf', 'sTDf', 'r2Df', 'rho2',
  'sinTP', 'cosTP', 'sinPPi', 'cosPPi', 'alpha', 'theta', 'safeRaw', 'rawNorm2',
  'diffuse', 'ptScaled', 'subDelta', 'loPart', 'tFrac', 'data',
] as const;
const WGSL_SYM_PREFIXES = 'WVYQJK';
const WGSL_SYM_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const WGSL_SYM_MAP = new Map<string, string>(
  WGSL_PRIVATE_SYMS.map((s, i) => [
    s,
    `${WGSL_SYM_PREFIXES[Math.floor(i / WGSL_SYM_CHARS.length)]}${WGSL_SYM_CHARS[i % WGSL_SYM_CHARS.length]}`,
  ]),
);
const WGSL_SYM_RE = new RegExp(`(?<![.\\w$])(?:${WGSL_PRIVATE_SYMS.join('|')})(?![\\w$])`, 'g');

/**
 * Compacts static WGSL template string segments in `src/shaders/fractalEngine.ts` during
 * production builds by trimming horizontal/line whitespace, full-line `//` comments, and
 * private internal WGSL helper/local names while preserving entry points, uniforms, and
 * template interpolation boundaries untouched.
 */
export function wgslCompactPlugin(): Plugin {
  return {
    name: 'fractal-diver-wgsl-compact',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/').split('?')[0];
      if (!normalized.endsWith('/src/shaders/fractalEngine.ts')) return null;
      const compacted = code.replace(/`([^`]*)`/gs, (_, body: string) => {
        const inner = body.replace(/\$\{[^}]+\}|(?:[^$]|\$(?!\{))+/gs, (seg) => {
          if (seg.startsWith('${')) return seg;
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
            .replace(/ ([+\-]) /g, '$1')
            .replace(/\bvec([234])<f32>/g, 'vec$1f')
            .replace(/\bmat3x3<f32>/g, 'mat3x3f')
            .replace(/\bvec3f\(0\.0,0\.0,0\.0\)/g, 'vec3f(0.0)')
            .replace(/\bvec2f\(0\.0,0\.0\)/g, 'vec2f(0.0)')
            .replace(WGSL_SYM_RE, (m) => WGSL_SYM_MAP.get(m) ?? m);
          if (!cleaned) return hadLead || hadTrail ? ' ' : '';
          return `${hadLead ? ' ' : ''}${cleaned}${hadTrail ? ' ' : ''}`;
        });
        return `\`${inner}\``;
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
