// 走线模拟器:把图案"画"出来,产生带真实速度剖面的 TrackPoint 流。
// 用途:1) 无摄像头时的演示模式 2) 映射一致性测试(bake 出固定轨迹反复重放)。
// 纯逻辑、无 DOM 依赖。

import type { TrackPoint } from '../types';
import { patternById } from './patterns';

const POUR_SPEED = 0.16;   // 浇糖走线速度(石板单位/秒)
const HOVER_SPEED = 0.55;  // 悬空换笔速度

/** 把一组笔画烘焙成固定轨迹(dt=1/60,完全确定)。 */
export function bakeTrace(patternId: string, dt = 1 / 60): TrackPoint[] {
  const strokes = patternById(patternId).build();
  const out: TrackPoint[] = [];
  let t = 0;
  let px = 0.5, py = 0.5; // 勺的当前位置(从石板中心起笔)

  const emit = (x: number, y: number, state: 'pour' | 'hover') => {
    const vx = (x - px) / dt, vy = (y - py) / dt;
    const speed = Math.hypot(vx, vy);
    out.push({
      t, x, y, vx, vy, speed,
      heading: speed > 1e-6 ? Math.atan2(vy, vx) : (out.length ? out[out.length - 1].heading : 0),
      state, confidence: 1,
    });
    px = x; py = y; t += dt;
  };

  /** 以固定速度从当前点走到目标点(匀速直线,逐帧发点)。 */
  const moveTo = (tx: number, ty: number, speed: number, state: 'pour' | 'hover') => {
    const d = Math.hypot(tx - px, ty - py);
    if (d < 1e-6) { emit(tx, ty, state); return; }
    const steps = Math.max(1, Math.round(d / (speed * dt)));
    for (let k = 1; k <= steps; k++) {
      emit(px + (tx - px) * (k / steps), py + (ty - py) * (k / steps), state);
    }
  };

  for (const s of strokes) {
    // 悬空移到笔画起点
    moveTo(s.pts[0][0], s.pts[0][1], HOVER_SPEED, 'hover');
    // 沿笔画浇糖,途中按 pauses 停顿积糖
    const pauseMap = new Map(s.pauses.map(p => [p.i, p.dur]));
    for (let i = 0; i < s.pts.length; i++) {
      moveTo(s.pts[i][0], s.pts[i][1], POUR_SPEED, 'pour');
      const dur = pauseMap.get(i);
      if (dur) {
        const steps = Math.round(dur / dt);
        for (let k = 0; k < steps; k++) emit(s.pts[i][0], s.pts[i][1], 'pour');
      }
    }
  }
  // 收笔抬勺
  emit(px, py, 'hover');
  emit(px, py, 'hover');
  return out;
}

/** 实时模拟器:按真实时钟逐帧产生跟踪点,接口与摄像头跟踪一致。 */
export class Simulator {
  private points: TrackPoint[] = [];
  private idx = 0;
  private t0 = -1;
  playing = false;
  loop = false;

  load(patternId: string) {
    this.points = bakeTrace(patternId);
    this.idx = 0;
    this.t0 = -1;
  }

  get total() { return this.points.length; }
  get progress() { return this.points.length ? this.idx / this.points.length : 0; }

  start(now: number) { this.playing = true; if (this.t0 < 0) this.t0 = now; }
  stop() { this.playing = false; }
  reset() { this.idx = 0; this.t0 = -1; }

  /** 每帧调用,返回当前应播到的点(可能多个,追平真实时间)。 */
  poll(now: number): TrackPoint[] {
    if (!this.playing || !this.points.length) return [];
    if (this.t0 < 0) this.t0 = now;
    const elapsed = now - this.t0;
    const out: TrackPoint[] = [];
    while (this.idx < this.points.length && this.points[this.idx].t <= elapsed) {
      const p = this.points[this.idx++];
      out.push({ ...p, t: now - (elapsed - p.t) }); // 换算到真实时基
    }
    if (this.idx >= this.points.length) {
      if (this.loop) { this.idx = 0; this.t0 = now; }
      else this.playing = false;
    }
    return out;
  }
}
