// 糖画图案库:五种自编图案,参数化生成笔画(折线 + 积糖停顿点)。
// 坐标为石板归一化坐标(0..1)。纯数据、无 DOM 依赖,测试可直接用。

export interface Stroke {
  pts: [number, number][];
  /** 积糖停顿:在第 i 个点停 dur 秒 */
  pauses: { i: number; dur: number }[];
}

export interface Pattern {
  id: string;
  name: string;
  desc: string;
  build(): Stroke[];
}

type V = [number, number];

const arc = (cx: number, cy: number, r: number, a0: number, a1: number, n: number): V[] => {
  const out: V[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * (i / n);
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
};

const line = (x0: number, y0: number, x1: number, y1: number, n: number): V[] => {
  const out: V[] = [];
  for (let i = 0; i <= n; i++) out.push([x0 + (x1 - x0) * (i / n), y0 + (y1 - y0) * (i / n)]);
  return out;
};

const bezier = (p0: V, p1: V, p2: V, p3: V, n: number): V[] => {
  const out: V[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
};

const cat = (...segs: V[][]): V[] => {
  const out: V[] = [];
  for (const s of segs) for (const p of s) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-4) out.push(p);
  }
  return out;
};

export const PATTERNS: Pattern[] = [
  {
    id: 'loong', name: '祥龙', desc: 'S 形龙身、回首摆尾,龙眼处积糖点晴',
    build: () => {
      const body = cat(
        bezier([0.18, 0.62], [0.30, 0.30], [0.52, 0.85], [0.66, 0.52], 40),
        bezier([0.66, 0.52], [0.74, 0.36], [0.84, 0.42], [0.86, 0.30], 20),
      );
      const head = arc(0.85, 0.26, 0.055, 0, Math.PI * 2, 24);
      const tail = cat(
        bezier([0.18, 0.62], [0.10, 0.66], [0.08, 0.76], [0.14, 0.80], 16),
        bezier([0.14, 0.80], [0.10, 0.84], [0.06, 0.82], [0.07, 0.74], 12),
      );
      const leg1 = cat(line(0.38, 0.60, 0.36, 0.74, 8), line(0.36, 0.74, 0.42, 0.78, 6));
      const leg2 = cat(line(0.58, 0.58, 0.57, 0.72, 8), line(0.57, 0.72, 0.63, 0.76, 6));
      const horn = line(0.83, 0.21, 0.80, 0.13, 6);
      return [
        { pts: body, pauses: [] },
        { pts: head, pauses: [{ i: 6, dur: 0.9 }] },          // 龙眼积糖
        { pts: tail, pauses: [] },
        { pts: leg1, pauses: [{ i: 8, dur: 0.5 }] },
        { pts: leg2, pauses: [{ i: 8, dur: 0.5 }] },
        { pts: horn, pauses: [] },
      ];
    },
  },
  {
    id: 'phoenix', name: '丹凤', desc: '凤尾三缕拖长,展翅回眸',
    build: () => {
      const body = bezier([0.30, 0.40], [0.44, 0.28], [0.56, 0.44], [0.52, 0.62], 30);
      const neck = bezier([0.30, 0.40], [0.24, 0.30], [0.26, 0.20], [0.34, 0.18], 16);
      const wing = bezier([0.40, 0.44], [0.52, 0.24], [0.72, 0.28], [0.76, 0.46], 26);
      const tail1 = bezier([0.52, 0.62], [0.60, 0.78], [0.72, 0.84], [0.84, 0.82], 22);
      const tail2 = bezier([0.52, 0.62], [0.56, 0.80], [0.64, 0.88], [0.76, 0.90], 22);
      const tail3 = bezier([0.52, 0.62], [0.50, 0.78], [0.52, 0.88], [0.62, 0.94], 22);
      return [
        { pts: body, pauses: [] },
        { pts: neck, pauses: [{ i: 15, dur: 0.7 }] },          // 凤首积糖
        { pts: wing, pauses: [] },
        { pts: tail1, pauses: [] },
        { pts: tail2, pauses: [] },
        { pts: tail3, pauses: [{ i: 21, dur: 0.6 }] },
      ];
    },
  },
  {
    id: 'carp', name: '跃鲤', desc: '圆身摆尾,鱼眼一点,年年有余',
    build: () => {
      const body = cat(
        arc(0.48, 0.52, 0.20, Math.PI * 0.15, Math.PI * 1.05, 30),
        arc(0.48, 0.52, 0.20, Math.PI * 1.05, Math.PI * 1.95, 26),
      );
      const tail = cat(
        line(0.30, 0.52, 0.18, 0.40, 10),
        line(0.18, 0.40, 0.22, 0.52, 8),
        line(0.22, 0.52, 0.18, 0.64, 8),
        line(0.18, 0.64, 0.30, 0.52, 10),
      );
      const eye = arc(0.60, 0.44, 0.018, 0, Math.PI * 2, 10);
      const fin = bezier([0.48, 0.34], [0.54, 0.26], [0.60, 0.28], [0.62, 0.36], 12);
      return [
        { pts: body, pauses: [] },
        { pts: tail, pauses: [] },
        { pts: eye, pauses: [{ i: 5, dur: 0.8 }] },            // 鱼眼积糖
        { pts: fin, pauses: [] },
      ];
    },
  },
  {
    id: 'butterfly', name: '彩蝶', desc: '四翼舒展,触须轻点',
    build: () => {
      const body = line(0.50, 0.34, 0.50, 0.66, 14);
      const wingL1 = bezier([0.50, 0.42], [0.30, 0.24], [0.16, 0.34], [0.48, 0.50], 24);
      const wingL2 = bezier([0.48, 0.52], [0.28, 0.56], [0.24, 0.74], [0.49, 0.62], 20);
      const wingR1 = bezier([0.50, 0.42], [0.70, 0.24], [0.84, 0.34], [0.52, 0.50], 24);
      const wingR2 = bezier([0.52, 0.52], [0.72, 0.56], [0.76, 0.74], [0.51, 0.62], 20);
      const antL = bezier([0.50, 0.34], [0.46, 0.26], [0.42, 0.22], [0.40, 0.18], 10);
      const antR = bezier([0.50, 0.34], [0.54, 0.26], [0.58, 0.22], [0.60, 0.18], 10);
      return [
        { pts: body, pauses: [] },
        { pts: wingL1, pauses: [{ i: 12, dur: 0.5 }] },
        { pts: wingL2, pauses: [] },
        { pts: wingR1, pauses: [{ i: 12, dur: 0.5 }] },
        { pts: wingR2, pauses: [] },
        { pts: antL, pauses: [{ i: 9, dur: 0.4 }] },
        { pts: antR, pauses: [{ i: 9, dur: 0.4 }] },
      ];
    },
  },
  {
    id: 'plum', name: '寒梅', desc: '五瓣迎雪,虬枝一朵,花心积糖',
    build: () => {
      const cx = 0.56, cy = 0.40, R = 0.09;
      const petals: Stroke[] = [];
      for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + (k * 2 * Math.PI) / 5;
        const px = cx + R * Math.cos(a), py = cy + R * Math.sin(a);
        petals.push({ pts: arc(px, py, 0.055, 0, Math.PI * 2, 18), pauses: [] });
      }
      const heart = arc(cx, cy, 0.02, 0, Math.PI * 2, 10);
      const branch = cat(
        bezier([0.16, 0.82], [0.30, 0.70], [0.40, 0.62], [0.50, 0.52], 24),
        bezier([0.36, 0.66], [0.34, 0.56], [0.30, 0.50], [0.28, 0.42], 12),
      );
      return [
        { pts: branch, pauses: [] },
        ...petals,
        { pts: heart, pauses: [{ i: 5, dur: 1.0 }] },          // 花心积糖
      ];
    },
  },
];

export function patternById(id: string): Pattern {
  return PATTERNS.find(p => p.id === id) ?? PATTERNS[0];
}
