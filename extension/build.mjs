import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import esbuild from 'esbuild';

const extRoot = path.resolve(import.meta.dirname);
const distDir = path.join(extRoot, 'dist');

/**
 * Generates a minimal valid solid-color RGBA PNG icon so Load Unpacked works
 * cleanly without external image tooling.
 */
function createPngIcon(size, r, g, b) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) {
      c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const idx = 1 + x * 4;
      const border = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      row[idx] = border ? 99 : r;
      row[idx + 1] = border ? 102 : g;
      row[idx + 2] = border ? 241 : b;
      row[idx + 3] = 255;
    }
    rows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rows));

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(path.join(distDir, 'background'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'sidepanel'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'styles'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });

  await esbuild.build({
    entryPoints: [
      path.join(extRoot, 'src/background/serviceWorker.ts'),
      path.join(extRoot, 'src/sidepanel/main.ts'),
    ],
    outdir: distDir,
    outbase: path.join(extRoot, 'src'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    sourcemap: true,
  });

  await fs.copyFile(
    path.join(extRoot, 'manifest.json'),
    path.join(distDir, 'manifest.json')
  );
  await fs.copyFile(
    path.join(extRoot, 'src/sidepanel/index.html'),
    path.join(distDir, 'sidepanel/index.html')
  );
  await fs.copyFile(
    path.join(extRoot, 'src/styles/theme.css'),
    path.join(distDir, 'styles/theme.css')
  );

  for (const size of [16, 32, 48, 128]) {
    const srcIcon = path.join(extRoot, 'assets', `icon${size}.png`);
    const destIcon = path.join(distDir, 'assets', `icon${size}.png`);
    try {
      await fs.copyFile(srcIcon, destIcon);
    } catch {
      await fs.writeFile(destIcon, createPngIcon(size, 17, 24, 39));
    }
  }

  const manifest = JSON.parse(
    await fs.readFile(path.join(extRoot, 'manifest.json'), 'utf8')
  );
  const releaseDir = path.join(extRoot, '..', 'release');
  await fs.mkdir(releaseDir, { recursive: true });
  const zipPath = path.join(releaseDir, `vanjar-extension-v${manifest.version}.zip`);
  await fs.rm(zipPath, { force: true });
  try {
    execFileSync('zip', ['-rq', zipPath, '.'], { cwd: distDir });
    console.log(`Packaged extension ZIP -> ${zipPath}`);
  } catch {
    console.log('Note: `zip` CLI unavailable; skipped ZIP archive creation.');
  }

  console.log(`Built VANJAR Chrome Extension -> ${distDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
