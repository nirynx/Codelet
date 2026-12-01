import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const isWatch = process.argv.includes('--watch');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Generates minimal crisp PNG icons (no external image dependencies).
 * Draws a dark slate rounded-square badge with a crisp monospace `>_` glyph.
 */
function generateIcons() {
  const iconsDir = path.join(distDir, 'icons');
  ensureDir(iconsDir);
  for (const size of [16, 48, 128]) {
    const png = createPngIcon(size);
    fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), png);
  }
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function createPngIcon(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const r = Math.max(2, Math.round(size * 0.14));

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      // Rounded rect mask
      let inside = true;
      const dx = x < r ? r - x : x >= size - r ? x - (size - r - 1) : 0;
      const dy = y < r ? r - y : y >= size - r ? y - (size - r - 1) : 0;
      if (dx > 0 && dy > 0 && dx * dx + dy * dy > r * r) {
        inside = false;
      }

      if (!inside) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Normalized coords [0, 1]
      const nx = x / size;
      const ny = y / size;

      // Crisp 1px border
      const isBorder =
        x === 0 || y === 0 || x === size - 1 || y === size - 1;

      // Draw `>` on left and `_` on right
      const stroke = Math.max(1 / size, 0.08);
      const inChevron =
        nx >= 0.2 &&
        nx <= 0.46 &&
        (Math.abs(ny - (0.32 + (nx - 0.2) * 0.72)) < stroke * 0.75 ||
          Math.abs(ny - (0.68 - (nx - 0.2) * 0.72)) < stroke * 0.75);
      const inUnderscore =
        nx >= 0.52 && nx <= 0.8 && Math.abs(ny - 0.66) < stroke * 0.65;

      if (inChevron || inUnderscore) {
        raw[px] = 244;
        raw[px + 1] = 244;
        raw[px + 2] = 245;
        raw[px + 3] = 255;
      } else if (isBorder) {
        raw[px] = 63;
        raw[px + 1] = 63;
        raw[px + 2] = 70;
        raw[px + 3] = 255;
      } else {
        raw[px] = 24;
        raw[px + 1] = 24;
        raw[px + 2] = 27;
        raw[px + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function copyStaticAndRuntimes() {
  copyFile(path.join(root, 'manifest.json'), path.join(distDir, 'manifest.json'));
  copyFile(path.join(root, 'src/ui/app.html'), path.join(distDir, 'app.html'));
  copyFile(path.join(root, 'src/ui/styles.css'), path.join(distDir, 'styles.css'));
  copyFile(
    path.join(root, 'src/runtimes/sandbox/sandbox.html'),
    path.join(distDir, 'sandbox.html')
  );

  generateIcons();

  // Copy Pyodide core assets (only what is needed, no extra wheels)
  const pyodideSrc = path.join(root, 'node_modules/pyodide');
  const pyodideDest = path.join(distDir, 'runtimes/pyodide');
  for (const file of [
    'pyodide.mjs',
    'pyodide.asm.mjs',
    'pyodide.asm.wasm',
    'python_stdlib.zip',
    'pyodide-lock.json',
  ]) {
    const src = path.join(pyodideSrc, file);
    if (fs.existsSync(src)) {
      copyFile(src, path.join(pyodideDest, file));
    }
  }

  // Copy TeaVM Java assets
  const javaSrc = path.join(root, 'node_modules/@live-codes/java-wasm/dist/teavm');
  const javaDest = path.join(distDir, 'runtimes/java/teavm');
  copyDir(javaSrc, javaDest);

  // Copy YoWASP Clang assets
  const clangSrc = path.join(root, 'node_modules/@yowasp/clang/gen');
  const clangDest = path.join(distDir, 'runtimes/clang');
  copyDir(clangSrc, clangDest);
}

async function build() {
  ensureDir(distDir);
  copyStaticAndRuntimes();

  const entryPoints = {
    background: path.join(root, 'src/background.ts'),
    app: path.join(root, 'src/ui/app.ts'),
    sandbox: path.join(root, 'src/runtimes/sandbox/sandbox.ts'),
    'workers/pyodide.worker': path.join(root, 'src/runtimes/workers/pyodide.worker.ts'),
    'workers/cpp.worker': path.join(root, 'src/runtimes/workers/cpp.worker.ts'),
    'workers/java.worker': path.join(root, 'src/runtimes/workers/java.worker.ts'),
  };

  const options = {
    entryPoints,
    outdir: distDir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    sourcemap: false,
    minify: !isWatch,
    logLevel: 'info',
    external: ['node:*'],
  };

  if (isWatch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
    console.log('Watching for changes...');
  } else {
    await esbuild.build(options);
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
