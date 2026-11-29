import { describe, it, expect } from 'vitest';
import { computeHomography, applyH, invertH, type Pt } from '../src/vision/homography';

describe('单应矩阵', () => {
  const src: Pt[] = [[100, 80], [1100, 60], [1150, 660], [80, 700]];
  const dst: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

  it('四角精确映射', () => {
    const H = computeHomography(src, dst);
    src.forEach((s, i) => {
      const [u, v] = applyH(H, s[0], s[1]);
      expect(u).toBeCloseTo(dst[i][0], 6);
      expect(v).toBeCloseTo(dst[i][1], 6);
    });
  });

  it('逆矩阵往返还原', () => {
    const H = computeHomography(src, dst);
    const Hi = invertH(H);
    const [u, v] = applyH(H, 500, 300);
    const [x, y] = applyH(Hi, u, v);
    expect(x).toBeCloseTo(500, 4);
    expect(y).toBeCloseTo(300, 4);
  });

  it('中心点落在归一化平面内', () => {
    const H = computeHomography(src, dst);
    const [u, v] = applyH(H, 600, 380);
    expect(u).toBeGreaterThan(0.2);
    expect(u).toBeLessThan(0.8);
    expect(v).toBeGreaterThan(0.2);
    expect(v).toBeLessThan(0.8);
  });
});
