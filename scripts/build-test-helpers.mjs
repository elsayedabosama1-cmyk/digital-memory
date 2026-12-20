import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';

mkdirSync('tests/.build', { recursive: true });
await build({
  entryPoints: {
    ai: 'worker/ai.ts',
    validate: 'worker/lib/validate.ts',
    indexing: 'worker/indexing.ts',
    crypto: 'worker/lib/crypto.ts',
    http: 'worker/lib/http.ts',
    'secure-token': 'worker/lib/secure-token.ts',
  },
  outdir: 'tests/.build',
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  external: ['unpdf'],
  logLevel: 'error',
});
console.log('test helpers built');
