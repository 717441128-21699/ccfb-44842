// 全局应用上下文:视觉 -> 映射 -> 音频 的主管线与各页共享状态。

import { AudioEngine } from './audio/engine';
import { SpoonTracker, type TrackFrame } from './vision/tracker';
import { loadCalibration, saveCalibration, type Calibration } from './vision/calibration';
import { GestureMapper, defaultMapperConfig } from './music/mapper';
import { modeById } from './music/scales';
import { Simulator } from './sim/simulator';
import type { MusicEvent, TimbreId, TrackPoint } from './types';

export interface FrameHook {
  (info: { frame: TrackFrame | null; points: TrackPoint[]; now: number }): void;
}

export class App {
  engine = new AudioEngine();
  calib: Calibration = loadCalibration();
  tracker: SpoonTracker | null = null;
  mapper: GestureMapper;
  sim = new Simulator();
  timbre: TimbreId = 'erhu';
  source: 'camera' | 'demo' = 'demo';
  video: HTMLVideoElement | null = null;
  stream: MediaStream | null = null;
  /** 最近的音乐事件(钢琴卷帘用) */
  recentEvents: { e: MusicEvent; at: number }[] = [];
  /** 糖线轨迹(舞台渲染用):state 变化时断开 */
  trail: { x: number; y: number; t: number; state: string }[] = [];
  hook: FrameHook | null = null;
  /** 最近一次视觉帧(供各页取用) */
  lastFrame: TrackFrame | null = null;
  lastDetectMs = 0;
  private started = false;

  constructor() {
    this.mapper = new GestureMapper(defaultMapperConfig(modeById('gong')));
    this.sim.load('loong');
  }

  ensureTracker(): SpoonTracker {
    if (!this.tracker) this.tracker = new SpoonTracker(this.calib);
    return this.tracker;
  }

  rebuildTracker() {
    this.tracker = new SpoonTracker(this.calib);
  }

  saveCalib() {
    saveCalibration(this.calib);
    this.rebuildTracker();
  }

  async startCamera(deviceId?: string): Promise<void> {
    this.stopCamera();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 },
      },
      audio: false,
    });
    this.stream = stream;
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    this.video = video;
  }

  stopCamera() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.video = null;
  }

  /** 主循环:跟踪/模拟 -> 映射 -> 发声。挂全局,跨页面持续运行。 */
  start() {
    if (this.started) return;
    this.started = true;
    const tick = () => {
      const now = performance.now() / 1000;
      let points: TrackPoint[] = [];
      let frame: TrackFrame | null = null;
      if (this.source === 'camera' && this.video && this.tracker) {
        frame = this.tracker.process(this.video, now);
        this.lastFrame = frame;
        if (frame) {
          this.lastDetectMs = frame.detectMs;
          if (frame.point && frame.point.state !== 'lost') points.push(frame.point);
        }
      } else if (this.source === 'demo') {
        points = this.sim.poll(now);
      }
      for (const p of points) {
        const evs = this.mapper.push(p);
        if (evs.length) {
          if (this.engine.ready) this.engine.sendEvents(evs, this.timbre);
          const at = performance.now() / 1000;
          for (const e of evs) this.recentEvents.push({ e, at });
        }
        this.trail.push({ x: p.x, y: p.y, t: p.t, state: p.state });
      }
      // 轨迹与事件只留最近 40 秒
      const cutoff = now - 40;
      while (this.trail.length && this.trail[0].t < cutoff) this.trail.shift();
      while (this.recentEvents.length && this.recentEvents[0].at < cutoff) this.recentEvents.shift();
      this.hook?.({ frame, points, now });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  resetMapper() {
    this.mapper = new GestureMapper({ ...this.mapper.cfg });
  }

  clearStage() {
    this.trail = [];
    this.recentEvents = [];
    this.resetMapper();
    this.engine.allOff();
  }
}

export const app = new App();
