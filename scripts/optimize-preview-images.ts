import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_REMOTE_PREVIEW_MAX_BYTES,
  ensureRemoteSafePreviewTargets,
  formatByteSize,
} from './lib/preview-image-limit.js';

interface CliOptions {
  targets: string[];
  maxBytes: number;
  replace: boolean;
  recursive: boolean;
  json: boolean;
  strict: boolean;
}

function printHelp(): void {
  console.log(`
Remote-Safe Preview Image Optimizer

Checks preview images against Antigravity Remote's 2 MiB upstream proxy cap:
- Images <= --max-bytes are passed through untouched (zero re-encoding).
- Oversized images are compressed to a crisp JPEG under the ceiling.

Usage:
  npm run preview:compress -- <file-or-dir...> [options]

Options:
  --max-bytes <n>   Byte threshold before compressing (default: ${DEFAULT_REMOTE_PREVIEW_MAX_BYTES})
  --replace         Replace oversized originals (removes oversized .png/.webp after writing .jpg)
  --no-recursive    Only scan top-level files when given a directory
  --json            Emit machine-readable JSON array of results
  --strict          Exit non-zero if any target fails or remains over --max-bytes
  --help            Show this help message
`);
}

export function parseArgs(argv: string[]): CliOptions {
  const targets: string[] = [];
  let maxBytes = DEFAULT_REMOTE_PREVIEW_MAX_BYTES;
  let replace = false;
  let recursive = true;
  let json = false;
  let strict = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--max-bytes') {
      const raw = Number(argv[++i]);
      if (!Number.isFinite(raw) || raw <= 0) {
        throw new Error('--max-bytes must be a positive integer.');
      }
      maxBytes = Math.floor(raw);
    } else if (arg === '--replace') {
      replace = true;
    } else if (arg === '--no-recursive') {
      recursive = false;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI argument: ${arg}`);
    } else {
      targets.push(arg);
    }
  }

  if (targets.length === 0) {
    throw new Error('Provide at least one image file or directory path.');
  }

  return { targets, maxBytes, replace, recursive, json, strict };
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const results = ensureRemoteSafePreviewTargets(opts.targets, {
    maxBytes: opts.maxBytes,
    replace: opts.replace,
    recursive: opts.recursive,
  });

  if (opts.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      if (r.status === 'ok') {
        console.log(
          `[preview:compress] ok         ${formatByteSize(r.originalBytes).padStart(10)}  ${r.previewPath}`,
        );
      } else if (r.status === 'compressed') {
        const scaleNote = r.scale && r.scale < 1 ? ` scale=${r.scale}` : '';
        console.log(
          `[preview:compress] compressed ${formatByteSize(r.originalBytes).padStart(10)} -> ${formatByteSize(r.finalBytes).padEnd(10)} (q=${r.quality}${scaleNote})  ${r.previewPath}`,
        );
      } else {
        console.warn(
          `[preview:compress] ${r.status.padEnd(10)} ${formatByteSize(r.originalBytes).padStart(10)}  ${r.originalPath} (${r.reason ?? 'unknown error'})`,
        );
      }
    }
  }

  const hasErrors = results.some(
    (r) => r.status === 'failed' || (opts.strict && r.finalBytes > opts.maxBytes),
  );
  if (hasErrors) {
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    main();
  } catch (err) {
    console.error('[preview:compress] fatal:', (err as Error).message);
    process.exit(1);
  }
}
