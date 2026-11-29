import { describe, it, expect } from 'vitest';
import { mapTrace, defaultMapperConfig, GestureMapper } from '../src/music/mapper';
import { modeById, inMode } from '../src/music/scales';
import { bakeTrace } from '../src/sim/simulator';
import { PATTERNS } from '../src/sim/patterns';
import type { MusicEvent, TrackPoint } from '../src/types';

const cfg = defaultMapperConfig(modeById('gong'));

describe('映射确定性', () => {
  it('同一条走线映射两遍,事件逐字节一致', () => {
    for (const p of PATTERNS) {
      const trace = bakeTrace(p.id);
      const a = mapTrace(trace, cfg);
      const b = mapTrace(trace, cfg);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
  });

  it('所有音都落在调式内(不跑调)', () => {
    for (const modeId of ['gong', 'shang', 'jue', 'zhi', 'yu', 'yanyou']) {
      const c = { ...cfg, mode: modeById(modeId) };
      const events = mapTrace(bakeTrace('loong'), c);
      for (const e of events) {
        if (e.kind === 'noteOn') expect(inMode(e.midi, c.rootMidi, c.mode)).toBe(true);
      }
    }
  });
});

describe('映射规则', () => {
  it('停顿积糖:拉长音的长度与停顿时间一致', () => {
    // 手工构造:走线 -> 停 1.2s -> 继续走
    const pts: TrackPoint[] = [];
    let t = 0;
    const dt = 1 / 60;
    const push = (x: number, state: 'pour' | 'hover') => {
      const prev = pts[pts.length - 1];
      const vx = prev ? (x - prev.x) / dt : 0;
      pts.push({
        t, x, y: 0.5, vx, vy: 0, speed: Math.abs(vx),
        heading: vx >= 0 ? 0 : Math.PI, state, confidence: 1,
      });
      t += dt;
    };
    for (let i = 0; i < 30; i++) push(0.1 + i * 0.005, 'pour');   // 走线
    for (let i = 0; i < 72; i++) push(0.25, 'pour');              // 停 1.2s 积糖
    for (let i = 0; i < 30; i++) push(0.25 + i * 0.005, 'pour');  // 继续走
    const events = mapTrace(pts, cfg);
    // 找到长音:noteOn 与对应 noteOff 的间隔
    const ons = new Map<number, number>();
    let sustain = 0;
    for (const e of events) {
      if (e.kind === 'noteOn') ons.set(e.id, e.t);
      if (e.kind === 'noteOff') {
        const on = ons.get(e.id);
        if (on !== undefined) sustain = Math.max(sustain, e.t - on);
      }
    }
    expect(sustain).toBeGreaterThan(1.0);
    expect(sustain).toBeLessThan(1.45); // ≈ 停顿 1.2s + 判定余量
  });

  it('停顿中颤音深度随时间生长', () => {
    const pts: TrackPoint[] = [];
    let t = 0;
    const dt = 1 / 60;
    for (let i = 0; i < 10; i++) {
      pts.push({ t, x: 0.1 + i * 0.01, y: 0.5, vx: 0.6, vy: 0, speed: 0.6, heading: 0, state: 'pour', confidence: 1 });
      t += dt;
    }
    for (let i = 0; i < 180; i++) { // 停 3s
      pts.push({ t, x: 0.2, y: 0.5, vx: 0, vy: 0, speed: 0, heading: 0, state: 'pour', confidence: 1 });
      t += dt;
    }
    const events = mapTrace(pts, cfg);
    const vibs = events.filter(e => e.kind === 'vibrato') as Extract<MusicEvent, { kind: 'vibrato' }>[];
    expect(vibs.length).toBeGreaterThan(5);
    expect(vibs[vibs.length - 1].depth).toBeGreaterThan(vibs[0].depth);
  });

  it('抬勺换笔:乐句收尾', () => {
    const pts: TrackPoint[] = [];
    let t = 0;
    const dt = 1 / 60;
    for (let i = 0; i < 40; i++) {
      pts.push({ t, x: 0.1 + i * 0.004, y: 0.5, vx: 0.24, vy: 0, speed: 0.24, heading: 0, state: 'pour', confidence: 1 });
      t += dt;
    }
    for (let i = 0; i < 10; i++) {
      pts.push({ t, x: 0.26 + i * 0.02, y: 0.4, vx: 1, vy: 0, speed: 1, heading: 0, state: 'hover', confidence: 1 });
      t += dt;
    }
    const events = mapTrace(pts, cfg);
    expect(events.some(e => e.kind === 'phraseEnd')).toBe(true);
    // 抬勺后没有悬空的音:最后的收尾不晚于句读点一个时值
    const lastOff = Math.max(...events.filter(e => e.kind === 'noteOff').map(e => (e as any).t));
    const phraseEnd = events.find(e => e.kind === 'phraseEnd')!;
    expect(lastOff).toBeLessThanOrEqual(phraseEnd.t + 0.4);
  });

  it('速度快 -> 音符更密', () => {
    const mk = (speed: number): TrackPoint[] => {
      const pts: TrackPoint[] = [];
      let t = 0;
      const dt = 1 / 60;
      for (let i = 0; i < 120; i++) {
        pts.push({
          t, x: 0.1 + i * speed * dt, y: 0.5, vx: speed, vy: 0,
          speed, heading: 0, state: 'pour', confidence: 1,
        });
        t += dt;
      }
      return pts;
    };
    const slow = mapTrace(mk(0.08), cfg).filter(e => e.kind === 'noteOn').length;
    const fast = mapTrace(mk(0.5), cfg).filter(e => e.kind === 'noteOn').length;
    expect(fast).toBeGreaterThan(slow);
  });

  it('方向变化 -> 音高起伏(转弯处音级移动)', () => {
    const pts: TrackPoint[] = [];
    let t = 0;
    const dt = 1 / 60;
    // 先向东,再向北(左转),音级应上移
    for (let i = 0; i < 60; i++) {
      pts.push({ t, x: 0.1 + i * 0.004, y: 0.8, vx: 0.24, vy: 0, speed: 0.24, heading: 0, state: 'pour', confidence: 1 });
      t += dt;
    }
    for (let i = 0; i < 60; i++) {
      pts.push({ t, x: 0.34, y: 0.8 - i * 0.004, vx: 0, vy: -0.24, speed: 0.24, heading: -Math.PI / 2, state: 'pour', confidence: 1 });
      t += dt;
    }
    const events = mapTrace(pts, cfg);
    const midis = events.filter(e => e.kind === 'noteOn').map(e => (e as any).midi);
    const firstHalf = midis.slice(0, Math.floor(midis.length / 2));
    const secondHalf = midis.slice(Math.floor(midis.length / 2));
    const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    expect(avg(secondHalf)).not.toBe(avg(firstHalf));
  });
});
