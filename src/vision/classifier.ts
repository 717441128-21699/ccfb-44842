// 浇糖/悬空 二分类器:双特征线性判别 + 迟滞 + 最短驻留,保证稳定不抖动。
// 特征:dep(勺尖附近新积糖速率 0..1)、speed(合速度,石板单位/秒)。

export interface ClfFeatures { dep: number; speed: number }

export class PourClassifier {
  // 判别权重与阈值(可由 calibrate() 自学习)
  wDep = 0.7;
  wSpeed = 0.3;
  lo = 0.32;   // 低于此判悬空
  hi = 0.55;   // 高于此判浇糖
  minDwell = 0.15; // 最短驻留秒数,防抖动
  speedRef = 0.45; // 速度归一化参考(石板单位/秒)

  state: 'pour' | 'hover' = 'hover';
  private lastSwitch = -1;

  score(f: ClfFeatures): number {
    const speedN = Math.min(1, f.speed / this.speedRef);
    return this.wDep * f.dep + this.wSpeed * (1 - speedN);
  }

  update(f: ClfFeatures, t: number): 'pour' | 'hover' {
    const s = this.score(f);
    let next = this.state;
    if (s >= this.hi) next = 'pour';
    else if (s <= this.lo) next = 'hover';
    if (next !== this.state) {
      if (this.lastSwitch < 0 || t - this.lastSwitch >= this.minDwell) {
        this.state = next;
        this.lastSwitch = t;
      }
    }
    return this.state;
  }

  reset() { this.state = 'hover'; this.lastSwitch = -1; }

  /**
   * 用标注样本自学习:Fisher 线性判别定权重,两类投影均值之间定迟滞阈值。
   * pourSamples / hoverSamples 为校准向导录制的特征序列。
   */
  calibrate(pourSamples: ClfFeatures[], hoverSamples: ClfFeatures[]) {
    if (pourSamples.length < 5 || hoverSamples.length < 5) return;
    const stat = (xs: number[]) => {
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      const v = xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length;
      return { m, v };
    };
    const pd = stat(pourSamples.map(f => f.dep));
    const hd = stat(hoverSamples.map(f => f.dep));
    const ps = stat(pourSamples.map(f => Math.min(1, f.speed / this.speedRef)));
    const hs = stat(hoverSamples.map(f => Math.min(1, f.speed / this.speedRef)));
    // Fisher: w ∝ (μ1-μ0) / (σ1²+σ0²),逐特征再归一
    let wd = (pd.m - hd.m) / (pd.v + hd.v + 1e-6);
    let ws = (hs.m - ps.m) / (ps.v + hs.v + 1e-6); // 浇糖速度低,故取反方向
    wd = Math.max(0.05, wd); ws = Math.max(0.05, ws);
    const n = wd + ws;
    this.wDep = wd / n; this.wSpeed = ws / n;
    const mp = this.wDep * pd.m + this.wSpeed * (1 - ps.m);
    const mh = this.wDep * hd.m + this.wSpeed * (1 - hs.m);
    const gap = mp - mh;
    this.lo = mh + gap * 0.35;
    this.hi = mh + gap * 0.65;
  }

  /** 留一法自检正确率,用于校准页展示(目标 ≥95%)。 */
  static selfTest(pourSamples: ClfFeatures[], hoverSamples: ClfFeatures[]): number {
    const all = [
      ...pourSamples.map(f => ({ f, label: 1 })),
      ...hoverSamples.map(f => ({ f, label: 0 })),
    ];
    if (all.length < 8) return 0;
    let ok = 0;
    for (let i = 0; i < all.length; i++) {
      const clf = new PourClassifier();
      const ps: ClfFeatures[] = [], hs: ClfFeatures[] = [];
      all.forEach((s, j) => {
        if (j === i) return;
        (s.label === 1 ? ps : hs).push(s.f);
      });
      clf.calibrate(ps, hs);
      const s = clf.score(all[i].f);
      const mid = (clf.lo + clf.hi) / 2;
      const pred = s >= mid ? 1 : 0;
      if (pred === all[i].label) ok++;
    }
    return ok / all.length;
  }
}
