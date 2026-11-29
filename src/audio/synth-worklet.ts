// AudioWorklet 合成器:二胡 / 笛子 / 扬琴 三种音色 + 锣鼓伴奏 + 侧链避让 + PCM 录制。
// 由 esbuild 打包为 public/audio/synth-worklet.js,经 audioWorklet.addModule 加载。
//
// 设计约束:
//  · process() 内零分配(音源/缓冲全部预分配),保证 20 分钟连续合成无爆音
//  · 主线程消息在渲染量子间应用,延迟 ≤ 一个量子(约 2.9ms)
//  · 输出 3 对立体声总线:0=主混 1=旋律 2=锣鼓(供主线程电平表与避让显示)

declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const midi2freq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

// ---------- 音源 ----------

const MAX_VOICES = 12;
const KS_MAX = 2048; // Karplus-Strong 最大延迟线长度

interface Voice {
  active: boolean;
  id: number;
  timbre: number;        // 0 二胡 1 笛子 2 扬琴
  freq: number;
  targetFreq: number;
  porta: number;         // 滑音时间常数
  phase: number;
  phase2: number;
  env: number;
  envState: number;      // 0 闲 1 起 2 持 3 释
  atk: number;
  rel: number;
  vel: number;
  vibDepth: number;      // 0..1
  vibRate: number;       // Hz
  vibPhase: number;
  vibOnset: number;      // 颤音淡入计数
  // 滤波状态
  lp: number;
  sv1L: number; sv1B: number;
  sv2L: number; sv2B: number;
  // 扬琴 KS
  ks: Float32Array;
  ks2: Float32Array;
  ksLen: number;
  ksIdx: number;
  ksPrev: number;
  ks2Prev: number;
  age: number;           // 用于抢声时选最老的
}

function makeVoice(): Voice {
  return {
    active: false, id: 0, timbre: 0, freq: 440, targetFreq: 440, porta: 0.06,
    phase: 0, phase2: 0, env: 0, envState: 0, atk: 0.05, rel: 0.18, vel: 0.8,
    vibDepth: 0, vibRate: 5.5, vibPhase: 0, vibOnset: 0,
    lp: 0, sv1L: 0, sv1B: 0, sv2L: 0, sv2B: 0,
    ks: new Float32Array(KS_MAX), ks2: new Float32Array(KS_MAX),
    ksLen: 0, ksIdx: 0, ksPrev: 0, ks2Prev: 0, age: 0,
  };
}

// PolyBLEP 锯齿(抗混叠)
function polyblep(t: number, dt: number): number {
  if (t < dt) { const x = t / dt; return 2 * x - x * x - 1; }
  if (t > 1 - dt) { const x = (t - 1) / dt; return x * x + 2 * x + 1; }
  return 0;
}

// 确定性伪随机(激励噪声用,避免 Math.random 的不可复现)
let noiseSeed = 22222;
function noise(): number {
  noiseSeed = (noiseSeed * 1103515245 + 12345) & 0x7fffffff;
  return noiseSeed / 0x40000000 - 1;
}

// ---------- 锣鼓 ----------

interface DrumHit {
  type: number;   // 0 鼓 1 锣 2 钹
  at: number;     // 起始采样序号
  gain: number;
  active: boolean;
  // 鼓
  phase: number;
  // 锣/钹 分音
  pf: Float32Array;   // 频率
  pd: Float32Array;   // 衰减率
  pa: Float32Array;   // 振幅
  pp: Float32Array;   // 相位
  hp: number;         // 高通状态
  n: number;          // 已渲染采样数
}

const MAX_DRUMS = 8;
const GONG_PARTIALS = [1, 1.483, 2.09, 2.61, 3.39, 4.16, 5.08];
const GONG_DECAYS = [3.2, 2.8, 2.3, 1.9, 1.5, 1.1, 0.8];
const GONG_AMPS = [1, 0.62, 0.5, 0.36, 0.26, 0.18, 0.12];
const CYMB_PARTIALS = [1, 1.34, 1.67, 2.19, 2.74];
const CYMB_DECAYS = [0.5, 0.42, 0.36, 0.28, 0.22];
const CYMB_AMPS = [1, 0.7, 0.55, 0.4, 0.3];

function makeDrum(): DrumHit {
  return {
    type: 0, at: 0, gain: 1, active: false, phase: 0,
    pf: new Float32Array(8), pd: new Float32Array(8),
    pa: new Float32Array(8), pp: new Float32Array(8),
    hp: 0, n: 0,
  };
}

// ---------- 处理器 ----------

class StageSynth extends AudioWorkletProcessor {
  private voices: Voice[] = [];
  private drums: DrumHit[] = [];
  private sampleIdx = 0;
  private ageCounter = 0;
  // 事件队列(带音频时间的未来事件,主要是锣鼓点)
  private queue: { at: number; msg: any }[] = [];
  // 电平与避让
  private melEnv = 0;
  private duckAmt = 0.65;
  private melGain = 1.0;
  private drumGain = 0.8;
  // 录制
  private recOn = false;
  private recPool: Float32Array[] = [];
  private recDrops = 0;
  // 统计
  private statCount = 0;
  private underruns = 0;
  private lastBlockTime = -1;

  constructor() {
    super();
    for (let i = 0; i < MAX_VOICES; i++) this.voices.push(makeVoice());
    for (let i = 0; i < MAX_DRUMS; i++) this.drums.push(makeDrum());
    for (let i = 0; i < 48; i++) this.recPool.push(new Float32Array(256));
    this.port.onmessage = (e) => this.onMsg(e.data);
  }

  private onMsg(m: any) {
    // 带未来时间戳的事件进队列,到点在 process 里应用(采样级对齐)
    if (m.t !== undefined && (m.type === 'noteOn' || m.type === 'noteOff' || m.type === 'vibrato' || m.type === 'drum')) {
      const at = Math.round(m.t * sampleRate);
      if (at > this.sampleIdx + 128) {
        // 有序插入(事件稀疏)
        let i = this.queue.length;
        while (i > 0 && this.queue[i - 1].at > at) i--;
        this.queue.splice(i, 0, { at, msg: m });
        return;
      }
    }
    this.applyMsg(m);
  }

  private applyMsg(m: any) {
    switch (m.type) {
      case 'noteOn': this.noteOn(m); break;
      case 'noteOff': this.noteOff(m.id, m.release ?? 0.18); break;
      case 'vibrato': {
        const v = this.voices.find(v => v.active && v.id === m.id);
        if (v) { v.vibDepth = m.depth; v.vibRate = m.rate; }
        break;
      }
      case 'drum': this.fireDrum(m); break;
      case 'params':
        if (m.duck !== undefined) this.duckAmt = m.duck;
        if (m.melodyGain !== undefined) this.melGain = m.melodyGain;
        if (m.drumGain !== undefined) this.drumGain = m.drumGain;
        break;
      case 'allOff': for (const v of this.voices) if (v.active) { v.envState = 3; } break;
      case 'recStart': this.recOn = true; this.recDrops = 0; break;
      case 'recStop': this.recOn = false; this.port.postMessage({ type: 'recFlush' }); break;
      case 'pcmBack': this.recPool.push(m.buf); break;
    }
  }

  private noteOn(m: any) {
    // 连音:同音色复用当前音,滑过去
    let v: Voice | undefined;
    if (m.legato) v = this.voices.find(x => x.active && x.id === m.legatoOf);
    if (!v) v = this.voices.find(x => !x.active);
    if (!v) { // 抢最老的
      v = this.voices.reduce((a, b) => (a.age < b.age ? a : b));
    }
    const freq = midi2freq(m.midi);
    const timbre = m.timbre === 'dizi' ? 1 : m.timbre === 'yangqin' ? 2 : 0;
    const isNew = !v.active || v.timbre !== timbre || !m.legato;
    v.active = true;
    v.id = m.id;
    v.timbre = timbre;
    v.vel = m.vel ?? 0.8;
    v.age = ++this.ageCounter;
    v.targetFreq = freq;
    if (isNew) {
      v.freq = freq;
      v.phase = 0; v.phase2 = 0;
      v.env = 0; v.envState = 1;
      v.vibDepth = 0; v.vibRate = 5.5; v.vibPhase = 0; v.vibOnset = 0;
      v.lp = 0; v.sv1L = 0; v.sv1B = 0; v.sv2L = 0; v.sv2B = 0;
      v.atk = timbre === 2 ? 0.002 : timbre === 1 ? 0.045 : 0.06;
      v.rel = timbre === 2 ? 0.6 : 0.18;
      if (timbre === 2) {
        // 扬琴:Karplus-Strong 激励
        const len = Math.min(KS_MAX - 2, Math.max(8, Math.round(sampleRate / freq)));
        v.ksLen = len; v.ksIdx = 0; v.ksPrev = 0; v.ks2Prev = 0;
        for (let i = 0; i < len; i++) {
          v.ks[i] = noise() * (1 - i / len);
          v.ks2[i] = noise() * (1 - i / len);
        }
      }
    } else {
      v.envState = v.envState === 0 ? 1 : v.envState; // 保持或重新起音
    }
  }

  private noteOff(id: number, release: number) {
    const v = this.voices.find(x => x.active && x.id === id);
    if (v) { v.envState = 3; v.rel = Math.max(0.03, release); }
  }

  private fireDrum(m: any) {
    const d = this.drums.find(x => !x.active) ?? this.drums[0];
    d.active = true;
    d.type = m.drum ?? 0;
    d.gain = m.gain ?? 1;
    d.n = 0; d.phase = 0; d.hp = 0;
    if (d.type === 1) { // 锣
      for (let i = 0; i < GONG_PARTIALS.length; i++) {
        d.pf[i] = 168 * GONG_PARTIALS[i];
        d.pd[i] = Math.exp(-1 / (GONG_DECAYS[i] * sampleRate));
        d.pa[i] = GONG_AMPS[i];
        d.pp[i] = 0;
      }
    } else if (d.type === 2) { // 钹
      for (let i = 0; i < CYMB_PARTIALS.length; i++) {
        d.pf[i] = 620 * CYMB_PARTIALS[i];
        d.pd[i] = Math.exp(-1 / (CYMB_DECAYS[i] * sampleRate));
        d.pa[i] = CYMB_AMPS[i];
        d.pp[i] = 0;
      }
    }
  }

  private renderVoice(v: Voice): number {
    // 包络
    if (v.envState === 1) {
      v.env += 1 / (v.atk * sampleRate);
      if (v.env >= 1) { v.env = 1; v.envState = 2; }
    } else if (v.envState === 3) {
      v.env -= 1 / (v.rel * sampleRate);
      if (v.env <= 0) { v.env = 0; v.envState = 0; v.active = false; return 0; }
    }
    // 滑音
    v.freq += (v.targetFreq - v.freq) * (1 - Math.exp(-1 / (v.porta * sampleRate)));
    // 颤音(带 0.4s 淡入)
    if (v.vibOnset < 0.4 * sampleRate) v.vibOnset++;
    const vibFade = v.vibOnset / (0.4 * sampleRate);
    v.vibPhase += (2 * Math.PI * v.vibRate) / sampleRate;
    if (v.vibPhase > 2 * Math.PI) v.vibPhase -= 2 * Math.PI;
    const vibCents = v.vibDepth * vibFade * 38 * Math.sin(v.vibPhase);
    const f = v.freq * Math.pow(2, vibCents / 1200);
    const dt = f / sampleRate;

    let out = 0;
    if (v.timbre === 0) {
      // —— 二胡:双锯齿 + 低通 + 双共鸣腔 ——
      v.phase += dt; if (v.phase >= 1) v.phase -= 1;
      v.phase2 += dt * 1.004; if (v.phase2 >= 1) v.phase2 -= 1;
      const s1 = 2 * v.phase - 1 - polyblep(v.phase, dt);
      const s2 = 2 * v.phase2 - 1 - polyblep(v.phase2, dt * 1.004);
      const x = (s1 + s2 * 0.7) * 0.55;
      v.lp += 0.22 * (x - v.lp);
      // 共鸣腔 620Hz / 2100Hz(状态变量滤波)
      const f1 = 0.055, q1 = 0.24;
      v.sv1L += f1 * v.sv1B;
      const h1 = v.lp - v.sv1L - q1 * v.sv1B;
      v.sv1B += f1 * h1;
      const f2 = 0.17, q2 = 0.3;
      v.sv2L += f2 * v.sv2B;
      const h2 = v.lp - v.sv2L - q2 * v.sv2B;
      v.sv2B += f2 * h2;
      out = (v.lp * 0.7 + v.sv1B * 1.1 + v.sv2B * 0.7) * 0.5;
    } else if (v.timbre === 1) {
      // —— 笛子:基音+泛音+气息噪声,笛膜微 buzz ——
      v.phase += dt; if (v.phase >= 1) v.phase -= 1;
      const p2 = (v.phase * 2) % 1;
      const p3 = (v.phase * 3.006) % 1;
      const s = Math.sin(2 * Math.PI * v.phase) + 0.32 * Math.sin(2 * Math.PI * p2)
        + 0.08 * Math.sin(2 * Math.PI * p3);
      const breath = noise() * 0.12;
      v.lp += 0.3 * (breath - v.lp); // 粗糙带通气息
      out = (s * 0.8 + (breath - v.lp) * 0.9) * 0.62;
    } else {
      // —— 扬琴:双线 Karplus-Strong 击弦 ——
      if (v.ksLen > 0) {
        const i = v.ksIdx;
        const y = v.ks[i], y2 = v.ks2[i];
        const fb = 0.9965;
        const nx = (y + v.ksPrev) * 0.5 * fb;
        const nx2 = (y2 + v.ks2Prev) * 0.5 * (fb - 0.0004);
        v.ksPrev = y; v.ks2Prev = y2;
        v.ks[i] = nx; v.ks2[i] = nx2;
        v.ksIdx = (i + 1) % v.ksLen;
        out = (y + y2) * 0.45;
      }
      // 击弦噪声已在激励里;包络只负责收尾
      return out * (v.envState === 3 ? v.env : 1) * v.vel;
    }
    return out * v.env * v.vel;
  }

  private renderDrum(d: DrumHit): number {
    const t = d.n / sampleRate;
    let out = 0;
    if (d.type === 0) {
      // 鼓:扫频正弦 + 击边噪声
      const f = 150 * Math.exp(-t / 0.09) + 52;
      d.phase += (2 * Math.PI * f) / sampleRate;
      out = Math.sin(d.phase) * Math.exp(-t / 0.30) + noise() * 0.25 * Math.exp(-t / 0.02);
      if (t > 0.5) d.active = false;
    } else if (d.type === 1) {
      // 锣:泛音列
      const len = GONG_PARTIALS.length;
      for (let i = 0; i < len; i++) {
        d.pp[i] += (2 * Math.PI * d.pf[i]) / sampleRate;
        const amp = Math.pow(d.pd[i], d.n);
        out += Math.sin(d.pp[i]) * d.pa[i] * amp;
      }
      out *= Math.min(1, t / 0.008) * 0.30;
      if (t > 3.5) d.active = false;
    } else {
      // 钹:高通噪声 + 金属泛音
      const nz = noise();
      const hp = nz - d.hp;
      d.hp = nz * 0.96 + d.hp * 0.04;
      out = hp * Math.exp(-t / 0.35) * 0.5;
      for (let i = 0; i < CYMB_PARTIALS.length; i++) {
        d.pp[i] += (2 * Math.PI * d.pf[i]) / sampleRate;
        out += Math.sin(d.pp[i]) * d.pa[i] * Math.pow(d.pd[i], d.n) * 0.12;
      }
      if (t > 1.2) d.active = false;
    }
    d.n++;
    return out * d.gain;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const outL = outputs[0][0], outR = outputs[0][1] ?? outputs[0][0];
    const melL = outputs[1]?.[0], melR = outputs[1]?.[1] ?? outputs[1]?.[0];
    const drmL = outputs[2]?.[0], drmR = outputs[2]?.[1] ?? outputs[2]?.[0];
    const n = outL.length;

    // 欠载统计:渲染量子时间戳异常跳变
    if (this.lastBlockTime >= 0 && currentTime - this.lastBlockTime > (n / sampleRate) * 2.5) this.underruns++;
    this.lastBlockTime = currentTime;

    // 到点事件(音符/锣鼓)
    while (this.queue.length && this.queue[0].at <= this.sampleIdx + n) {
      this.applyMsg(this.queue.shift()!.msg);
    }

    let rec: Float32Array | null = null;
    if (this.recOn) {
      rec = this.recPool.pop() ?? null;
      if (!rec) this.recDrops++;
    }

    for (let i = 0; i < n; i++) {
      let mel = 0;
      for (let vi = 0; vi < MAX_VOICES; vi++) {
        const v = this.voices[vi];
        if (v.active) mel += this.renderVoice(v);
      }
      let drm = 0;
      for (let di = 0; di < MAX_DRUMS; di++) {
        const d = this.drums[di];
        if (d.active) drm += this.renderDrum(d);
      }
      // 侧链避让:旋律包络压锣鼓
      const a = Math.abs(mel);
      this.melEnv += (a > this.melEnv ? 0.002 : 0.00004) * (a - this.melEnv);
      const duck = 1 - this.duckAmt * Math.min(1, this.melEnv * 2.2);
      const m = mel * this.melGain;
      const dr = drm * this.drumGain * duck;
      let mix = m + dr;
      mix = Math.tanh(mix * 1.05); // 软限幅
      outL[i] = mix; outR[i] = mix;
      if (melL) { melL[i] = m; melR![i] = m; }
      if (drmL) { drmL[i] = dr; drmR![i] = dr; }
      if (rec) { rec[i * 2] = mix; rec[i * 2 + 1] = mix; }
    }
    this.sampleIdx += n;

    if (rec) this.port.postMessage({ type: 'pcm', buf: rec }, [rec.buffer]);

    if (++this.statCount >= 344) { // 约每秒
      this.statCount = 0;
      this.port.postMessage({
        type: 'stats', underruns: this.underruns, recDrops: this.recDrops,
        melEnv: this.melEnv, voices: this.voices.filter(v => v.active).length,
      });
    }
    return true;
  }
}

registerProcessor('stage-synth', StageSynth);
