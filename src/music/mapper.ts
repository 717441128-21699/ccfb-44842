// 动作 -> 音乐 映射器(确定性:同一条走线输入,逐字节相同的事件输出)。
//
// 规则:
//  · 速度 -> 音符密度:走得越快,音符越短越密(时值吸附到节拍网格)
//  · 方向变化 -> 音高起伏:转向角累积成音级,左转上行、右转下行,缓慢回归中音区
//  · 停顿积糖 -> 拉长音:音长 = 停顿时长,颤音深度随停顿时间生长
//  · 抬勺换笔 -> 乐句收尾:当前音释放,记下句读
//  · 所有音高吸附到选定调式音级,永不跑调

import type { ModeDef, MusicEvent, TrackPoint } from '../types';
import { degreeToMidi } from './scales';

export interface MapperConfig {
  bpm: number;          // 节拍,决定网格
  rootMidi: number;     // 主音
  mode: ModeDef;
  density: number;      // 密度系数 0.5..2
  pitchCenter: number;  // 音区中心(音级)
  pitchSpan: number;    // 音区半宽(音级)
  vibGrowth: number;    // 颤音生长系数
  minPause: number;     // 判定积糖的最小停顿(秒)
  pauseSpeed: number;   // 判定停顿的速度阈值(石板单位/秒)
}

export function defaultMapperConfig(mode: ModeDef): MapperConfig {
  return {
    bpm: 84, rootMidi: 62, mode,
    density: 1.0, pitchCenter: 4, pitchSpan: 7,
    vibGrowth: 1.0, minPause: 0.12, pauseSpeed: 0.02,
  };
}

const wrapAngle = (a: number) => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

export class GestureMapper {
  cfg: MapperConfig;
  private nextId = 1;
  private lastHeading: number | null = null;
  private degAccum = 0;         // 音级累积器(浮点,发音时取整)
  private nextNoteDue = -1;     // 下一个旋律音的到期时间
  private openId = 0;           // 当前未收尾的音(旋律音或长音)
  private openIsSustain = false;
  private pauseStart = -1;
  private pausing = false;
  private lastVibSent = -1;
  private phraseOpen = false;

  constructor(cfg: MapperConfig) {
    this.cfg = cfg;
    this.degAccum = cfg.pitchCenter;
  }

  private get grid() { return 60 / this.cfg.bpm / 2; } // 八分音符网格

  /** 速度 -> 时值(网格的整数倍,越快越短)。 */
  private durFor(speed: number): number {
    const vRef = 0.30; // 参考速度(石板单位/秒)
    const steps = Math.max(1, Math.min(8, Math.round(vRef / Math.max(0.02, speed * this.cfg.density))));
    return this.grid * steps;
  }

  private snapDegree(): number {
    const c = this.cfg;
    const d = Math.round(this.degAccum);
    return Math.max(c.pitchCenter - c.pitchSpan, Math.min(c.pitchCenter + c.pitchSpan, d));
  }

  private emitNoteOn(out: MusicEvent[], t: number, vel: number, sustain: boolean) {
    const midi = degreeToMidi(this.snapDegree(), this.cfg.rootMidi, this.cfg.mode);
    const id = this.nextId++;
    out.push({ kind: 'noteOn', id, t, midi, vel, legato: this.openId !== 0 });
    this.openId = id;
    this.openIsSustain = sustain;
    this.phraseOpen = true;
  }

  private emitNoteOff(out: MusicEvent[], t: number, release: number) {
    if (this.openId !== 0) {
      out.push({ kind: 'noteOff', id: this.openId, t, release });
      this.openId = 0;
      this.openIsSustain = false;
    }
  }

  /** 喂入一个跟踪点,返回本点产生的事件(可能为空)。 */
  push(p: TrackPoint): MusicEvent[] {
    const out: MusicEvent[] = [];
    const cfg = this.cfg;

    if (p.state !== 'pour') {
      // 抬勺/丢失:乐句收尾
      if (this.pausing) { this.pausing = false; this.pauseStart = -1; }
      this.emitNoteOff(out, p.t, 0.25);
      if (this.phraseOpen) {
        out.push({ kind: 'phraseEnd', t: p.t });
        this.phraseOpen = false;
      }
      this.nextNoteDue = -1;
      this.lastHeading = null;
      return out;
    }

    // 方向 -> 音级累积
    if (this.lastHeading !== null && p.speed > 0.01) {
      const dth = wrapAngle(p.heading - this.lastHeading);
      this.degAccum += dth * 1.35; // 转向灵敏度:约 47° 走一个音级
    }
    if (p.speed > 0.01) this.lastHeading = p.heading;
    // 缓慢回归音区中心,防漂移
    this.degAccum += (cfg.pitchCenter - this.degAccum) * 0.015;

    if (p.speed < cfg.pauseSpeed) {
      // —— 停顿积糖:拉长音,音长=停顿时长,颤音随停顿生长 ——
      if (!this.pausing) { this.pausing = true; this.pauseStart = p.t; }
      const pauseDur = p.t - this.pauseStart;
      if (pauseDur >= cfg.minPause) {
        if (this.openId === 0 || !this.openIsSustain) {
          this.emitNoteOff(out, this.pauseStart, 0.1);
          this.emitNoteOn(out, this.pauseStart, 0.62, true);
          this.lastVibSent = this.pauseStart;
        }
        // 颤音生长:深度随停顿时间加深,每 100ms 更新一次
        if (p.t - this.lastVibSent >= 0.1) {
          const depth = Math.min(1, pauseDur / 2.5) * cfg.vibGrowth;
          const rate = 5.2 + 1.6 * Math.min(1, pauseDur / 2.5);
          out.push({ kind: 'vibrato', id: this.openId, t: p.t, depth, rate });
          this.lastVibSent = p.t;
        }
      }
      return out;
    }

    // —— 走线中 ——
    if (this.pausing) {
      // 停顿结束:长音收尾,音长严格等于停顿时长
      this.emitNoteOff(out, p.t, 0.3);
      this.pausing = false;
      this.pauseStart = -1;
    }
    if (this.nextNoteDue < 0) this.nextNoteDue = p.t;
    while (p.t >= this.nextNoteDue) {
      const t0 = this.nextNoteDue;
      const dur = this.durFor(p.speed);
      const vel = Math.min(1, 0.45 + p.speed * 1.4);
      this.emitNoteOn(out, t0, vel, false);
      // 旋律音按时值自动收尾(留 12% 缝隙,避免糊成一团)
      out.push({ kind: 'noteOff', id: this.openId, t: t0 + dur * 0.88, release: 0.12 });
      this.openId = 0;
      this.nextNoteDue = t0 + dur;
    }
    return out;
  }

  /** 走线结束/演出结束时调用,收掉悬空的音。 */
  flush(t: number): MusicEvent[] {
    const out: MusicEvent[] = [];
    this.emitNoteOff(out, t, 0.3);
    if (this.phraseOpen) { out.push({ kind: 'phraseEnd', t }); this.phraseOpen = false; }
    return out;
  }
}

/** 离线工具:把一整条走线映射成事件序列(重放一致性测试用)。 */
export function mapTrace(points: TrackPoint[], cfg: MapperConfig): MusicEvent[] {
  const m = new GestureMapper(cfg);
  const out: MusicEvent[] = [];
  for (const p of points) out.push(...m.push(p));
  if (points.length) out.push(...m.flush(points[points.length - 1].t));
  return out;
}
