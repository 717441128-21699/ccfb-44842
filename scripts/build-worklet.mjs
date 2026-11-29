// 把 AudioWorklet 处理器(TypeScript 源码)打包成 public/audio/synth-worklet.js,
// 供 audioContext.audioWorklet.addModule() 直接加载。
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';

mkdirSync('public/audio', { recursive: true });

await build({
  entryPoints: ['src/audio/synth-worklet.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2021',
  outfile: 'public/audio/synth-worklet.js',
  logLevel: 'info',
});
