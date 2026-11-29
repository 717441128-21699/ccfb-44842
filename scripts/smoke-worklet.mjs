// AudioWorklet 合成器冒烟测试:在 Node 里模拟 worklet 全局环境,
// 验证 1) 三种音色+锣鼓都能出声且无 NaN 2) 渲染吞吐(20分钟不卡的前提)
// 运行:node scripts/smoke-worklet.mjs

import { readFileSync } from 'node:fs';

const SR = 44100;
const code = readFileSync('public/audio/synth-worklet.js', 'utf8');

let ProcessorClass = null;
class AudioWorkletProcessor {
  constructor() { this.port = { onmessage: null, postMessage: () => {} }; }
}

const run = new Function(
  'AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentTime',
  `${code}; return null;`,
);
run(AudioWorkletProcessor, (name, cls) => { ProcessorClass = cls; }, SR, 0);

if (!ProcessorClass) { console.error('FAIL: 未注册处理器'); process.exit(1); }

const proc = new ProcessorClass();
const posted = [];
proc.port.postMessage = (msg) => {
  posted.push(msg);
  if (msg.type === 'pcm') proc.port.onmessage?.({ data: { type: 'pcmBack', buf: msg.buf } });
};

const mkOut = () => [new Float32Array(128), new Float32Array(128)];
const outputs = [mkOut(), mkOut(), mkOut()];

const send = (m) => proc.port.onmessage({ data: m });
send({ type: 'params', duck: 0.65, melodyGain: 1, drumGain: 0.8 });
send({ type: 'recStart' });

let t = 0.05;
const timbres = ['erhu', 'dizi', 'yangqin'];
let id = 1;
for (let i = 0; i < 60; i++) {
  const timbre = timbres[i % 3];
  const midi = 62 + [0, 2, 4, 7, 9][i % 5] + 12 * (i % 2);
  send({ type: 'noteOn', id, midi, vel: 0.8, timbre, legato: false, t });
  send({ type: 'noteOff', id, release: 0.2, t: t + 0.18 });
  if (i % 4 === 0) send({ type: 'drum', drum: i % 8 === 0 ? 1 : 0, gain: 0.9, t });
  if (i % 6 === 0) send({ type: 'vibrato', id, depth: 0.8, rate: 5.8, t: t + 0.05 });
  id++;
  t += 0.2;
}
// 一个 2 秒长音(积糖)
send({ type: 'noteOn', id: 999, midi: 69, vel: 0.7, timbre: 'erhu', legato: false, t: 0.1 });
send({ type: 'vibrato', id: 999, depth: 1, rate: 6, t: 1.0 });
send({ type: 'noteOff', id: 999, release: 0.3, t: 2.1 });

let peak = 0, bad = 0, blocks = 0;
const start = process.hrtime.bigint();
const totalBlocks = Math.ceil((20 * SR) / 128);
for (let b = 0; b < totalBlocks; b++) {
  proc.process([], outputs, {});
  for (let i = 0; i < 128; i++) {
    const v = outputs[0][0][i];
    if (!Number.isFinite(v)) { bad++; break; }
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  blocks++;
}
const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;

send({ type: 'recStop' });

const rtRatio = (20 * 1000) / elapsedMs;
console.log(`渲染 ${blocks} 块 (20.0s 音频), 耗时 ${elapsedMs.toFixed(0)}ms, 实时倍率 ${rtRatio.toFixed(1)}x`);
console.log(`峰值电平 ${peak.toFixed(3)}, 非法样本 ${bad}, PCM 回传块 ${posted.filter(p => p.type === 'pcm').length}`);
if (bad > 0) { console.error('FAIL: 出现 NaN/Inf'); process.exit(1); }
if (peak < 0.05) { console.error('FAIL: 输出近乎无声'); process.exit(1); }
if (peak > 1.0) { console.error('FAIL: 输出超幅(软限幅失效)'); process.exit(1); }
if (rtRatio < 5) { console.error('FAIL: 吞吐不足'); process.exit(1); }
console.log('PASS: 合成器出声正常、无非法样本、吞吐充足');
