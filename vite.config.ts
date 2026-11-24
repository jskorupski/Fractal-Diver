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

/**
 * Compacts static WGSL template string segments in `src/shaders/fractalEngine.ts` during
 * production builds by trimming horizontal/line whitespace and full-line `//` comments while
 * preserving template interpolation boundaries and keeping all non-template TS syntax untouched.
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
            .replace(/\bmat3x3<f32>/g, 'mat3x3f');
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
