import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const dir = new URL('.', import.meta.url);
process.chdir(fileURLToPath(dir));
await mkdir('dist', { recursive: true });
await Promise.all([
  build({
    entryPoints: { main: 'src/main/index.ts', preload: 'src/preload.ts' },
    outdir: 'dist', outExtension: { '.js': '.cjs' },
    bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  }),
  build({
    entryPoints: ['src/renderer/app.ts'], outfile: 'dist/app.js',
    bundle: true, platform: 'browser', format: 'iife',
  }),
  readFile('src/renderer/index.html', 'utf8').then(html => writeFile('dist/index.html', html.replace(/<head[^>]*>/i, head => head +
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">`))),
  readFile('src/renderer/style.css').then(css => writeFile('dist/style.css', css)),
]);
