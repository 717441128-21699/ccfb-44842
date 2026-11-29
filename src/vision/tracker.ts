// 勺尖跟踪器:透视校正 -> 铜勺/高光打分 -> 连通域 -> 卡尔曼滤波 -> 浇糖/悬空分类。
// 每帧输出一个 TrackPoint。全程无随机、无堆分配热点(缓冲复用)。

import { applyH, computeHomography, invertH, type Mat3, type Pt } from './homography';
import { KF1D } from './kalman';
import { PourClassifier } from './classifier';
import { b64ToF32, type Calibration } from './calibration';
import type { TrackPoint, TipState } from '../types';

export interface TrackFrame {
  point: TrackPoint | null;
  /** 分析帧(已校正),供 UI 叠加显示 */
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  detectMs: number;   // 本帧视觉耗时
  score: number;      // 最佳团块得分
  dep: number;        // 积糖特征
}

const MAX_BLOBS = 64;

export class SpoonTracker {
  calib: Calibration;
  W: number; H: number;
  private Hinv: Mat3 | null = null;   // 分析图 -> 视频坐标
  private srcCanvas: HTMLCanvasElement;
  private srcCtx: CanvasRenderingContext2D;
  private rgba: Uint8ClampedArray;    // 校正后分析帧
  private score: Float32Array;
  private mask: Uint8Array;
  private sugar: Uint8Array;
  private prevSugar: Uint8Array;
  private bgLuma: Float32Array | null = null;
  private bgSat: Float32Array | null = null;
  private kfX = new KF1D();
  private kfY = new KF1D();
  private lastT = -1;
  private lostFor = 0;
  private heading = 0;
  classifier = new PourClassifier();
  // 团块检测复用缓冲
  private stack = new Int32Array(320 * 240);
  private blobArea = new Int32Array(MAX_BLOBS);
  private blobSX = new Float32Array(MAX_BLOBS);
  private blobSY = new Float32Array(MAX_BLOBS);
  private blobSS = new Float32Array(MAX_BLOBS);

  constructor(calib: Calibration) {
    this.calib = calib;
    this.W = calib.analysisW;
    this.H = calib.analysisH;
    const n = this.W * this.H;
    this.rgba = new Uint8ClampedArray(n * 4);
    this.score = new Float32Array(n);
    this.mask = new Uint8Array(n);
    this.sugar = new Uint8Array(n);
    this.prevSugar = new Uint8Array(n);
    this.stack = new Int32Array(n);
    this.srcCanvas = document.createElement('canvas');
    this.srcCtx = this.srcCanvas.getContext('2d', { willReadFrequently: true })!;
    if (calib.bgLuma && calib.bgSat) {
      this.bgLuma = b64ToF32(calib.bgLuma);
      this.bgSat = b64ToF32(calib.bgSat);
    }
    this.applyCalibration(calib);
  }

  applyCalibration(c: Calibration) {
    this.calib = c;
    this.classifier.wDep = c.clf.wDep;
    this.classifier.wSpeed = c.clf.wSpeed;
    this.classifier.lo = c.clf.lo;
    this.classifier.hi = c.clf.hi;
    this.classifier.speedRef = c.clf.speedRef;
    if (c.corners.length === 4) {
      // 石板四角 -> 归一化平面;分析图每个像素对应 1/W
      const dst: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
      const H = computeHomography(c.corners as Pt[], dst);
      this.Hinv = invertH(H);
    } else {
      this.Hinv = null;
    }
    if (c.bgLuma && c.bgSat) {
      this.bgLuma = b64ToF32(c.bgLuma);
      this.bgSat = b64ToF32(c.bgSat);
    }
  }

  /** 捕获当前画面为背景模型(空石板)。 */
  captureBackground(video: HTMLVideoElement) {
    const f = this.warp(video);
    if (!f) return;
    this.bgLuma = new Float32Array(this.W * this.H);
    this.bgSat = new Float32Array(this.W * this.H);
    for (let i = 0; i < this.W * this.H; i++) {
      const r = f[i * 4] / 255, g = f[i * 4 + 1] / 255, b = f[i * 4 + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      this.bgLuma[i] = mx;
      this.bgSat[i] = mx === 0 ? 0 : (mx - mn) / mx;
    }
    this.calib.bgLuma = null; // 由调用方用 f32ToB64 编码后保存
  }

  get background() { return this.bgLuma; }
  get backgroundSat() { return this.bgSat; }

  /** 把视频帧透视校正到分析分辨率,返回 RGBA。 */
  warp(video: HTMLVideoElement): Uint8ClampedArray | null {
    if (!this.Hinv || video.videoWidth === 0) return null;
    const sw = 480, sh = Math.round(480 * video.videoHeight / video.videoWidth);
    if (this.srcCanvas.width !== sw || this.srcCanvas.height !== sh) {
      this.srcCanvas.width = sw; this.srcCanvas.height = sh;
    }
    this.srcCtx.drawImage(video, 0, 0, sw, sh);
    const src = this.srcCtx.getImageData(0, 0, sw, sh).data;
    const sx = video.videoWidth / sw, sy = video.videoHeight / sh;
    const H = this.Hinv, W = this.W, Hh = this.H, out = this.rgba;
    for (let j = 0; j < Hh; j++) {
      const v = (j + 0.5) / Hh;
      for (let i = 0; i < W; i++) {
        const u = (i + 0.5) / W;
        const w = H[6] * u + H[7] * v + H[8];
        let px = (H[0] * u + H[1] * v + H[2]) / w / sx;
        let py = (H[3] * u + H[4] * v + H[5]) / w / sy;
        px = Math.min(sw - 1.001, Math.max(0, px));
        py = Math.min(sh - 1.001, Math.max(0, py));
        const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0;
        const o = (j * W + i) * 4;
        for (let c = 0; c < 3; c++) {
          const p00 = src[(y0 * sw + x0) * 4 + c], p10 = src[(y0 * sw + x0 + 1) * 4 + c];
          const p01 = src[((y0 + 1) * sw + x0) * 4 + c], p11 = src[((y0 + 1) * sw + x0 + 1) * 4 + c];
          out[o + c] = p00 + (p10 - p00) * fx + (p01 - p00) * fy + (p00 - p10 - p01 + p11) * fx * fy;
        }
        out[o + 3] = 255;
      }
    }
    return out;
  }

  /** 主入口:处理一帧,t 为 performance.now()/1000。 */
  process(video: HTMLVideoElement, t: number): TrackFrame | null {
    const t0 = performance.now();
    const frame = this.warp(video);
    if (!frame) return null;
    const W = this.W, H = this.H, n = W * H;
    const { copperHue, specV } = this.calib;
    const bg = this.bgLuma, bgS = this.bgSat;
    const score = this.score, mask = this.mask, sugar = this.sugar;

    // 1) 逐像素打分:铜色 / 镜面高光,乘背景差异;同时标记糖稀像素
    for (let i = 0; i < n; i++) {
      const r = frame[i * 4] / 255, g = frame[i * 4 + 1] / 255, b = frame[i * 4 + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx === 0 ? 0 : (mx - mn) / mx;
      let hue = 0;
      if (mx !== mn) {
        const d = mx - mn;
        if (mx === r) hue = ((g - b) / d + 6) % 6;
        else if (mx === g) hue = (b - r) / d + 2;
        else hue = (r - g) / d + 4;
        hue /= 6;
      }
      let bgd = 0.55; // 无背景模型时的中性值
      if (bg && bgS) {
        const dl = Math.abs(mx - bg[i]), ds = Math.abs(sat - bgS[i]);
        bgd = dl > 0.09 || ds > 0.18 ? 1 : 0.25;
      }
      let hd = Math.abs(hue - copperHue);
      if (hd > 0.5) hd = 1 - hd;
      const copper = hd < 0.055 && sat > 0.38 ? 1 - hd / 0.055 : 0;
      const spec = mx > specV && sat < 0.42 ? (mx - specV) / (1 - specV) : 0;
      const s = Math.max(copper, spec * 0.95) * bgd;
      score[i] = s;
      mask[i] = s > 0.42 ? 1 : 0;
      // 糖稀:琥珀色、饱和、比油反光暗,且与背景不同
      const isSugar = sat > 0.34 && hue > 0.03 && hue < 0.14 && mx < 0.92 &&
        (!bg || Math.abs(mx - bg[i]) > 0.05) ? 1 : 0;
      sugar[i] = isSugar;
    }

    // 2) 连通域(BFS,缓冲复用)
    let nb = 0;
    const { blobArea, blobSX, blobSY, blobSS, stack } = this;
    for (let i = 0; i < n && nb < MAX_BLOBS; i++) {
      if (!mask[i]) continue;
      let sp = 0;
      stack[sp++] = i;
      mask[i] = 0;
      let area = 0, sx = 0, sy = 0, ss = 0;
      while (sp > 0) {
        const p = stack[--sp];
        const px = p % W, py = (p / W) | 0;
        const s = score[p];
        area++; sx += px * s; sy += py * s; ss += s;
        if (px > 0 && mask[p - 1]) { mask[p - 1] = 0; stack[sp++] = p - 1; }
        if (px < W - 1 && mask[p + 1]) { mask[p + 1] = 0; stack[sp++] = p + 1; }
        if (py > 0 && mask[p - W]) { mask[p - W] = 0; stack[sp++] = p - W; }
        if (py < H - 1 && mask[p + W]) { mask[p + W] = 0; stack[sp++] = p + W; }
      }
      if (area >= 3 && area <= 600) {
        blobArea[nb] = area; blobSX[nb] = sx; blobSY[nb] = sy; blobSS[nb] = ss;
        nb++;
      }
    }

    // 3) 卡尔曼预测 + 选最佳团块(距离门限 + 得分)
    const dt = this.lastT < 0 ? 1 / 30 : Math.min(0.2, Math.max(1 / 240, t - this.lastT));
    this.kfX.predict(dt);
    this.kfY.predict(dt);
    let best = -1, bestCost = Infinity;
    for (let k = 0; k < nb; k++) {
      const ss = blobSS[k];
      if (ss <= 0) continue;
      const cx = blobSX[k] / ss / W, cy = blobSY[k] / ss / H;
      let cost = -ss / blobArea[k]; // 平均得分越高越好
      if (this.kfX.ready) {
        const dx = cx - this.kfX.x, dy = cy - this.kfY.x;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.09) continue; // 0.3 石板单位门限:防跳到手上
        cost += d2 * 30;
      }
      if (cost < bestCost) { bestCost = cost; best = k; }
    }

    // 4) 更新滤波与状态
    let point: TrackPoint | null = null;
    let dep = 0;
    if (best >= 0) {
      const ss = blobSS[best];
      const mx = blobSX[best] / ss / W, my = blobSY[best] / ss / H;
      this.kfX.update(mx); this.kfY.update(my);
      this.lostFor = 0;
      const x = this.kfX.x, y = this.kfY.x;
      const vx = this.kfX.v, vy = this.kfY.v;
      const speed = Math.hypot(vx, vy);
      if (speed > 0.01) this.heading = Math.atan2(vy, vx);
      // 积糖特征:勺尖后方环形窗内"新出现"的糖稀像素
      const cxp = Math.round(x * W), cyp = Math.round(y * H);
      let newCnt = 0, tot = 0;
      const r0 = 3, r1 = 12;
      for (let dy = -r1; dy <= r1; dy++) {
        const yy = cyp + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -r1; dx <= r1; dx++) {
          const d2 = dx * dx + dy * dy;
          if (d2 < r0 * r0 || d2 > r1 * r1) continue;
          const xx = cxp + dx;
          if (xx < 0 || xx >= W) continue;
          const idx = yy * W + xx;
          tot++;
          if (this.sugar[idx] && !this.prevSugar[idx]) newCnt++;
        }
      }
      dep = tot > 0 ? Math.min(1, newCnt / (tot * 0.10)) : 0;
      const state: TipState = this.classifier.update({ dep, speed }, t);
      point = {
        t, x, y, vx, vy, speed, heading: this.heading, state,
        confidence: Math.min(1, ss / blobArea[best]),
      };
    } else {
      this.lostFor++;
      const state: TipState = this.lostFor > 20 ? 'lost' : this.classifier.state;
      if (this.kfX.ready) {
        const vx = this.kfX.v, vy = this.kfY.v;
        point = {
          t, x: this.kfX.x, y: this.kfY.x, vx, vy,
          speed: Math.hypot(vx, vy), heading: this.heading, state, confidence: 0,
        };
      }
    }
    // 糖稀掩膜滚动(供下一帧求"新积糖")
    this.prevSugar.set(sugar);
    this.lastT = t;
    return {
      point, rgba: this.rgba, width: W, height: H,
      detectMs: performance.now() - t0,
      score: best >= 0 ? blobSS[best] / blobArea[best] : 0,
      dep,
    };
  }

  reset() {
    this.kfX = new KF1D();
    this.kfY = new KF1D();
    this.lastT = -1;
    this.lostFor = 0;
    this.classifier.reset();
  }
}
