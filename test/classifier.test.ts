import { describe, it, expect } from 'vitest';
import { PourClassifier, type ClfFeatures } from '../src/vision/classifier';

/** 合成特征序列:浇糖=有积糖+低速,悬空=无积糖+高速,带噪声 */
function synth(kind: 'pour' | 'hover', n: number, seed: number): ClfFeatures[] {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const out: ClfFeatures[] = [];
  for (let i = 0; i < n; i++) {
    if (kind === 'pour') {
      out.push({ dep: 0.55 + rnd() * 0.4, speed: 0.02 + rnd() * 0.18 });
    } else {
      out.push({ dep: rnd() * 0.12, speed: 0.35 + rnd() * 0.5 });
    }
  }
  return out;
}

describe('浇糖/悬空分类器', () => {
  it('自学习后留一自检正确率 ≥95%', () => {
    const pour = synth('pour', 120, 7);
    const hover = synth('hover', 120, 13);
    const acc = PourClassifier.selfTest(pour, hover);
    expect(acc).toBeGreaterThanOrEqual(0.95);
  });

  it('迟滞与最短驻留:边界抖动不翻状态', () => {
    const clf = new PourClassifier();
    // 先进入浇糖
    let state = '';
    for (let i = 0; i < 30; i++) state = clf.update({ dep: 0.9, speed: 0.05 }, i * 0.016);
    expect(state).toBe('pour');
    // 在阈值之间来回,不应频繁翻转
    let flips = 0;
    let prev = clf.state;
    for (let i = 0; i < 60; i++) {
      const s = clf.update({ dep: 0.35, speed: 0.28 }, 0.5 + i * 0.016);
      if (s !== prev) flips++;
      prev = s;
    }
    expect(flips).toBeLessThanOrEqual(1);
  });

  it('典型序列:走线->积糖->抬勺 状态正确', () => {
    const clf = new PourClassifier();
    clf.calibrate(synth('pour', 60, 3), synth('hover', 60, 5));
    const seq: [ClfFeatures, 'pour' | 'hover'][] = [];
    let t = 0;
    const run = (f: ClfFeatures, frames: number, want: 'pour' | 'hover') => {
      let s: 'pour' | 'hover' = clf.state;
      for (let i = 0; i < frames; i++) { s = clf.update(f, t); t += 0.016; }
      seq.push([f, s]);
      expect(s).toBe(want);
    };
    run({ dep: 0.8, speed: 0.1 }, 30, 'pour');   // 走线
    run({ dep: 0.9, speed: 0.005 }, 30, 'pour'); // 积糖
    run({ dep: 0.02, speed: 0.7 }, 30, 'hover'); // 抬勺
  });
});
