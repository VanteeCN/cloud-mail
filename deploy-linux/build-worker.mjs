import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['deploy-linux/worker.mjs'],
  outfile: 'deploy-linux/dist/worker.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  conditions: ['workerd', 'worker', 'browser'],
  external: ['cloudflare:*', 'node:*'],
  loader: { '.sql': 'text' },
  plugins: [{
    name: 'linux-email-message',
    setup(builder) {
      builder.onResolve({ filter: /^cloudflare:email$/ }, () => ({path: 'smtp-message', namespace: 'linux'}));
      builder.onLoad({ filter: /.*/, namespace: 'linux' }, () => ({
        contents: 'export class EmailMessage { constructor(from, to, raw) { Object.assign(this, {from, to, raw}); } }',
      }));
    },
  }],
});
