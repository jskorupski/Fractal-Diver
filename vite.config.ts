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

const WGSL_TOP_SYMS = [
  'scaleFactor', 'dfMul', 'log2Zoom', 'iterFloat', 'orbitTrap', 'scaleLog2', 'coneWorld', 'dfAdd',
  'derivative', 'dfBarrier', 'blendW', 'params', 'kCone', 'data', 'totalDist', 'hasBlend',
  'dfSqr', 'radius', 'dfSub', 'trapCurr', 'dCurr', 'derivLog2', 'safeScale', 'POW2_NEG60',
  'safePower', 'dfTwoSum',
] as const;
const WGSL_REST_SYMS = [
  'prevScaleLog2', 'fractalType', 'effectiveSettle', 'zoomScale', 'coneRatio', 'prevScale', 'dfTwoProd', 'dfQuickTwoSum',
  'dfFloorFrac', 'df3DotSelf', 'df3FromVec3', 'df3ToVec3', 'tfQuickTwoSum', 'tfTwoSum', 'tfTwoProd',
  'getItersPerOctave', 'getColorPalette', 'f32ComplexPowInt',
  'getMandelbulbF32', 'getMengerSpongeF32', 'getJuliaF32', 'getSierpinskiF32', 'getMandelboxF32', 'getApollonianF32',
  'getMandelbulbDf64', 'getMengerSpongeDf64', 'getMengerSpongeTf', 'getJuliaDf64', 'getSierpinskiDf64', 'getMandelboxDf64', 'getApollonianDf64',
  'rayDirection', 'signedDist', 'prevSigned', 'hasValidLastDist', 'lastValidDist', 'relaxCooldown', 'wasOverRelaxed', 'minHitDist', 'stepCount',
  'trapPrev', 'dfAddF32', 'dfMulF32', 'scaleBias', 'effectiveEpsilon', 'deltaFrac', 'interactiveDfSteps',
  'clampedSettle', 'hitNormalConeWorld', 'mandelbulbFinalDist', 'df64MinConeWorld', 'settledDfSteps', 'hitDeltaFrac', 'originSub', 'derivBias',
  'zeroGuard', 'dfBarrier3', 'originHi', 'originLo', 'slicerEnabled', 'precisionMode', 'derivWorld', 'slicerOffset', 'slicerAxis',
  'normalEpsFrac', 'prevTrap', 'tfMengerFoldCoord', 'juliaFinalDist', 'hitIterFloat', 'evalDelta', 'safeMorph', 'clampedIter', 'axisCoord',
  'hitOrbitTrap', 'thetaPow', 'prevStepRadius', 'prevStepLength', 'kEscape', 'basePhase', 'stepWeight', 'prevDist', 'stepIdx',
  'startPlaneFrac', 'origAxisFrac', 'coneOctaves', 'hitNormal', 'camForward', 'peelDepthWorld', 'peelWorld',
  'maxIterCap', 'interactiveTargetSteps', 'fixedRadius', 'dfComplexPowInt', 'epsFloorFrac', 'pixelScale', 'escapeDist',
  'hitAoConeWorld', 'dfQuickTwoSum3', 'prevFolds', 'prevCount', 'stepsDone', 'cellShift', 'settledTargetSteps',
  'aoDistScale', 'activeOmega', 'apexStretch', 'lastOrbitTrap', 'lastIterFloat', 'threshold', 'df3Length',
  'minRadius', 'f32FloorFrac', 'hitConeWorld', 'unitNormal',
  'dfTwoSqr', 'dfSinCos', 'dfSubF32', 'dfBoxFold1', 'dfTwoSum3',
  'df64FloorFrac', 'df3MulDf', 'tfAddF32', 'df3MulF32', 'dfSplit', 'dfSqrt', 'dfFract', 'df3Add',
  'dfInvSqrt', 'dfAtan2', 'tfMulF32', 'focalLength',
  'resolution', 'evalCone', 'hasTwist', 'r2Approx', 'prevZy', 'hasPrev',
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
  'dPrev', 'phase', 'scale', 'folds', 'point', 'constant', 'twist',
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
  'diffuse', 'ptScaled', 'subDelta', 'loPart', 'tFrac',
  'pLen', 'poly', 'ptDf', 'resR', 'resI', 'sinR', 'cosR', 'nextD', 'dist',
  'maxInv', 'safeR2', 'prevRDf', 'tilt', 'diff', 'cMix', 'offXY', 'lenD',
  'zLen', 'ddWorld', 'kVal', 'total', 'eHalf', 'twoZx', 'logR', 'tail',
  'offZ', 'axBase', 'ayBase', 'azBase', 'rim2', 'invB', 'uRaw', 'invM',
  'invR', 'pPhi', 'zCurr', 'zPrev', 'ltMin', 'ltFix', 'expR', 'corr', 'jVec',
  'zHi', 'rho', 'sxy', 'sxz', 'syz', 'rDf', 'tmp', 'num', 'den', 'sum',
  'raw', 'inv', 'rim', 'cSq', 'sSq', 'rSq', 'dSq', 'mid', 'val', 'off', 'zeroMask',
  'localLip', 'minLip', 'consMinLip', 'mboxMinLip', 'mboxScaleAbs', 'useConservativeLip',
  'useLipStep', 'effRadius', 'prevRawRadius', 'targetLip', 'stepRadius', 'bestRatio',
  'bestDist', 'bestSigned', 'bestOrbitTrap', 'bestIterFloat', 'bestStepCount', 'curRatio', 'slope',
] as const;
const WGSL_PRIVATE_SYMS = [...WGSL_TOP_SYMS, ...WGSL_REST_SYMS];
const WGSL_SYM_SINGLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const WGSL_SYM_PREFIXES = 'WVYQJKU';
const WGSL_SYM_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const WGSL_SYM_MAP = new Map<string, string>(
  WGSL_PRIVATE_SYMS.map((s, i) => [
    s,
    i < WGSL_SYM_SINGLE.length
      ? WGSL_SYM_SINGLE[i]
      : `${WGSL_SYM_PREFIXES[Math.floor((i - WGSL_SYM_SINGLE.length) / WGSL_SYM_CHARS.length)]}${WGSL_SYM_CHARS[(i - WGSL_SYM_SINGLE.length) % WGSL_SYM_CHARS.length]}`,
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
            .replace(/(?<![.\w])(\d+)\.0(?![0-9eE])/g, '$1.')
            .replace(/(?<![.\w])0(\.\d+)/g, '$1')
            .replace(/\b(var|const) ([a-zA-Z_]\w*):(?:f32|i32|vec[234]f)=/g, '$1 $2=')
            .replace(/,}/g, '}')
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
