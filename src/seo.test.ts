import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDistFreshness } from '../scripts/lib/scene-spec';

const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

function readPngDimensions(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function readJpegDimensions(buf: Buffer): { width: number; height: number } {
  expect(buf[0]).toBe(0xff);
  expect(buf[1]).toBe(0xd8);

  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    // SOF0 (0xC0) or SOF2 (0xC2)
    if (marker === 0xc0 || marker === 0xc2) {
      return {
        height: buf.readUInt16BE(offset + 5),
        width: buf.readUInt16BE(offset + 7),
      };
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = buf.readUInt16BE(offset + 2);
    offset += 2 + segmentLength;
  }

  throw new Error('JPEG SOF frame dimensions not found');
}

function walkTextFiles(dirPath: string, extensions: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkTextFiles(full, extensions, out);
    } else if (extensions.has(path.extname(entry.name)) || entry.name === '_headers') {
      out.push(full);
    }
  }
  return out;
}

function parseHeadersBlocks(raw: string): Map<string, string[]> {
  const blocks = new Map<string, string[]>();
  let currentPath: string | null = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    if (!/^\s/.test(rawLine)) {
      currentPath = rawLine.trim();
      if (!blocks.has(currentPath)) blocks.set(currentPath, []);
    } else if (currentPath) {
      blocks.get(currentPath)!.push(rawLine.trim());
    }
  }
  return blocks;
}

describe('SEO, Social Metadata, Icons & Repo Portability', () => {
  it('configures complete SEO, Open Graph, Twitter, JSON-LD, noscript, and GA4 tags in index.html', () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');

    expect(html).toContain('<title>Fractal Diver — Real-Time 3D WebGPU Fractal Explorer</title>');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1.0" />');
    expect(html).toContain('<link rel="canonical" href="https://fractal.skorupski.org/" />');
    expect(html).toContain('max-image-preview:large');
    expect(html).toContain('<meta name="theme-color" content="#000000" />');
    expect(html).not.toContain('viewport-fit=cover');
    expect(html).not.toMatch(/<script[^>]*src=["']\/sw\.js["']/i);

    // Icons & Manifest links
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="48x48" />');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    expect(html).toContain('<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />');
    expect(html).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');

    // Open Graph
    expect(html).toContain('property="og:type" content="website"');
    expect(html).toContain('property="og:url" content="https://fractal.skorupski.org/"');
    expect(html).toContain('property="og:title"');
    expect(html).toContain('property="og:description"');
    expect(html).toContain('property="og:image" content="https://fractal.skorupski.org/og-image.jpg"');
    expect(html).toContain('property="og:image:type" content="image/jpeg"');
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('property="og:image:height" content="630"');
    expect(html).toMatch(/property="og:image:alt"\s+content="[^"]{10,}"/);

    // Twitter
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('name="twitter:url" content="https://fractal.skorupski.org/"');
    expect(html).toContain('name="twitter:title"');
    expect(html).toContain('name="twitter:description"');
    expect(html).toContain('name="twitter:image" content="https://fractal.skorupski.org/og-image.jpg"');
    expect(html).toMatch(/name="twitter:image:alt"\s+content="[^"]{10,}"/);

    // Meta description length & fractal coverage (clean non-truncated Google SERP snippet)
    const descMatch = /<meta\s+name="description"\s+content="([^"]*)"/i.exec(html);
    expect(descMatch).not.toBeNull();
    const metaDescription = descMatch![1];
    expect(metaDescription.length).toBeGreaterThanOrEqual(100);
    expect(metaDescription.length).toBeLessThanOrEqual(160);
    for (const term of [
      'WebGPU',
      'Mandelbulb',
      'Mandelbox',
      'Menger Sponge',
      'Julia',
      'Sierpinski',
      'Apollonian Gasket',
    ]) {
      expect(metaDescription).toContain(term);
    }

    // Structured data JSON-LD (WebApplication + WebSite)
    const ldBlocks = Array.from(
      html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi),
    ).map((m) => JSON.parse(m[1]));
    expect(ldBlocks.length).toBeGreaterThanOrEqual(2);
    const schema = ldBlocks[0];
    expect(schema['@type']).toBe('WebApplication');
    expect(schema.url).toBe('https://fractal.skorupski.org/');
    expect(schema.image).toBe('https://fractal.skorupski.org/og-image.jpg');
    expect(schema.screenshot).toBe('https://fractal.skorupski.org/og-image.jpg');
    expect(schema.thumbnailUrl).toBe('https://fractal.skorupski.org/og-image.jpg');
    expect(typeof schema.keywords).toBe('string');
    expect(schema.keywords).toContain('WebGPU');

    const siteSchema = ldBlocks.find((entry) => entry['@type'] === 'WebSite');
    expect(siteSchema).toBeDefined();
    expect(siteSchema.name).toBe('Fractal Diver');
    expect(siteSchema.url).toBe('https://fractal.skorupski.org/');

    // Preserved analytics, noscript fallback, and single <h1>
    expect(html).toContain('G-6DV4H4P9ZF');
    expect(html).toContain('<noscript>');
    expect(html).toContain('<h1>Fractal Diver');
    expect(html.match(/<h1[\s>]/gi)?.length).toBe(1);
  });

  it('validates manifest.webmanifest, robots.txt, sitemap.xml, and Cloudflare _headers', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8'),
    );
    expect(manifest.id).toBe('/');
    expect(typeof manifest.name).toBe('string');
    expect(manifest.short_name).toBe('Fractal Diver');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.background_color).toBe('#000000');
    expect(manifest.theme_color).toBe('#000000');
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'any')).toBe(true);
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
    expect(manifest.icons.every((i: { purpose: string }) => i.purpose !== 'any maskable')).toBe(true);

    for (const icon of manifest.icons as Array<{ src: string; sizes: string; type: string }>) {
      const rel = icon.src.replace(/^\//, '');
      const fullPath = path.join(PUBLIC_DIR, rel);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(icon.type).toBe('image/png');
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(readPngDimensions(fs.readFileSync(fullPath))).toEqual({ width: w, height: h });
    }
    for (const shot of (manifest.screenshots ?? []) as Array<{
      src: string;
      sizes: string;
      type: string;
      form_factor: string;
    }>) {
      const rel = shot.src.replace(/^\//, '');
      const fullPath = path.join(PUBLIC_DIR, rel);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(shot.type).toBe('image/jpeg');
      expect(shot.form_factor).toBe('wide');
      const [w, h] = shot.sizes.split('x').map(Number);
      expect(readJpegDimensions(fs.readFileSync(fullPath))).toEqual({ width: w, height: h });
    }

    const robots = fs.readFileSync(path.join(PUBLIC_DIR, 'robots.txt'), 'utf8');
    expect(robots).toContain('Allow: /');
    expect(robots).toContain('Sitemap: https://fractal.skorupski.org/sitemap.xml');

    const sitemap = fs.readFileSync(path.join(PUBLIC_DIR, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://fractal.skorupski.org/</loc>');
    expect(sitemap).toContain('<image:loc>https://fractal.skorupski.org/og-image.jpg</image:loc>');
    expect(sitemap).toContain('<image:title>');
    expect(sitemap).toContain('<image:caption>');

    const headers = fs.readFileSync(path.join(PUBLIC_DIR, '_headers'), 'utf8');
    const blocks = parseHeadersBlocks(headers);
    const globalHeaders = blocks.get('/*') ?? [];
    expect(globalHeaders).toContain('Strict-Transport-Security: max-age=31536000; includeSubDomains');
    expect(globalHeaders).toContain('X-Content-Type-Options: nosniff');
    expect(globalHeaders).toContain('X-Frame-Options: SAMEORIGIN');
    expect(globalHeaders).toContain('Referrer-Policy: strict-origin-when-cross-origin');
    expect(globalHeaders).toContain('Permissions-Policy: camera=(), microphone=(), geolocation=()');

    expect(blocks.get('/')).toContain('Cache-Control: no-cache, no-store, must-revalidate');
    expect(blocks.get('/index.html')).toContain('Cache-Control: no-cache, no-store, must-revalidate');
    expect(blocks.get('/sw.js')).toEqual(
      expect.arrayContaining([
        'Content-Type: application/javascript; charset=utf-8',
        'Cache-Control: no-cache, no-store, must-revalidate',
        'Service-Worker-Allowed: /',
      ]),
    );
    expect(blocks.get('/manifest.webmanifest')).toEqual(
      expect.arrayContaining([
        'Content-Type: application/manifest+json; charset=utf-8',
        'Cache-Control: public, max-age=3600',
      ]),
    );
    expect(blocks.get('/robots.txt')).toEqual(
      expect.arrayContaining([
        'Content-Type: text/plain; charset=utf-8',
        'Cache-Control: public, max-age=3600',
      ]),
    );
    expect(blocks.get('/sitemap.xml')).toEqual(
      expect.arrayContaining([
        'Content-Type: application/xml; charset=utf-8',
        'Cache-Control: public, max-age=3600',
      ]),
    );
    expect(blocks.get('/og-image.jpg')).toEqual(
      expect.arrayContaining([
        'Cache-Control: public, max-age=86400',
        'Access-Control-Allow-Origin: *',
      ]),
    );
    expect(blocks.get('/favicon.ico')).toEqual(
      expect.arrayContaining([
        'Content-Type: image/x-icon',
        'Cache-Control: public, max-age=604800',
      ]),
    );
    for (const iconPath of [
      '/favicon.svg',
      '/favicon-32x32.png',
      '/favicon-48x48.png',
      '/icon-maskable.svg',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-maskable-192.png',
      '/icon-maskable-512.png',
      '/apple-touch-icon.png',
    ]) {
      expect(blocks.get(iconPath), `Missing max-age=604800 for ${iconPath}`).toContain(
        'Cache-Control: public, max-age=604800',
      );
    }
    expect(blocks.get('/assets/*')).toContain('Cache-Control: public, max-age=31536000, immutable');
    expect(headers).not.toContain('script-src');
    expect(headers).not.toContain('connect-src');

    const wrangler = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'wrangler.jsonc'), 'utf8'),
    );
    expect(wrangler.observability?.enabled).toBe(true);
    expect(wrangler.assets?.not_found_handling).toBe('single-page-application');

    expect(fs.existsSync(path.join(PUBLIC_DIR, 'sw.js'))).toBe(true);
  });

  it('verifies generated SVG, ICO, PNG launcher icons, and 1200x630 JPEG social preview card', () => {
    for (const svgName of ['favicon.svg', 'icon-maskable.svg']) {
      const svgPath = path.join(PUBLIC_DIR, svgName);
      const stat = fs.statSync(svgPath);
      const content = fs.readFileSync(svgPath, 'utf8');
      expect(content.trimStart().startsWith('<svg')).toBe(true);
      expect(content).toContain('viewBox="0 0 512 512"');
      expect(stat.size).toBeLessThan(45 * 1024);
    }

    const icoBuf = fs.readFileSync(path.join(PUBLIC_DIR, 'favicon.ico'));
    expect(icoBuf.subarray(0, 4).equals(Buffer.from([0x00, 0x00, 0x01, 0x00]))).toBe(true);
    expect(icoBuf.readUInt16LE(4)).toBe(3);
    const icoSizes = [0, 1, 2].map((idx) => icoBuf.readUInt8(6 + idx * 16));
    expect(icoSizes).toEqual([16, 32, 48]);

    const expectedPngSizes: Array<[string, number]> = [
      ['favicon-32x32.png', 32],
      ['favicon-48x48.png', 48],
      ['icon-192.png', 192],
      ['icon-512.png', 512],
      ['icon-maskable-192.png', 192],
      ['icon-maskable-512.png', 512],
      ['apple-touch-icon.png', 180],
    ];
    for (const [filename, size] of expectedPngSizes) {
      const dims = readPngDimensions(fs.readFileSync(path.join(PUBLIC_DIR, filename)));
      expect(dims).toEqual({ width: size, height: size });
    }

    const ogPath = path.join(PUBLIC_DIR, 'og-image.jpg');
    const ogBuf = fs.readFileSync(ogPath);
    expect(ogBuf.length).toBeGreaterThan(30 * 1024);
    expect(ogBuf.length).toBeLessThan(300 * 1024);
    expect(readJpegDimensions(ogBuf)).toEqual({ width: 1200, height: 630 });
  });

  it('REPO-PORTABILITY-01: contains zero machine-local home or scratch directory paths', () => {
    const forbiddenPrefixes = [
      '/' + 'Users/',
      '/' + 'home/',
      'C:\\' + 'Users\\',
      '.' + 'gemini/',
    ];

    const filesToCheck = [
      path.join(REPO_ROOT, 'index.html'),
      path.join(REPO_ROOT, 'AGENTS.md'),
      path.join(REPO_ROOT, 'README.md'),
      path.join(REPO_ROOT, 'vite.config.ts'),
      path.join(REPO_ROOT, 'wrangler.jsonc'),
      path.join(REPO_ROOT, 'package.json'),
      path.join(REPO_ROOT, 'tsconfig.json'),
      ...walkTextFiles(path.join(REPO_ROOT, 'src'), new Set(['.ts', '.tsx', '.css'])),
      ...walkTextFiles(path.join(REPO_ROOT, 'scripts'), new Set(['.ts', '.mjs', '.js'])),
      ...walkTextFiles(
        PUBLIC_DIR,
        new Set(['.html', '.xml', '.txt', '.webmanifest', '.svg', '.js', '_headers']),
      ),
      ...walkTextFiles(path.join(REPO_ROOT, 'docs'), new Set(['.md'])),
      ...walkTextFiles(path.join(REPO_ROOT, '.agents'), new Set(['.md', '.mjs', '.js'])),
    ];

    const forbiddenSiblings = ['krista' + '-game', 'Shred' + 'Blocks', 'personal' + '-site'];
    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const prefix of forbiddenPrefixes) {
        expect(
          content.includes(prefix),
          `Found non-portable machine path "${prefix}" in ${path.relative(REPO_ROOT, filePath)}`,
        ).toBe(false);
      }
      const baseName = path.basename(filePath);
      if (baseName !== 'AGENTS.md' && baseName !== 'seo.test.ts') {
        for (const sibling of forbiddenSiblings) {
          expect(
            content.includes(sibling),
            `Found external sibling repo ref "${sibling}" in ${path.relative(REPO_ROOT, filePath)}`,
          ).toBe(false);
        }
      }
    }
  });

  it('enforces workspace/scratch boundary rules and zero hardcoded OS temp paths in automation scripts', () => {
    const agentsMd = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('<appDataDir>/brain/<conversation-id>/scratch/');
    expect(agentsMd).toContain('TMPDIR=<appDataDir>/brain/<conversation-id>/scratch');
    expect(agentsMd).toContain('/' + 'tmp');
    expect(agentsMd).toContain('/var/' + 'tmp');
    expect(agentsMd).toContain('/var/' + 'folders');
    expect(agentsMd).toContain('ShredBlocks');

    const forbiddenTempRe = new RegExp(
      `(?:^|[\`'\"\\s=:])(?:/${'tmp'}(?:/|$|[\`'\"\\s])|/private/${'tmp'}|/var/${'tmp'}|/var/${'folders'})`,
    );
    const automationScripts = [
      path.join(REPO_ROOT, 'vite.config.ts'),
      path.join(PUBLIC_DIR, 'sw.js'),
      ...walkTextFiles(path.join(REPO_ROOT, 'scripts'), new Set(['.ts', '.mjs', '.js'])),
      ...walkTextFiles(path.join(REPO_ROOT, '.agents'), new Set(['.mjs', '.js'])),
    ];
    expect(automationScripts.length).toBeGreaterThan(0);

    for (const scriptPath of automationScripts) {
      const content = fs.readFileSync(scriptPath, 'utf8');
      expect(
        forbiddenTempRe.test(content),
        `Found hardcoded OS temp path in ${path.relative(REPO_ROOT, scriptPath)}`,
      ).toBe(false);
    }
  });

  it('uses MIT license consistently across LICENSE, package.json, index.html, README, and src/', () => {
    const licenseText = fs.readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8');
    expect(licenseText).toContain('MIT License');
    expect(licenseText).toContain('Copyright (c) 2026 James Skorupski');

    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.license).toBe('MIT');

    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const ldMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(html);
    expect(ldMatch).not.toBeNull();
    const schema = JSON.parse(ldMatch![1]);
    expect(schema.license).toBe('https://opensource.org/license/mit');

    const staleLicense = 'Apache' + '-2.0';
    const filesToCheck = [
      path.join(REPO_ROOT, 'README.md'),
      path.join(REPO_ROOT, 'index.html'),
      path.join(REPO_ROOT, 'vite.config.ts'),
      path.join(PUBLIC_DIR, 'sw.js'),
      ...walkTextFiles(path.join(REPO_ROOT, 'src'), new Set(['.ts', '.tsx'])),
      ...walkTextFiles(path.join(REPO_ROOT, 'scripts'), new Set(['.ts'])),
    ];
    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(
        content.includes(staleLicense),
        `Found stale license reference in ${path.relative(REPO_ROOT, filePath)}`,
      ).toBe(false);
    }
  });

  it('enforces removed bundle bloat dependencies, unshipped source logo, and fresh dist/ size budgets', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const bannedPkgs = [
      '@react-three/fiber',
      '@base-ui/react',
      'tailwind-merge',
      'clsx',
      'tw-animate-css',
    ];
    for (const banned of bannedPkgs) {
      expect(pkg.dependencies?.[banned], `${banned} reintroduced in dependencies`).toBeUndefined();
      expect(pkg.devDependencies?.[banned], `${banned} reintroduced in devDependencies`).toBeUndefined();
    }

    expect(fs.existsSync(path.join(PUBLIC_DIR, 'logo.svg'))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, 'scripts', 'assets', 'logo.svg'))).toBe(true);

    const distAssetsDir = path.join(REPO_ROOT, 'dist', 'assets');
    const distFreshness = fs.existsSync(distAssetsDir)
      ? checkDistFreshness(REPO_ROOT)
      : { fresh: false, reason: 'dist/assets is missing. Run `npm run build` first.' };
    if (!distFreshness.fresh) {
      if (process.env.FD_REQUIRE_FRESH_DIST === '1') {
        expect.fail(`Fresh dist/ required for bundle budget check: ${distFreshness.reason}`);
      }
      console.warn(`[seo.test] Skipping dist/ bundle budget check: ${distFreshness.reason}`);
    } else {
      let totalJsBytes = 0;
      let totalCssBytes = 0;
      const hashedAssets: string[] = [];
      for (const name of fs.readdirSync(distAssetsDir)) {
        const size = fs.statSync(path.join(distAssetsDir, name)).size;
        if (name.endsWith('.js')) {
          totalJsBytes += size;
          hashedAssets.push(`/assets/${name}`);
        }
        if (name.endsWith('.css')) {
          totalCssBytes += size;
          hashedAssets.push(`/assets/${name}`);
        }
      }
      // Generous sanity ceiling against accidental dependency bloat (target JS guidance ~1200 KiB; synced with scripts/perf-probe.ts)
      expect(totalJsBytes).toBeGreaterThan(0);
      expect(totalJsBytes).toBeLessThan(1500 * 1024);
      expect(totalCssBytes).toBeGreaterThan(0);
      expect(totalCssBytes).toBeLessThan(48 * 1024);

      const distSw = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'sw.js'), 'utf8');
      expect(distSw).not.toContain("const CACHE_VERSION = 'fractal-diver-dev';");
      expect(distSw).toMatch(/const CACHE_VERSION = 'fractal-diver-v\d+\.\d+\.\d+-[0-9a-f]{8}';/);
      for (const assetUrl of hashedAssets) {
        expect(distSw, `dist/sw.js missing precache entry ${assetUrl}`).toContain(`'${assetUrl}'`);
      }
    }
  });

  it('enforces HUD compositor performance guardrails in src/index.css and compiled CSS (no live-HUD backdrop blur, GPU opacity isolation)', () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.css'), 'utf8');

    // Split token so Tailwind CSS v4 scanner does not emit an unused `.backdrop-*` utility class.
    const propName = 'backdrop' + '-filter';
    const propRe = new RegExp(`(?:^|[;{\\s])(?:-webkit-)?${propName}\\s*:`, 'g');
    const propBlurRe = new RegExp(`(?:^|[;{\\s])(?:-webkit-)?${propName}\\s*:[^;}]*blur\\(`, 'g');
    const twBlurRe = new RegExp(`--tw-${'backdrop'}-blur\\s*:[^;}]*blur\\(`, 'g');
    const assertOnlyDialogBlur = (stylesheet: string, sourceLabel: string, pattern: RegExp) => {
      const backdropMatches = [...stylesheet.matchAll(pattern)];
      expect(backdropMatches.length).toBeGreaterThan(0);
      for (const m of backdropMatches) {
        const ruleStart = stylesheet.lastIndexOf('{', m.index);
        const prevDelimiter = Math.max(
          stylesheet.lastIndexOf('}', ruleStart),
          stylesheet.lastIndexOf('{', ruleStart - 1),
          stylesheet.lastIndexOf('\n', ruleStart - 1),
        );
        const selector = stylesheet.slice(prevDelimiter + 1, ruleStart).trim();
        expect(
          selector,
          `Forbidden ${propName} on live HUD selector "${selector}" in ${sourceLabel} — reserve blur for dialog::backdrop only`,
        ).toContain('dialog::backdrop');
      }
    };

    // Every occurrence must stay strictly inside `dialog::backdrop`
    // (live HUD dock/bar/panel blur adds ~10ms mobile drag-start compositor overhead).
    assertOnlyDialogBlur(css, 'src/index.css', propRe);
    assertOnlyDialogBlur(css, 'src/index.css', propBlurRe);
    expect(
      [...css.matchAll(twBlurRe)],
      'Found leaked Tailwind blur utility in src/index.css',
    ).toHaveLength(0);

    const distAssetsDir = path.join(REPO_ROOT, 'dist', 'assets');
    const distFreshness = fs.existsSync(distAssetsDir)
      ? checkDistFreshness(REPO_ROOT)
      : { fresh: false, reason: 'dist/assets is missing. Run `npm run build` first.' };
    if (!distFreshness.fresh) {
      if (process.env.FD_REQUIRE_FRESH_DIST === '1') {
        expect.fail(`Fresh dist/ required for compiled CSS blur guardrail: ${distFreshness.reason}`);
      }
      console.warn(`[seo.test] Skipping compiled CSS blur check: ${distFreshness.reason}`);
    } else {
      const cssFiles = fs.readdirSync(distAssetsDir).filter((name) => name.endsWith('.css'));
      expect(cssFiles.length).toBeGreaterThan(0);
      for (const name of cssFiles) {
        const compiledCss = fs.readFileSync(path.join(distAssetsDir, name), 'utf8');
        assertOnlyDialogBlur(compiledCss, `dist/assets/${name}`, propRe);
        assertOnlyDialogBlur(compiledCss, `dist/assets/${name}`, propBlurRe);
        expect(
          [...compiledCss.matchAll(twBlurRe)],
          `Found leaked Tailwind blur utility in dist/assets/${name}`,
        ).toHaveLength(0);
      }
    }

    // Fading HUD wrappers & camera-rail ghost surface retain compositor-only opacity isolation
    expect(css).toContain('.fd-rail-dock[data-ghost="true"]::before');
    expect(css).toContain('will-change: opacity;');
    expect(css).toContain('contain: layout style;');
  });
});
