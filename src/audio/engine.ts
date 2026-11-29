// 音频引擎:AudioContext + AudioWorklet 装配、事件转发、锣鼓点 sequencer、
// 混音(增益/限幅)与录制分路。混音与录制全部走 Web Audio API。

import type { MusicEvent, TimbreId } from '../types';

export interface EngineStats {
  underruns: number;
  recDrops: number;
  melEnv: number;
  voices: number;
  latencyMs: number;
}

/** 锣鼓经式样的自编伴奏点:[拍位置, 鼓种, 力度],鼓种 0鼓 1锣 2钹 */
export const DRUM_PATTERNS: { id: string; name: string; beats: [number, number, number][] }[] = [
  {
    id: 'kaichang', name: '开场',
    beats: [
      [0, 1, 1], [0, 0, 0.9], [0.5, 0, 0.5], [1, 0, 0.8], [1.5, 2, 0.6],
      [2, 1, 0.9], [2.5, 0, 0.5], [3, 0, 0.8], [3.5, 0, 0.6],
    ],
  },
  {
    id: 'jinchui', name: '紧锤',
    beats: [
      [0, 0, 1], [0.25, 0, 0.4], [0.5, 0, 0.7], [0.75, 0, 0.4],
      [1, 0, 0.9], [1.25, 0, 0.4], [1.5, 2, 0.6], [1.75, 0, 0.4],
      [2, 0, 1], [2.25, 0, 0.4], [2.5, 0, 0.7], [2.75, 0, 0.4],
      [3, 1, 0.9], [3.5, 0, 0.5],
    ],
  },
  {
    id: 'liushui', name: '流水',
    beats: [
      [0, 0, 0.7], [0.5, 2, 0.35], [1, 0, 0.5], [1.5, 2, 0.35],
      [2, 0, 0.7], [2.5, 2, 0.35], [3, 0, 0.5], [3.5, 2, 0.4],
    ],
  },
];

export class AudioEngine {
  ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private masterGain: GainNode | null = null;
  private comp: DynamicsCompressorNode | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;
  private melAnalyser: AnalyserNode | null = null;
  private drumAnalyser: AnalyserNode | null = null;
  private wavChunks: Float32Array[] = [];
  private wavRecording = false;
  stats: EngineStats = { underruns: 0, recDrops: 0, melEnv: 0, voices: 0, latencyMs: 0 };
  onStats: (() => void) | null = null;
  // 锣鼓 sequencer
  private drumTimer: number | null = null;
  private drumPattern = DRUM_PATTERNS[0];
  private drumNextBeat = 0;
  private drumBpm = 84;
  drumsOn = false;

  get ready() { return this.ctx !== null && this.ctx.state === 'running'; }

  async init(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    await ctx.audioWorklet.addModule('audio/synth-worklet.js');
    this.node = new AudioWorkletNode(ctx, 'stage-synth', {
      numberOfInputs: 0,
      numberOfOutputs: 3,
      outputChannelCount: [2, 2, 2],
    });
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.9;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -6;
    this.comp.ratio.value = 8;
    this.comp.attack.value = 0.002;
    this.comp.release.value = 0.15;
    // 主混 -> 限幅 -> 扬声器 & 录像分路
    this.node.connect(this.masterGain, 0);
    this.masterGain.connect(this.comp);
    this.comp.connect(ctx.destination);
    this.mediaDest = ctx.createMediaStreamDestination();
    this.comp.connect(this.mediaDest);
    // 电平表分路
    this.melAnalyser = ctx.createAnalyser();
    this.melAnalyser.fftSize = 256;
    this.drumAnalyser = ctx.createAnalyser();
    this.drumAnalyser.fftSize = 256;
    this.node.connect(this.melAnalyser, 1);
    this.node.connect(this.drumAnalyser, 2);
    // worklet 回传:PCM 录制块 / 统计
    this.node.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'pcm') {
        if (this.wavRecording) this.wavChunks.push(m.buf);
        this.node?.port.postMessage({ type: 'pcmBack', buf: m.buf }, [m.buf.buffer]);
      } else if (m.type === 'stats') {
        this.stats.underruns = m.underruns;
        this.stats.recDrops = m.recDrops;
        this.stats.melEnv = m.melEnv;
        this.stats.voices = m.voices;
        this.onStats?.();
      } else if (m.type === 'recFlush') {
        // 录制已停
      }
    };
    if (ctx.state === 'suspended') await ctx.resume();
  }

  /** performance.now() 秒 -> AudioContext 时间 */
  perfToAudio(tPerf: number): number {
    if (!this.ctx) return 0;
    return this.ctx.currentTime + (tPerf * 1000 - performance.now()) / 1000;
  }

  /** 端到端延迟估计(输出侧):baseLatency + outputLatency */
  outputLatencyMs(): number {
    if (!this.ctx) return 0;
    const c = this.ctx as AudioContext & { outputLatency?: number };
    return (this.ctx.baseLatency + (c.outputLatency ?? 0)) * 1000;
  }

  /** 把映射器事件发给 worklet,t 从 performance 时基换算成音频时基,未来事件由 worklet 排队。 */
  sendEvents(events: MusicEvent[], timbre: TimbreId) {
    if (!this.node) return;
    for (const e of events) {
      const t = this.perfToAudio(e.t);
      if (e.kind === 'noteOn') {
        this.node.port.postMessage({
          type: 'noteOn', id: e.id, midi: e.midi, vel: e.vel,
          timbre, legato: e.legato, legatoOf: e.id - 1, t,
        });
      } else if (e.kind === 'noteOff') {
        this.node.port.postMessage({ type: 'noteOff', id: e.id, release: e.release, t });
      } else if (e.kind === 'vibrato') {
        this.node.port.postMessage({ type: 'vibrato', id: e.id, depth: e.depth, rate: e.rate, t });
      }
      // phraseEnd 是纯结构信息,音频侧无需处理
    }
  }

  /** 试听单个音。 */
  audition(midi: number, timbre: TimbreId, dur = 0.6) {
    if (!this.node) return;
    const id = 900000 + Math.floor(midi * 10);
    this.node.port.postMessage({ type: 'noteOn', id, midi, vel: 0.8, timbre, legato: false });
    setTimeout(() => this.node?.port.postMessage({ type: 'noteOff', id, release: 0.3 }), dur * 1000);
  }

  setParams(p: { duck?: number; melodyGain?: number; drumGain?: number }) {
    this.node?.port.postMessage({ type: 'params', ...p });
  }

  allOff() { this.node?.port.postMessage({ type: 'allOff' }); }

  // —— 锣鼓 sequencer:每 90ms 把未来 260ms 的鼓点排进 worklet ——
  startDrums(patternId: string, bpm: number) {
    this.stopDrums();
    if (!this.ctx || !this.node) return;
    this.drumPattern = DRUM_PATTERNS.find(p => p.id === patternId) ?? DRUM_PATTERNS[0];
    this.drumBpm = bpm;
    this.drumsOn = true;
    this.drumNextBeat = 0;
    const startAt = this.ctx.currentTime + 0.1;
    const beatLen = 60 / bpm;
    const loopBeats = 4;
    this.drumTimer = window.setInterval(() => {
      if (!this.ctx || !this.node) return;
      const horizon = this.ctx.currentTime + 0.26;
      // 以 1/16 拍为步进网格,对齐取整防浮点漂移
      while (startAt + this.drumNextBeat * beatLen < horizon) {
        const beatInLoop = this.drumNextBeat % loopBeats;
        for (const [b, drum, gain] of this.drumPattern.beats) {
          if (Math.abs(b - beatInLoop) < 1e-6) {
            this.node.port.postMessage({
              type: 'drum', drum, gain,
              t: startAt + this.drumNextBeat * beatLen,
            });
          }
        }
        this.drumNextBeat = Math.round((this.drumNextBeat + 0.25) * 4) / 4;
      }
    }, 90);
  }

  stopDrums() {
    this.drumsOn = false;
    if (this.drumTimer !== null) { clearInterval(this.drumTimer); this.drumTimer = null; }
  }

  // —— WAV 录制(worklet 回推 PCM)——
  startWav() {
    if (!this.node) return;
    this.wavChunks = [];
    this.wavRecording = true;
    this.node.port.postMessage({ type: 'recStart' });
  }

  stopWav(): { chunks: Float32Array[]; sampleRate: number } {
    this.wavRecording = false;
    this.node?.port.postMessage({ type: 'recStop' });
    const chunks = this.wavChunks;
    this.wavChunks = [];
    return { chunks, sampleRate: this.ctx?.sampleRate ?? 44100 };
  }

  get wavActive() { return this.wavRecording; }

  /** 录像用的音频流 */
  get recordStream(): MediaStream | null { return this.mediaDest?.stream ?? null; }

  /** 电平表 */
  levels(): { mel: number; drum: number } {
    const read = (a: AnalyserNode | null) => {
      if (!a) return 0;
      const buf = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(buf);
      let m = 0;
      for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]));
      return m;
    };
    return { mel: read(this.melAnalyser), drum: read(this.drumAnalyser) };
  }
}
